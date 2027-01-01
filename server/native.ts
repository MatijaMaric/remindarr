import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { CONFIG } from "./config";

const engine = resolve(
  process.env.CARGO_TARGET_DIR || resolve(import.meta.dir, "../native/target"),
  "release",
  process.platform === "win32" ? "remindarr-engine.exe" : "remindarr-engine",
);

// No automatic replay. An accepted write can commit before the pipe breaks.
type ErrorCode =
  | "EngineBusy"
  | "EngineClosed"
  | "EngineUnavailable"
  | "EngineTimeout"
  | "EngineProtocol"
  | "InvalidInput"
  | "QueryFailed"
  | "WriteOutcomeUnknown";
export class NativeError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NativeError";
  }
}
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  size: number;
  write: boolean;
}
interface Options {
  executable: string;
  args?: string[];
  timeoutMs?: number;
  recoveryMs?: number;
  drainMs?: number;
  maxFrameBytes?: number;
}

function uncertainWrite() {
  return new NativeError(
    "WriteOutcomeUnknown",
    "Rust write interrupted. Verify the result before retrying.",
  );
}

export function createNativeBridge({
  executable,
  args = [],
  timeoutMs = 60_000,
  recoveryMs = 120_000,
  drainMs = 5000,
  maxFrameBytes = 32 * 1024 * 1024,
}: Options) {
  function start(path: string) {
    const child = spawn(executable, [...args, path], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
      // Never pass application credentials to the local query engine.
      env:
        process.platform === "win32"
          ? { SystemRoot: process.env.SystemRoot }
          : {},
    });
    let sequence = 0;
    let closed = false;
    let bytes = 0;
    const pending = new Map<number, Pending>();
    let done!: () => void;
    const exited = new Promise<void>((resolve) => {
      done = resolve;
    });

    function fail(code: ErrorCode, message: string) {
      if (closed) return;
      closed = true;
      if (current?.child === child) current = undefined;
      const error = new NativeError(code, message);
      for (const job of pending.values()) {
        clearTimeout(job.timer);
        job.reject(job.write ? uncertainWrite() : error);
      }
      pending.clear();
      if (child.pid && child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }

    child.once("close", () => {
      fail("EngineUnavailable", "Rust engine exited");
      done();
    });
    child.on("error", () => {
      fail(
        "EngineUnavailable",
        "Could not start Rust engine. Run bun run native:build.",
      );
      if (!child.pid) done();
    });
    child.stdin.on("error", () =>
      fail("EngineUnavailable", "Rust engine input pipe failed"),
    );
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("error", () =>
      fail("EngineUnavailable", "Rust engine output pipe failed"),
    );
    lines.on("line", (line) => {
      if (closed) return;
      let reply: { id: number; result?: unknown; error?: string };
      try {
        reply = JSON.parse(line);
      } catch {
        fail("EngineProtocol", "Invalid Rust engine response");
        return;
      }
      const job = pending.get(reply?.id);
      if (
        !job ||
        Object.hasOwn(reply, "result") === Object.hasOwn(reply, "error") ||
        ("error" in reply && typeof reply.error !== "string")
      ) {
        fail("EngineProtocol", "Unexpected Rust engine response");
        return;
      }
      pending.delete(reply.id);
      clearTimeout(job.timer);
      bytes -= job.size;
      if (reply.error !== undefined) {
        // The Rust process only returns error codes. Never expose raw data from a frame.
        const reason = /^[A-Za-z0-9_]{1,64}$/.test(reply.error)
          ? reply.error
          : "InvalidQuery";
        job.reject(
          new NativeError("QueryFailed", "Rust engine failed (" + reason + ")"),
        );
      } else {
        job.resolve(reply.result);
      }
    });

    function query(op: string, input: unknown): Promise<unknown> {
      if (closed)
        return Promise.reject(
          new NativeError("EngineClosed", "Rust engine is closed"),
        );
      const id = ++sequence;
      const frame = JSON.stringify({ id, op, input: input ?? null }) + "\n";
      const size = Buffer.byteLength(frame);
      // A 5 MiB upload can expand by up to 6x when JSON-escaped. Account for
      // *all* in-flight bytes, even after the OS accepts them into the pipe.
      if (size > maxFrameBytes)
        return Promise.reject(
          new NativeError("InvalidInput", "Native request too large"),
        );
      if (pending.size >= 128 || bytes + size > 64 * 1024 * 1024) {
        return Promise.reject(
          new NativeError("EngineBusy", "Rust engine is busy"),
        );
      }
      const write =
        op.startsWith("sync.") ||
        op === "stats.recomputeStreak" ||
        op.startsWith("backup.");
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const job = pending.get(id);
          if (!job) return;
          job.reject(
            write
              ? uncertainWrite()
              : new NativeError("EngineTimeout", "Rust engine timed out"),
          );
          // Keep the slot until a late response arrives. The settled promise
          // ignores that reply and other requests can still finish normally.
          job.timer = setTimeout(
            () => fail("EngineTimeout", "Rust engine did not recover"),
            recoveryMs,
          );
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer, size, write });
        bytes += size;
        try {
          child.stdin.write(frame);
        } catch {
          fail("EngineUnavailable", "Could not send Rust engine request");
        }
      });
    }
    async function close() {
      child.stdin.end();
      const timer = setTimeout(() => {
        fail("EngineClosed", "Rust engine drain timed out");
        done();
      }, drainMs);
      await exited;
      clearTimeout(timer);
    }
    return { path, child, query, close };
  }
  let current: ReturnType<typeof start> | undefined;
  let terminal = false;
  const draining = new Set<Promise<void>>();
  function close() {
    if (current) {
      const closing = current;
      current = undefined;
      const task = closing.close();
      draining.add(task);
      void task.then(() => draining.delete(task));
      return task;
    }
    return Promise.resolve();
  }
  async function query(path: string, op: string, input?: unknown) {
    while (current && current.path !== path) await close();
    if (terminal)
      throw new NativeError("EngineClosed", "Rust engine shut down");
    current ??= start(path);
    return current.query(op, input);
  }
  async function shutdown() {
    terminal = true;
    await close();
    await Promise.all(draining);
  }
  return { query, close, shutdown };
}

const bridge = createNativeBridge({ executable: engine });
export async function nativeQuery<T>(op: string, input: unknown): Promise<T> {
  if (CONFIG.DB_PATH === ":memory:") {
    throw new Error("The Rust engine needs a file-backed SQLite database");
  }
  return (await bridge.query(resolve(CONFIG.DB_PATH), op, input)) as T;
}

export const closeNative = bridge.close;
export const shutdownNative = bridge.shutdown;
