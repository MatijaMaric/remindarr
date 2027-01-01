import { expect, test } from "bun:test";
import { checkImage } from "./acceptance";

// No daemon needed. Record the lifecycle including errors during the probe.
function fakeDocker(onProbe: (phase: string) => string) {
  const calls: string[][] = [];
  let created = 0;
  const run = (args: string[], input?: Uint8Array) => {
    calls.push(args);
    switch (args[0]) {
      case "image":
        return "sha256:image";
      case "volume":
        return "unique-volume";
      case "create":
        return `container-${++created}`;
      case "inspect":
        return args[2].includes("ExitCode") ? "0" : "healthy";
      case "exec":
        expect(input?.length).toBeGreaterThan(0);
        return onProbe(args.at(-1)!);
      default:
        return "";
    }
  };
  return { calls, run };
}

test("recreates the same image on one isolated volume without exposing ports or host directories", async () => {
  const { calls, run } = fakeDocker((phase) => `Remindarr ${phase} passed`);
  await checkImage(run, new AbortController().signal);
  const creates = calls.filter(([action]) => action === "create");
  expect(creates).toHaveLength(5);
  for (const create of creates) {
    expect(create).toContain("sha256:image");
    expect(create).toContain("--pull=never");
    expect(create).toContain("--network=none");
    expect(create).toContain(
      "type=volume,source=unique-volume,target=/app/data",
    );
    expect(create).not.toContain("-p");
    expect(create).not.toContain("-v");
    expect(create.filter((arg) => arg === "--mount")).toHaveLength(1);
  }
  expect(creates[0]).toContain("ENABLE_BACKGROUND_JOBS=false");
  expect(creates[1]).toContain("ENABLE_BACKGROUND_JOBS=true");
  expect(creates[2].slice(-5)).toEqual([
    "bun",
    "run",
    "db:restore",
    "/app/data/remindarr.db",
    "/app/data/recovered/remindarr.db",
  ]);
  expect(creates[3]).toContain("DB_PATH=/app/data/recovered/remindarr.db");
  for (const create of creates.slice(0, 4)) {
    expect(create.some((arg) => arg.startsWith("OIDC_"))).toBeFalse();
  }
  expect(creates[4]).toContain("OIDC_ONLY=true");
  expect(creates[4]).toContain("OIDC_ISSUER_URL=http://127.0.0.1:4321");
  expect(creates[4]).toContain("ENABLE_BACKGROUND_JOBS=false");
  expect(creates[4].some((arg) => arg.startsWith("DB_PATH="))).toBeFalse();
  const stopped = calls.findIndex(
    (args) => args[0] === "stop" && args.at(-1) === "container-2",
  );
  expect(stopped).toBeGreaterThan(0);
  expect(calls.indexOf(creates[2])).toBeGreaterThan(stopped);
  expect(calls.filter(([action]) => action === "exec")).toEqual([
    ["exec", "-i", "container-1", "bun", "-", "seed"],
    ["exec", "-i", "container-2", "bun", "-", "restart"],
    ["exec", "-i", "container-4", "bun", "-", "recovered"],
    ["exec", "-i", "container-5", "bun", "-", "oidc"],
  ]);
  expect(calls.filter(([action]) => action === "rm")).toEqual([
    ["rm", "-f", "container-1"],
    ["rm", "-f", "container-2"],
    ["rm", "-f", "container-3"],
    ["rm", "-f", "container-4"],
    ["rm", "-f", "container-5"],
  ]);
  expect(calls.at(-1)).toEqual(["volume", "rm", "unique-volume"]);
});

test("a failed check fails the gate and cleans up just its own resources", async () => {
  const { calls, run } = fakeDocker(() => {
    throw new Error("failed assertion");
  });
  await expect(checkImage(run, new AbortController().signal)).rejects.toThrow(
    "failed assertion",
  );
  expect(calls.slice(-2)).toEqual([
    ["rm", "-f", "container-1"],
    ["volume", "rm", "unique-volume"],
  ]);
  expect(calls.some((args) => args.includes("restart"))).toBeFalse();
});

test("an empty stdin probe cannot silently pass", async () => {
  const { run } = fakeDocker(() => "");
  await expect(checkImage(run, new AbortController().signal)).rejects.toThrow(
    "Missing completion marker",
  );
});

test("the gate requires the OIDC-only deployment to pass even after successful local checks", async () => {
  const { calls, run } = fakeDocker((phase) => {
    if (phase === "oidc") throw new Error("local sign-in still enabled");
    return `Remindarr ${phase} passed`;
  });
  await expect(checkImage(run, new AbortController().signal)).rejects.toThrow(
    "local sign-in still enabled",
  );
  expect(calls.slice(-2)).toEqual([
    ["rm", "-f", "container-5"],
    ["volume", "rm", "unique-volume"],
  ]);
});
