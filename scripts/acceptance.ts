/**
 * Exercise the exact image on a fresh install, restart, restore and OIDC-only boot.
 * The probes run on container loopback. Nothing is published or bind-mounted.
 */
import { readFileSync } from "node:fs";

type Docker = (args: string[], stdin?: Uint8Array) => string;

// No server listens on this port inside the isolated container. A provider
// outage must leave OIDC-only deployments closed to local sign-in.
const oidcOnly = [
  "OIDC_ONLY=true",
  "OIDC_ISSUER_URL=http://127.0.0.1:4321",
  "OIDC_CLIENT_ID=synthetic-client",
  "OIDC_CLIENT_SECRET=synthetic-test-secret",
].flatMap((setting) => ["--env", setting]);

const docker: Docker = (args, stdin) => {
  const result = Bun.spawnSync(["docker", ...args], {
    stdin: stdin ?? "ignore",
    timeout: 90_000,
  });
  if (!result.success) {
    throw new Error(
      `docker ${args[0]} failed: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
};

async function waitForHealth(run: Docker, id: string, signal: AbortSignal) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const status = run([
      "inspect",
      "--format",
      "{{if .State.Running}}{{.State.Health.Status}}{{else}}exited{{end}}",
      id,
    ]);
    if (status === "healthy") return;
    if (status !== "starting") throw new Error(`Container is ${status}`);
    await Bun.sleep(500);
  }
  throw new Error("The container did not become healthy within 60 seconds");
}

export async function checkImage(run: Docker, signal: AbortSignal) {
  signal.throwIfAborted();
  const probes = readFileSync(
    new URL("./acceptance/scenarios.ts", import.meta.url),
  );
  const image = run([
    "image",
    "inspect",
    "--format",
    "{{.Id}}",
    "remindarr:local",
  ]);
  const name = `remindarr-acceptance-${crypto.randomUUID()}`;
  // Ask Docker to allocate a fresh volume, never reuse a Compose volume.
  const volume = run([
    "volume",
    "create",
    "--label",
    `remindarr.check=${name}`,
  ]);
  try {
    const restored = "/app/data/recovered/remindarr.db";
    for (const phase of ["seed", "restart", "restore", "recovered", "oidc"]) {
      signal.throwIfAborted();
      const command =
        phase === "restore"
          ? [
              "--no-healthcheck",
              image,
              "bun",
              "run",
              "db:restore",
              "/app/data/remindarr.db",
              restored,
            ]
          : [
              "--health-interval=1s",
              "--health-retries=30",
              "--env",
              `ENABLE_BACKGROUND_JOBS=${phase === "restart"}`,
              "--env",
              "BASE_URL=http://127.0.0.1:3000",
              ...(phase === "recovered"
                ? ["--env", `DB_PATH=${restored}`]
                : []),
              ...(phase === "oidc" ? oidcOnly : []),
              image,
            ];
      const id = run([
        "create",
        "--name",
        `${name}-${phase}`,
        "--pull=never",
        "--network=none",
        "--mount",
        `type=volume,source=${volume},target=/app/data`,
        ...command,
      ]);
      try {
        if (phase === "restore") {
          // Neither server owns the source database while the CLI reads it.
          run(["start", "--attach", id]);
        } else {
          run(["start", id]);
          await waitForHealth(run, id, signal);
          const report = run(["exec", "-i", id, "bun", "-", phase], probes);
          if (report !== `Remindarr ${phase} passed`) {
            throw new Error(`Missing completion marker for ${phase}`);
          }
          run(["stop", "-t", "20", id]);
        }
        const code = run(["inspect", "--format", "{{.State.ExitCode}}", id]);
        if (code !== "0") throw new Error(`${phase} exited with code ${code}`);
      } finally {
        run(["rm", "-f", id]);
      }
    }
  } finally {
    run(["volume", "rm", volume]);
  }
}

if (import.meta.main) {
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort());
  }
  await checkImage(docker, controller.signal);
  console.log(
    "Fresh install, restart, restore and OIDC-only checks passed. Test containers and volume removed.",
  );
}
