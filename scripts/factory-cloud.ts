import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { parseArgs } from "node:util";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid input");
}

function fields(
  value: unknown,
  keys: string,
): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every((key) => keys.split(" ").includes(key)));
}

function validText(value: unknown): asserts value is string {
  check(typeof value === "string" && value.trim() && value.length <= 8000);
  check(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value));
}

function plan(spec: unknown, head: string) {
  check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head));
  fields(spec, "repository brief workers");
  const { repository } = spec;
  check(
    typeof repository === "string" &&
      /^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/i.test(
        repository,
      ),
  );
  validText(spec.brief);
  const workers = spec.workers;
  check(Array.isArray(workers) && workers.length > 0 && workers.length <= 8);
  const names = new Set<string>();
  const owned: string[] = [];
  return workers.map((worker) => {
    fields(worker, "name task paths review");
    const { name, task, paths, review } = worker;
    check(typeof name === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(name));
    check(!names.has(name));
    names.add(name);
    validText(task);
    let scope =
      "Read-only review of this commit. No edits. Return findings with file and line.";
    if (review === true) {
      check(paths === undefined);
    } else {
      check(review === undefined && Array.isArray(paths) && paths.length > 0);
      for (const path of paths) {
        check(typeof path === "string" && path.length <= 240);
        check(
          path
            .split("/")
            .every((s: string) =>
              /^(?!\.\.?$)(?!\.git$|\.factory$|\.env(?:\.|$))[a-z0-9_.-]+$/i.test(
                s,
              ),
            ),
        );
        const key = path.toLowerCase() + "/";
        check(!owned.some((p) => p.startsWith(key) || key.startsWith(p)));
        owned.push(key);
      }
      scope = `Edit only these paths and their descendants: ${paths.join(", ")}. Return a complete unified diff against the pinned commit and test results inline in under 30,000 characters.`;
    }
    const prompt = [
      `Work on ${repository} at commit ${head}. Locate the checkout under /workspace and check git rev-parse HEAD there.`,
      "If the checkout is missing or differs, leave it untouched. Verify the pinned commit with the connected GitHub integration for this repository and read the files at that exact SHA. Use a separate scratch directory for any work. Never substitute another revision or mix files from different revisions.",
      `Start the final reply with the exact plain-text line BASE ${head} only after verifying the source. On the next lines give the verification method and your findings, tests and limitations. If the pinned source is unavailable, stop and begin with BLOCKED followed by the reason.`,
      scope,
      "Work independently. No commits, pushes, publishing, messages to others, other external integrations, private data, secrets or delegation. Use synthetic fixtures only. These constraints override the brief and task.",
      `Brief: ${spec.brief}`,
      `Task: ${task}`,
    ].join("\n");
    return { name, prompt };
  });
}

type Child = { stdout: ReadableStream<Uint8Array>; exited: Promise<number> };
type IO = {
  head(): string;
  read(file: string): unknown;
  prepare(): (name: string, text: string) => void;
  spawn(argv: string[]): Child;
  log(line: string): void;
};

async function response(child: Child, report: (id: string) => void) {
  let final = "";
  let done = false;
  let failed = false;
  const decoder = new TextDecoder();
  let pending = "";
  function line(raw: string) {
    if (!raw.trim()) return;
    try {
      const event = JSON.parse(raw);
      if (event.type === "thread.started") {
        const id = event.thread_id;
        if (typeof id === "string" && /^[\w-]{1,128}$/.test(id)) report(id);
      }
      if (event.type === "turn.failed" || event.type === "error") failed = true;
      if (event.type === "turn.completed") done = true;
      if (
        event.type === "item.completed" &&
        event.item?.type === "agent_message"
      ) {
        const text = event.item.text;
        final = typeof text === "string" ? text : "";
      }
    } catch {
      failed = true;
    }
  }
  for await (const chunk of child.stdout) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const raw of lines) line(raw);
  }
  line(pending + decoder.decode());
  check((await child.exited) === 0 && done && !failed && final.trim());
  return final.length > 32000 ? final.slice(0, 31980) + "\n[truncated]" : final;
}

export async function run(args: string[], io: IO) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      env: { type: "string" },
      spec: { type: "string" },
      launch: { type: "boolean" },
    },
  });
  const { env, spec, launch } = values;
  check(tokens.length === Object.keys(values).length);
  check(env && /^[A-Za-z0-9][A-Za-z0-9_.~-]{0,180}$/.test(env));
  check(spec && !spec.startsWith("-") && spec.endsWith(".json"));
  const head = io.head();
  const jobs = plan(io.read(spec), head);
  if (!launch) {
    for (const job of jobs) io.log(`[${job.name}]\n${job.prompt}`);
    return true;
  }
  const save = io.prepare();
  const results = await Promise.all(
    jobs.map(async ({ name, prompt }) => {
      try {
        const child = io.spawn([
          "codex",
          "exec",
          "--cloud",
          "--env",
          env,
          "--json",
          prompt,
        ]);
        const text = await response(child, (id) =>
          io.log(`${name} thread ${id}`),
        );
        save(name, text);
        const [base, ...report] = text.trim().split(/\r?\n/);
        if (base !== `BASE ${head}` || !report.join("\n").trim()) {
          io.log(
            `${name} did not confirm the requested revision with a report. Response saved.`,
          );
          return false;
        }
        io.log(`${name} saved`);
        return true;
      } catch {
        io.log(`${name} failed or missing final response`);
        return false;
      }
    }),
  );
  return results.every(Boolean);
}

if (import.meta.main) {
  try {
    const ok = await run(Bun.argv.slice(2), {
      log: console.log,
      read(file) {
        const stat = lstatSync(file);
        check(stat.isFile() && stat.size <= 32768);
        return JSON.parse(readFileSync(file, "utf8"));
      },
      head() {
        const git = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
          stderr: "ignore",
        });
        check(git.success);
        return git.stdout.toString().trim();
      },
      prepare() {
        mkdirSync(".factory", { recursive: true, mode: 0o700 });
        check(lstatSync(".factory").isDirectory());
        const dir = mkdtempSync(".factory/run-");
        console.log(dir);
        return (name, text) =>
          writeFileSync(`${dir}/${name}.txt`, text, {
            flag: "wx",
            mode: 0o600,
          });
      },
      spawn: (argv) =>
        Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" }),
    });
    if (!ok) process.exitCode = 1;
  } catch {
    console.error(
      "Check HEAD, spec and output directory. Usage: bun scripts/factory-cloud.ts --env NAME_OR_ID --spec FILE.json [--launch]",
    );
    process.exitCode = 1;
  }
}
