import {
  describe,
  it,
  expect,
  mock,
  spyOn,
  beforeAll,
  afterAll,
} from "bun:test";
import Sentry from "./sentry";
import { createShutdownHandler } from "./graceful-shutdown";

const flushSpy = spyOn(Sentry, "flush").mockResolvedValue(true);

let capturedExitCode: number | undefined;
const originalExit = process.exit;

beforeAll(() => {
  process.exit = ((code?: number) => {
    capturedExitCode = code;
  }) as typeof process.exit;
});

afterAll(() => {
  process.exit = originalExit;
});

describe("createShutdownHandler", () => {
  it("drains requests and in-flight jobs on repeated signals before closing shared resources", async () => {
    capturedExitCode = undefined;
    const jobs = Promise.withResolvers<void>();
    const requests = Promise.withResolvers<void>();
    const events: string[] = [];
    const shutdown = createShutdownHandler({
      server: {
        stop: () => {
          events.push("stop requests");
          return requests.promise;
        },
      },
      stopWorker: () => {
        events.push("stop claims");
        return jobs.promise;
      },
      closeCache: async () => {
        events.push("close cache");
      },
      closeDb: () => {
        events.push("close database");
      },
    });
    const first = shutdown("SIGTERM");
    const second = shutdown("SIGINT");
    expect(first).toBe(second);
    requests.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["stop requests", "stop claims"]);
    expect(capturedExitCode).toBeUndefined();
    jobs.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "stop requests",
      "stop claims",
      "close cache",
      "close database",
    ]);
    expect(capturedExitCode ?? -1).toBe(0);
  });

  it("drains HTTP and the query engine before exit", async () => {
    capturedExitCode = undefined;
    const events: string[] = [];
    const shutdown = createShutdownHandler({
      server: {
        stop: async () => {
          await Promise.resolve();
          events.push("requests completed");
        },
      },
      stopWorker: () => {
        events.push("no more jobs");
      },
      closeDb: async () => {
        expect(capturedExitCode).toBeUndefined();
        await Promise.resolve();
        events.push("engine closed");
      },
    });
    await shutdown("SIGTERM");
    expect(events).toEqual([
      "no more jobs",
      "requests completed",
      "engine closed",
    ]);
    expect(capturedExitCode ?? -1).toBe(0);
  });

  it("stops the server, worker, flushes Sentry, closes DB, then exits 0", async () => {
    capturedExitCode = undefined;
    flushSpy.mockClear();

    const serverStop = mock(() => {});
    const stopWorker = mock(() => {});
    const closeDb = mock(() => {});

    const shutdown = createShutdownHandler({
      server: { stop: serverStop },
      stopWorker,
      closeDb,
    });
    await shutdown("SIGTERM");

    expect(serverStop).toHaveBeenCalledTimes(1);
    expect(stopWorker).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(closeDb).toHaveBeenCalledTimes(1);
    expect(capturedExitCode ?? -1).toBe(0);
  });

  it("works for SIGINT as well", async () => {
    capturedExitCode = undefined;
    flushSpy.mockClear();

    const shutdown = createShutdownHandler({
      server: { stop: mock(() => {}) },
      stopWorker: mock(() => {}),
      closeDb: mock(() => {}),
    });
    await shutdown("SIGINT");

    expect(capturedExitCode ?? -1).toBe(0);
  });

  it("calls server.stop before closeDb", async () => {
    const callOrder: string[] = [];

    const shutdown = createShutdownHandler({
      server: {
        stop: mock(() => {
          callOrder.push("server.stop");
        }),
      },
      stopWorker: mock(() => {
        callOrder.push("stopWorker");
      }),
      closeDb: mock(() => {
        callOrder.push("closeDb");
      }),
    });
    await shutdown("SIGTERM");

    expect(callOrder.indexOf("server.stop")).toBeLessThan(
      callOrder.indexOf("closeDb"),
    );
    expect(callOrder.indexOf("stopWorker")).toBeLessThan(
      callOrder.indexOf("closeDb"),
    );
  });
});
