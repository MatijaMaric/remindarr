import { test } from "bun:test";
import assert from "node:assert/strict";
import { run } from "./factory-cloud";

const args = ["--env", "demo", "--spec", "../demo.json"];
const launch = [...args, "--launch"];
const edit = { name: "edit", task: "Fix $(demo)", paths: ["demo"] };
const review = { name: "review", task: "Inspect", review: true };
const message = (text: string) => ({
  type: "item.completed",
  item: { type: "agent_message", text },
});

const base = "a".repeat(40);
const verified = `BASE ${base}\ndone`;

function fake(workers: unknown[] = [edit, review], text = verified) {
  const calls: string[][] = [];
  const logs: string[] = [];
  const saved = new Map<string, string>();
  let prepared = false;
  const io = {
    read: () => ({
      repository: "example/project",
      brief: "Synthetic",
      workers,
    }),
    head: () => base,
    log: (s: string) => logs.push(s),
    prepare() {
      prepared = true;
      return (name: string, value: string) => saved.set(name, value);
    },
    spawn(argv: string[]) {
      calls.push(argv);
      const data = [
        { type: "thread.started", thread_id: "id-1" },
        message("intermediate"),
        {
          type: "item.completed",
          item: { type: "command_execution", text: "hidden" },
        },
        message(text),
        { type: "turn.completed" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n");
      const bytes = new TextEncoder().encode(data);
      return {
        exited: Promise.resolve(0),
        stdout: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, 17));
            controller.enqueue(bytes.slice(17));
            controller.close();
          },
        }),
      };
    },
  };
  return { io, calls, saved, logs, prepared: () => prepared };
}

test("dry run pins both prompts with no side effects", async () => {
  const f = fake();
  assert.ok(await run(args, f.io));
  assert.equal(f.calls.length, 0);
  assert.equal(f.prepared(), false);
  assert.ok(f.logs.every((s) => s.includes(f.io.head())));
  assert.ok(f.logs.every((s) => s.includes("example/project")));
  for (const prompt of f.logs) {
    assert.match(prompt, /leave it untouched/);
    assert.match(prompt, /connected GitHub integration/);
    assert.ok(prompt.includes(`BASE ${base}`));
  }
  assert.match(f.logs[0], /only these paths.*demo/);
  assert.match(f.logs[1], /Read-only review/);
});

test("rejects unsafe plans before launch", async () => {
  for (const repository of [
    "",
    "bad",
    "one/../two",
    "one/..",
    "one/two\nextra",
    "one/two?secret",
  ]) {
    const f = fake();
    await assert.rejects(
      run(launch, {
        ...f.io,
        read: () => ({ ...f.io.read(), repository }),
      }),
    );
    assert.equal(f.prepared(), false);
  }
  for (const bad of [
    edit,
    { ...review, paths: ["x"] },
    { ...review, name: "../x" },
    ...["DEMO/a", "../x", "/x", "a//b", ".git/config", "*"].map((p) => ({
      ...edit,
      name: "other",
      paths: [p],
    })),
  ]) {
    const f = fake([edit, bad]);
    await assert.rejects(run(launch, f.io));
    assert.equal(f.prepared(), false);
  }
  const f = fake();
  await assert.rejects(run([...launch, "--launch"], f.io));
  await assert.rejects(run([...launch, "--other"], f.io));
  await assert.rejects(run(launch, { ...f.io, head: () => "bad" }));
  assert.equal(f.calls.length, 0);
});

test("passes one literal prompt and retains only final messages", async () => {
  const f = fake();
  assert.ok(await run(launch, f.io));
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0].slice(0, -1), [
    "codex",
    "exec",
    "--cloud",
    "--env",
    "demo",
    "--json",
  ]);
  assert.ok(f.calls[0][6].includes("$(demo)"));
  assert.equal(f.saved.get("edit"), verified);
  assert.equal(f.saved.size, 2);
  assert.ok(f.logs.includes("review thread id-1"));
  assert.doesNotMatch(f.logs.join(" "), /hidden|intermediate|done/);
});

test("a missing or mismatched base keeps the report and fails the run", async () => {
  for (const text of [
    "BLOCKED checkout missing",
    "no revision confirmed",
    `BASE ${"b".repeat(40)}\nother branch`,
    `BASE ${base}\n`,
    `unverified report\nBASE ${base}\ndone`,
  ]) {
    const f = fake([review], text);
    assert.equal(await run(launch, f.io), false);
    assert.equal(f.saved.get("review"), text);
    assert.ok(f.logs.some((s) => s.includes("did not confirm")));
  }
});

test("a verified response can use Windows line endings", async () => {
  const f = fake([review], `BASE ${base}\r\nChecked the pinned commit.\r\n`);
  assert.equal(await run(launch, f.io), true);
});

test("one failure preserves bounded sibling result", async () => {
  const f = fake(undefined, verified + "a".repeat(40000));
  const ok = await run(launch, {
    ...f.io,
    spawn(argv) {
      const child = f.io.spawn(argv);
      if (f.calls.length === 1) child.exited = Promise.resolve(1);
      return child;
    },
  });
  assert.equal(ok, false);
  assert.equal(f.saved.has("edit"), false);
  assert.ok(f.saved.get("review")!.length <= 32000);
  assert.match(f.saved.get("review")!, /\[truncated\]$/);
});
