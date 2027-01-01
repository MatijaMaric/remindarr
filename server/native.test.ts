import { describe, expect, test } from "bun:test";
import { createNativeBridge } from "./native";

const fixture = `
import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin });
lines.on("line", line => {
  const { id, op, input } = JSON.parse(line);
  const send = result =>
    process.stdout.write(JSON.stringify({ id, result }) + "\\n");
  if (op === "exit" || op === "sync.exit") process.exit(3);
  if (op === "hang") {
    setInterval(() => {}, 1000);
    return;
  }
  if (op === "bad") return process.stdout.write("invalid\\n");
  if (op === "slow") return setTimeout(() => send(input), 350);
  if (op === "delay") return setTimeout(() => send(input.n), input.ms);
  if (op === "pid") return send(process.pid);
  if (op === "health") return send(true);
  send(input);
});
`;

const path = "synthetic-fixture.db";

function make(timeoutMs = 2000) {
  return createNativeBridge({
    executable: process.execPath,
    args: ["-e", fixture],
    timeoutMs,
    recoveryMs: 2000,
    drainMs: 150,
    maxFrameBytes: 2 * 1024 * 1024,
  });
}

describe("native bridge", () => {
  test("out-of-order responses preserve request identity", async () => {
    const b = make();
    try {
      const results = await Promise.all(
        Array.from({ length: 32 }, (_, n) =>
          b.query(path, "delay", { n, ms: 32 - n }),
        ),
      );
      expect(results).toEqual(Array.from({ length: 32 }, (_, n) => n));
      expect(await b.query(path, "echo", undefined)).toBeNull();
      const payload = "🦀 café Ž".repeat(25000);
      expect(await b.query(path, "echo", payload)).toEqual(payload);
    } finally {
      await b.shutdown();
    }
  });

  test("late replies do not terminate unrelated work", async () => {
    const b = make(200);
    try {
      const pid = await b.query(path, "pid");
      const slow = b.query(path, "slow", 1);
      expect(await b.query(path, "health")).toBe(true);
      expect(await slow.catch((error) => error)).toMatchObject({
        code: "EngineTimeout",
      });
      await Bun.sleep(250);
      expect(await b.query(path, "pid")).toBe(pid);
    } finally {
      await b.shutdown();
    }
  });

  test("interrupted writes have uncertain outcomes", async () => {
    const b = make();
    try {
      expect(
        await b.query(path, "sync.exit").catch((error) => error),
      ).toMatchObject({
        code: "WriteOutcomeUnknown",
      });
      expect(await b.query(path, "health")).toBe(true);
    } finally {
      await b.shutdown();
    }
  });

  test("early exit, malformed output and missing executable", async () => {
    for (const op of ["exit", "bad"]) {
      const b = make();
      try {
        expect(await b.query(path, op).catch((error) => error)).toBeInstanceOf(
          Error,
        );
      } finally {
        await b.shutdown();
      }
    }
    const missing = createNativeBridge({
      executable: "/nonexistent/remindarr-fixture-engine",
    });
    expect(
      await missing.query(path, "health").catch((error) => error),
    ).toBeInstanceOf(Error);
    await missing.shutdown();
  });

  test("reject oversized frames before writing", async () => {
    const b = make();
    try {
      await expect(
        b.query(path, "echo", "x".repeat(2 * 1024 * 1024)),
      ).rejects.toMatchObject({ code: "InvalidInput" });
      expect(await b.query(path, "health")).toBe(true);
    } finally {
      await b.shutdown();
    }
  });

  test("close reopens, shutdown is terminal and bounded", async () => {
    const b = make();
    const first = await b.query(path, "pid");
    await Promise.all([b.close(), b.close()]);
    expect(await b.query(path, "pid")).not.toBe(first);

    const hanging = b.query(path, "hang").catch((error) => error);
    await Bun.sleep(30);
    const started = Date.now();
    const stopping = b.shutdown();
    await expect(b.query(path, "health")).rejects.toMatchObject({
      code: "EngineClosed",
    });
    await Promise.all([stopping, b.shutdown()]);
    expect(await hanging).toBeInstanceOf(Error);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
