# A software factory for one maintainer

You decide what a user should experience. Give agents a small piece of that work, a way to exercise it locally, and a clear point at which to stop. In Remindarr, `bun run factory` runs the project checks and tests the built container. Your coding assistant coordinates the work. The app needs no agent service.

## Try it in Codex

Open the repository and paste this as a first task. It checks an existing promise from the [glossary](../GLOSSARY.md), so a successful run can end with zero code changes.

```text
Read AGENTS.md. Create two synthetic accounts and one synthetic title.
Save the same DVD twice as Alice. Alice should see one owned copy, Bob
should see none, and neither watchlist should change.
Run the existing tests first. Add a regression test for any uncovered
assertion. Fix only defects you reproduce. Use a second agent to verify
the result independently. Run `bun run factory` on the combined change.
Report evidence for each promise, gaps and rollback steps. Keep it local.
```

For the next job, replace the DVD scenario with an example input, the expected result, and one thing that must stay unchanged. Set a time or experiment budget for open-ended work. Add this paragraph for parallel implementation.

```text
Split the work into independently testable changes. Give each writing
agent a separate Git worktree from the same commit, its own files and
a focused test command. Keep shared contracts and the lockfile with one
owner. Return a patch and test evidence per change. Integrate in dependency
order. Have a fresh reviewer try one extra case from the original brief.
Keep acceptance checks intact. Do not push, publish or deploy.
```

## Send a small job to Codex Cloud

Sign in with the Codex CLI and select a cloud environment connected to this repository. Run the first command to **preview** the prompts locally. Replace `ENV_ID` with your environment ID. The second command explicitly launches the workers.

```sh
bun run factory:cloud --env ENV_ID --spec scripts/factory-cloud.example.json
bun run factory:cloud --env ENV_ID --spec scripts/factory-cloud.example.json --launch
```

The [sample brief](../scripts/factory-cloud.example.json) gives one worker ownership of a test file and another a read-only isolation review. Copy that JSON to create a different job. Set `repository` to the GitHub owner and repository connected to your environment, including when using a fork. Give each editor a unique name, a task and disjoint relative paths. For a reviewer, use `"review": true` without paths. The CLI launches up to eight jobs in parallel and prints the thread IDs. It passes the brief and task text to Codex Cloud. Use sanitized instructions. Keep backups, credentials and private host details local.

The launcher pins the current Git commit. Uncommitted work stays local. The worker first checks its cloud checkout. If the environment started on another branch, the worker can read the pinned revision through the connected GitHub integration in a separate directory. A branch under review must already be accessible to the worker. A partial set of files can support a review even when the worker cannot build the entire project.

Review the replies in the printed `.factory/run-*/` directory. The launcher exits unsuccessfully if a worker fails to give a report beginning with `BASE <requested commit>`. This line records what the worker says it verified. Inspect its evidence and any missing tests before accepting the result. File ownership and review-only status are instructions to the workers. If a thread loses its connection, inspect that thread before launching a replacement. Responses longer than 32,000 characters are marked as truncated. The launcher leaves the worktree and remote branches alone. Inspect every diff, run `git apply --check` on a complete patch and repeat the tests on the integrated checkout.

## Run and review a job

1. **Establish the baseline.** From a clean checkout, follow [development setup](../README.md#development). Run the closest check before editing. For the example above, start with `bun test server/routes/owned.test.ts`. The [existing test](../server/routes/owned.test.ts) covers duplicate formats in one request. Repeating the request and reading both watchlists exercises a different case.
2. **Isolate concurrent work.** A new worktree starts from committed files. Install dependencies in each with `bun install --frozen-lockfile`. Give each instance its own temporary database and free port. Run the [core browser suite](../playwright.core.config.ts) one checkout at a time on the same host because it reserves ports 4337–4339. Use synthetic data and local stand-ins for external services. Keep production credentials and private backups out of agent inputs, fixtures and logs.
3. **Prove the change.** Run the focused regression and `bun run check:fast` during development. For schema changes run `bun run eval:migrations`. For browser behavior install the test browsers once with `bunx playwright install chromium firefox webkit`, then run `bun run test:e2e:core`. Inspect the changed path with a fresh account.
4. **Verify the combined result.** With Docker running, run `bun run factory` at the repository root. Ask the reviewer to check a different boundary, such as clearing a format for one user while another owns the same title. Send reproducible failures back to the owner, fix them and rerun. Record the revision, commands, results, unresolved risks and rollback steps. A skipped or blocked check stays open.
5. **Improve the next run.** Turn recurring manual checks into fixtures or tests. Keep one short handoff with the last passing revision, failed example and next action so a new session can resume.

### Measure a performance change

Use `bun run benchmark:sync` for repeated catalog writes and a 1,000-item import. Use `bun run benchmark:watchlist` for private and public lists plus upcoming episodes on 500 titles and 18,000 episodes. Both create isolated fixtures. Compare the same input and build settings on the same machine before and after the change. The sync test reports a data fingerprint. The watchlist benchmark checks ownership, visibility and watch history before timing reads.

The [500-title journey](../e2e/core-journey.spec.ts) measures time from navigation to the first visible title in a narrow browser window. In each checkout, run these commands on the same idle machine, one checkout at a time.

```sh
bun run build
bunx playwright test -c playwright.core.config.ts --project=chromium --grep "500-title" --repeat-each=5
```

Save the `watchlist-render.json` attachments from `test-results/` before the next run. Compare the median and range of `navigationToFirstTitleMs` with the same browser and fixture. Alternate baseline and candidate runs if the result is close. Require the same output and passing behavior checks. This measures the user journey. Profile the relevant server or Rust operation separately to explain any difference.

## Where the practices come from

- **Lauren Tan (@poteto)** makes it possible to run the actual app, replay a migration or inspect a saved result before scaling up parallel work. See the [pstack verification guide](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/06-verify-and-ship.md).
- **Andrej Karpathy** fixes the evaluator and time budget, records a baseline, and logs which changes helped in [autoresearch](https://github.com/karpathy/autoresearch/blob/master/program.md). The watchlist experiment adapts that research method to an app.
- **Theo Browne** describes [feeding review comments back to the coding agent](https://www.youtube.com/watch?v=q1D90-uGvBg&t=1795s). [T3 Code documents separate worktrees](https://t3.codes/docs/subagents) for concurrent edits.
- **xQc** [tests and fixes driving during a game build](https://www.youtube.com/watch?v=jNshDparTv8&t=8322s) and [playtests again](https://www.youtube.com/watch?v=jNshDparTv8&t=16898s). This is a live example of giving concrete feedback on a running product. It offers little evidence about production deployment.
- **ThePrimeagen** [challenges the factory premise](https://x.com/ThePrimeagen/status/2128938921732309390) ([archived excerpt](https://thesoftwarefactory.org/people/primeagen/)). His argument for precise human decisions matters for questions such as which data another account may see.
- **Matt Pocock** [breaks a spec into demonstrable changes with explicit dependencies](https://github.com/mattpocock/skills/blob/main/skills/engineering/to-tickets/SKILL.md). **Steve Yegge** uses [a coordinator and persistent handoffs](https://steve-yegge.medium.com/welcome-to-gas-town-4f25ee16dd04) so another session can resume work.
- **Justin McCarthy and the StrongDM team** [separate acceptance scenarios from implementation and simulate external services](https://factory.strongdm.ai/). The checks in this repository are public. Keep one additional case with the reviewer to get an independent result.
