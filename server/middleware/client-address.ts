import { isIP } from "node:net";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";

function normalize(address: string): string {
  return address.startsWith("::ffff:") && isIP(address.slice(7)) === 4
    ? address.slice(7)
    : address;
}

/** Trust exact operator-configured proxy addresses; walk the chain from the peer. */
function resolveAddress(
  peer: string | undefined,
  forwarded: string | undefined,
  trusted: Set<string>,
): string {
  if (!peer || !isIP(peer)) return "anonymous";
  let address = normalize(peer);
  if (!trusted.has(address) || !forwarded) return address;
  const chain = forwarded.split(",").map((part) => part.trim());
  if (chain.some((part) => !isIP(part))) return address;
  for (const hop of chain.reverse()) {
    if (!trusted.has(address)) break;
    address = normalize(hop);
  }
  return address;
}

/** Give session tracking and the rate limiter the same verified address. */
export function clientAddress(trustedProxies: string[]) {
  const trusted = new Set(trustedProxies.map(normalize));
  return createMiddleware<AppEnv>(async (c, next) => {
    const peer = c.env?.peerAddress;
    const address = resolveAddress(
      peer,
      c.req.header("x-forwarded-for"),
      trusted,
    );
    c.set("clientIp", address);
    const headers = c.req.raw.headers;
    if (!peer || !trusted.has(normalize(peer))) {
      for (const header of [
        "forwarded",
        "x-real-ip",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-forwarded-port",
      ]) {
        headers.delete(header);
      }
    }
    if (address === "anonymous") headers.delete("x-forwarded-for");
    else headers.set("x-forwarded-for", address);
    await next();
  });
}
