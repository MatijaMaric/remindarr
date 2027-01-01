import { pbkdf2, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Platform } from "./types";

const derive = promisify(pbkdf2);

/** Match only the historical format, including its fixed work factor and sizes. */
async function verifyLegacyPassword(password: string, stored: string) {
  const parsed =
    /^pbkdf2:100000:([A-Za-z0-9+/]{22}==):([A-Za-z0-9+/]{43}=)$/.exec(stored);
  if (!parsed) return false;
  const salt = Buffer.from(parsed[1], "base64");
  const expected = Buffer.from(parsed[2], "base64");
  const actual = await derive(password, salt, 100_000, 32, "sha256");
  return timingSafeEqual(actual, expected);
}

export class BunPlatform implements Platform {
  async hashPassword(password: string): Promise<string> {
    return Bun.password.hash(password);
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    if (hash.startsWith("pbkdf2:")) return verifyLegacyPassword(password, hash);
    return Bun.password.verify(password, hash);
  }
}
