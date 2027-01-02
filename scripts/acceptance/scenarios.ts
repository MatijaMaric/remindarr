// Sent on stdin to a disposable, offline container by ../acceptance.ts.
// Exercise the published HTTP contracts without importing application code.
import assert from "node:assert/strict";
import { readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { expect } from "bun:test";

const origin = "http://127.0.0.1:3000";
const passwordFile = "/app/data/admin-password.txt";
const sessionFile = "/app/data/.acceptance-session";
const movie = {
  id: "movie-900001",
  title: "Lighthouse Noć",
  object_type: "MOVIE",
  genres: ["Drama"],
  original_language: "hr",
  runtime_minutes: 91,
  release_date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
};
const notes = "Friday film night";

type Options = {
  cookie?: string;
  method?: string;
  body?: object;
  status?: number;
};

async function request(path: string, options: Options = {}) {
  const { cookie, method = "GET", body, status = 200 } = options;
  const response = await fetch(origin + path, {
    method,
    headers: {
      origin,
      ...(cookie && { cookie }),
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const route = path.replace(/[0-9a-f]{32}/gi, "[redacted]");
  assert.equal(
    response.status,
    status,
    `${method} ${route} returned ${response.status}, expected ${status}`,
  );
  return response;
}

async function check(path: string, expected: object, cookie?: string) {
  const response = await request(path, { cookie });
  expect(await response.json(), path).toMatchObject(expected);
}

async function signIn(username: string, password: string) {
  const response = await request("/api/auth/sign-in/username", {
    method: "POST",
    body: { username, password },
  });
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  assert(cookie, "Local sign-in did not set a session cookie");
  return cookie;
}

const pocketIdOnly = {
  local: false,
  passkey: false,
  oidc: { name: "Pocket ID", providerId: "pocketid" },
};

async function checkBoot(oidc: boolean) {
  assert(process.getuid?.() !== 0, "The image must run as a non-root user");
  await check("/api/health", { status: "ok" });
  await check(
    "/api/auth/custom/providers",
    oidc ? pocketIdOnly : { local: true, passkey: true, oidc: null },
  );
  const page = await (await request("/settings/account")).text();
  assert(page.includes('id="root"'), "Missing SPA root at a deep link");
  const entry = page.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert(entry, "Missing compiled frontend script");
  const js = await request(entry);
  assert(
    js.headers.get("content-type")?.includes("javascript"),
    "Expected the JS bundle",
  );
  await request("/assets/missing.js", { status: 404 });
  const missing = await request("/api/unknown-route", { status: 404 });
  expect(await missing.json()).toMatchObject({ error: "Not Found" });
  await request("/api/track", { status: 401 });
  await request("/api/jobs", { status: 401 });
}

function adminPassword() {
  const password = readFileSync(passwordFile, "utf8").match(
    /Default admin password:\s*(\S+)/,
  )?.[1];
  assert(password, "Missing bootstrap password");
  return password;
}

async function checkOidcOnly() {
  async function blocked(path: string, body?: object) {
    const response = await request(`/api/auth/${path}`, {
      method: body ? "POST" : "GET",
      body,
      status: 403,
    });
    expect(await response.json(), path).toMatchObject({
      error: "Pocket ID sign-in required",
    });
  }
  // Use the password that successfully authenticated against this same database.
  const credentials = { username: "admin", password: adminPassword() };
  await blocked("sign-in/username", credentials);
  const unavailable = await request("/api/auth/sign-in/social", {
    method: "POST",
    body: { provider: "pocketid", callbackURL: "/" },
    status: 503,
  });
  expect(await unavailable.json()).toMatchObject({
    error: "Pocket ID is unavailable",
  });
  await check("/api/auth/custom/providers", pocketIdOnly);
  await blocked("sign-in/username", credentials);
  await blocked("sign-in/email", {
    email: "guest@example.test",
    password: crypto.randomUUID(),
  });
  await blocked("sign-up/email", {
    username: "newmember",
    name: "New Member",
    email: "newmember@example.test",
    password: crypto.randomUUID(),
  });
  await blocked("passkey/generate-authenticate-options");
  await blocked("passkey/generate-register-options");
  await blocked("sign-in/social", { provider: "other", callbackURL: "/" });

  // The original local session survived a normal restart. It must not
  // survive a change of authentication policy, even for cached reads.
  const cookie = readFileSync(sessionFile, "utf8");
  unlinkSync(sessionFile);
  await request("/api/track", { cookie, status: 401 });
  await request("/api/admin/users", { cookie, status: 401 });
  await check("/api/health", { status: "ok" });
}

async function seed() {
  for (const file of [passwordFile, "/app/data/auth-secret"]) {
    assert.equal(
      statSync(file).mode & 0o777,
      0o600,
      `Unexpected permissions on ${file}`,
    );
  }
  const admin = await signIn("admin", adminPassword());
  await check("/api/admin/users", { total: 1 }, admin);
  await check("/api/jobs", { backgroundJobsEnabled: false }, admin);
  await request("/api/admin/maintenance/run-jobs", {
    cookie: admin,
    method: "POST",
    status: 503,
  });
  const guestPassword = crypto.randomUUID();
  await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      username: "guest",
      name: "Guest",
      email: "guest@example.test",
      password: guestPassword,
    },
  });
  const guest = await signIn("guest", guestPassword);
  await request("/api/admin/users", { cookie: guest, status: 403 });

  await request(`/api/track/${movie.id}`, {
    cookie: admin,
    method: "POST",
    body: { titleData: movie, notes },
  });
  await request(`/api/watched/movies/${movie.id}`, {
    cookie: admin,
    method: "POST",
  });
  await checkAchievementJob(admin, "pending");
  await request(`/api/ratings/${movie.id}`, {
    cookie: admin,
    method: "POST",
    body: { rating: "LOVE" },
  });
  await check(
    "/api/search?q=Lighthouse&type=MOVIE",
    { titles: [{ id: movie.id, isTracked: true }] },
    admin,
  );
  await check(
    `/api/calendar?month=${movie.release_date.slice(0, 7)}`,
    { titles: [{ id: movie.id }] },
    admin,
  );
  await check(
    "/api/titles?type=MOVIE&language=hr",
    { titles: [{ id: movie.id, is_tracked: true, is_watched: true }] },
    admin,
  );

  // Saving the same copy twice must not duplicate it or change either user's watchlist.
  for (let i = 0; i < 2; i++) {
    await request(`/api/owned/${movie.id}`, {
      cookie: admin,
      method: "PUT",
      body: { formats: ["dvd"] },
    });
  }
  await check(
    `/api/details/movie/${movie.id}`,
    { title: { owned_formats: ["dvd"] } },
    admin,
  );
  const mine = "/api/browse?category=popular&onlyMine=true";
  await check(mine, { titles: [{ id: movie.id, isTracked: true }] }, admin);
  await check(mine, { titles: [] }, guest);
  await check(
    `/api/details/movie/${movie.id}`,
    {
      title: {
        owned_formats: [],
        is_tracked: false,
        is_watched: false,
        notes: null,
      },
    },
    guest,
  );
  await check("/api/track", { count: 0, titles: [] }, guest);
  await check(
    "/api/track",
    { count: 1, titles: [{ id: movie.id, notes }] },
    admin,
  );
  await checkReleaseFeed(guest);

  const tokenResponse = await request("/api/share/token", {
    cookie: admin,
    method: "POST",
  });
  const { token } = (await tokenResponse.json()) as { token: string };
  assert(/^[a-f0-9]{32}$/.test(token), "Invalid watchlist token");
  const shared = await request(`/api/share/watchlist/${token}`);
  const { titles } = (await shared.json()) as {
    titles: Record<string, unknown>[];
  };
  assert.equal(titles[0]?.id, movie.id);
  for (const key of ["notes", "tags", "is_watched", "owned_formats"]) {
    assert(!(key in titles[0]), `Unexpected private field on share: ${key}`);
  }
  await request("/api/share/token", { cookie: admin, method: "DELETE" });
  await request(`/api/share/watchlist/${token}`, { status: 404 });

  // Keep the synthetic cookie entirely inside this run's throwaway volume.
  writeFileSync(sessionFile, admin, { mode: 0o600, flag: "wx" });
}

// Exercise imports without an external catalog and subscribe as a calendar
// client would. Rotating the link must also invalidate a cached calendar.
async function checkReleaseFeed(cookie: string) {
  const release = {
    id: "movie-900002",
    object_type: "MOVIE",
    title: "Next Friday",
    release_date: new Date(Date.now() + 7 * 86_400_000)
      .toISOString()
      .slice(0, 10),
  };
  const imported = await request("/api/track/import", {
    method: "POST",
    cookie,
    body: { titles: [release, {}] },
  });
  expect(await imported.json()).toMatchObject({ imported: 1, skipped: 1 });
  await check(
    "/api/browse?category=upcoming",
    {
      titles: [{ id: release.id, isTracked: true }],
    },
    cookie,
  );
  const rotate = () =>
    request("/api/feed/token/regenerate", { cookie, method: "POST" });
  const { token } = (await (await rotate()).json()) as { token: string };
  assert(/^[a-f0-9]{32}$/.test(token), "Invalid calendar token");
  const feed = `/api/feed/calendar.ics?token=${token}`;
  const response = await request(feed);
  assert(response.headers.get("content-type")?.startsWith("text/calendar"));
  const calendar = await response.text();
  assert(calendar.includes(`SUMMARY:${release.title}\r\n`));
  assert(
    calendar.includes(
      `DTSTART;VALUE=DATE:${release.release_date.replaceAll("-", "")}\r\n`,
    ),
  );
  await rotate();
  await request(feed, { status: 401 });
}

// A watched movie queues an achievement update. Pausing the worker must
// preserve it for the next start, even with no TMDB service configured.
async function checkAchievementJob(
  cookie: string,
  expected: "pending" | "completed",
) {
  const deadline = Date.now() + 10_000;
  while (true) {
    const jobs = await request("/api/jobs", { cookie });
    const { recentJobs, stats } = (await jobs.json()) as {
      recentJobs: { name: string; status: string }[];
      stats: Record<string, unknown>;
    };
    for (const name of [
      "migrate-titles",
      "migrate-backdrops",
      "migrate-offers",
      "backfill-achievements",
    ]) {
      assert(
        !Object.hasOwn(stats, name),
        `Fresh install unexpectedly started ${name}`,
      );
    }
    const status = recentJobs.find(
      (job) => job.name === "evaluate-achievements",
    )?.status;
    if (
      expected === "pending" ||
      status === "completed" ||
      Date.now() >= deadline
    ) {
      assert.equal(status, expected, `Achievement job should be ${expected}`);
      return;
    }
    await Bun.sleep(250);
  }
}

async function verify(recovered: boolean) {
  // A normal restart must accept the same cookie. An offline restore into
  // a fresh directory must require a login and keep the original credentials.
  let cookie = readFileSync(sessionFile, "utf8");
  if (recovered) {
    await request("/api/track", { cookie, status: 401 });
    cookie = await signIn("admin", adminPassword());
  }
  await check("/api/admin/users", { total: 2 }, cookie);
  await check("/api/jobs", { backgroundJobsEnabled: !recovered }, cookie);
  await checkAchievementJob(cookie, "completed");
  await check(
    "/api/track/export",
    {
      version: 1,
      titles: [{ id: movie.id, title: movie.title, notes, is_watched: true }],
    },
    cookie,
  );
  await check(`/api/ratings/${movie.id}`, { user_rating: "LOVE" }, cookie);
  await check(
    "/api/stats",
    {
      overview: {
        tracked_movies: 1,
        watched_movies: 1,
        watch_time_minutes: movie.runtime_minutes,
      },
      genres: [{ genre: "Drama", count: 1 }],
    },
    cookie,
  );
  const history = await request(`/api/watched/history/${movie.id}`, { cookie });
  const play = (await history.json()) as { history: { watchedAt: string }[] };
  const year = play.history[0].watchedAt.slice(0, 4);
  await check(
    `/api/stats/year/${year}`,
    {
      movies_watched: 1,
      watch_time_minutes: movie.runtime_minutes,
      first_watch: { title_id: movie.id },
    },
    cookie,
  );
}

const phase = Bun.argv[2];
assert(
  Bun.argv[1] === "-" &&
    ["seed", "restart", "recovered", "oidc"].includes(phase),
  "Run via bun run factory:smoke",
);
await checkBoot(phase === "oidc");
if (phase === "seed") await seed();
else if (phase === "oidc") await checkOidcOnly();
else await verify(phase === "recovered");
console.log(`Remindarr ${phase} passed`);
