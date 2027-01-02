import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { eq } from "drizzle-orm";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedOffer, makeParsedTitle } from "../test-utils/fixtures";
import { getDb, jobs, notificationLog, notifiers } from "../db/schema";
import {
  createNotifier,
  createUser,
  trackTitle,
  upsertTitles,
} from "../db/repository";
import * as timeUtils from "./time-utils";
import * as registry from "../notifications/registry";
import * as content from "../notifications/content";
import {
  PartialDeliveryError,
  PermanentDeliveryError,
} from "../notifications/types";
import { processJobs } from "./worker";
import { registerNotificationJobs } from "./notifications";
import { enqueueJob, getRecentJobs, registerCron } from "./queue";
import { checkStreamingAlerts } from "./check-streaming-alerts";
import {
  insertPersonCreditAlerts,
  listPersonCreditAlerts,
} from "../db/repository/person-follows";

const currentTime = timeUtils.getCurrentTimeInTimezone;
const localDate = "2026-09-17"; // Thursday in Auckland, Wednesday in UTC.
let spies: ReturnType<typeof spyOn>[] = [];
let userId: string;
let send: ReturnType<typeof mock>;

beforeEach(async () => {
  setupTestDb();
  await registerNotificationJobs();
  userId = await createUser("digest", "hash");
  send = mock(async () => {});
  spies.push(
    spyOn(timeUtils, "getCurrentTimeInTimezone").mockImplementation((tz) =>
      currentTime(tz, new Date("2026-09-16T21:05:00Z")),
    ),
    spyOn(registry, "getProvider").mockReturnValue({
      name: "discord",
      send,
      validateConfig: () => ({ valid: true }),
    }),
  );
  for (const date of ["2026-09-16", localDate, "2026-09-23", "2026-09-24"]) {
    const id = `movie-${date}`;
    await upsertTitles([
      makeParsedTitle({
        id,
        title: date,
        releaseDate: date,
        offers: [makeParsedOffer({ titleId: id })],
      }),
    ]);
    await trackTitle(id, userId);
  }
});

afterEach(() => {
  spies.forEach((spy) => spy.mockRestore());
  spies = [];
  teardownTestDb();
});

it("does not resend a streaming alert after a partial delivery", async () => {
  await createNotifier(userId, "apprise", "Apprise", {}, "09:03", "UTC");
  send.mockRejectedValue(new PartialDeliveryError("some failed (424)"));
  await checkStreamingAlerts([`movie-${localDate}`]);
  await checkStreamingAlerts([`movie-${localDate}`]);
  expect(send).toHaveBeenCalledTimes(1);
  const log = await getDb().select().from(notificationLog).all();
  expect(log.map((entry) => entry.status)).toEqual(["failure"]);
});

describe("digest modes through the local queue", () => {
  async function dispatch(
    history: "completed" | "failed" | "hidden" = "completed",
  ) {
    const id = enqueueJob("send-notifications");
    await processJobs();
    // Per-destination failures are handled without retrying the whole batch.
    const stored = getDb().select().from(jobs).where(eq(jobs.id, id)).get();
    expect(stored?.status).toBe("completed");
    const entry = getRecentJobs().find((job) => job.id === id);
    if (history === "hidden") expect(entry).toBeUndefined();
    else expect(entry?.status).toBe(history);
  }
  async function notifier(mode: string | null, day: number | null = null) {
    return createNotifier(
      userId,
      "discord",
      "Digest",
      {},
      "09:03",
      "Pacific/Auckland",
      mode,
      day,
    );
  }

  for (const mode of ["daily", null]) {
    it(`keeps ${mode ?? "default"} digests limited to the local date`, async () => {
      await notifier(mode);
      await dispatch();
      expect(send).toHaveBeenCalledTimes(1);
      expect(
        send.mock.calls[0][1].movies.map(
          (movie: { title: string }) => movie.title,
        ),
      ).toEqual([localDate]);
      expect(
        (await getDb().select().from(notificationLog).all())[0].eventKind,
      ).toBe("episode_air");
    });
  }

  it("disables a notifier on a permanent delivery failure, keeps it on a retryable one (#1351)", async () => {
    const dead = await notifier("daily");
    const flaky = await notifier("daily");
    send.mockImplementation(async (config: Record<string, string>) => {
      throw config.which === "dead"
        ? new PermanentDeliveryError("Discord webhook failed (404)")
        : new Error("Discord webhook failed (500)");
    });
    await getDb()
      .update(notifiers)
      .set({ config: JSON.stringify({ which: "dead" }) })
      .where(eq(notifiers.id, dead));
    await dispatch("failed");
    const enabled = async (id: string) =>
      (
        await getDb()
          .select({ enabled: notifiers.enabled })
          .from(notifiers)
          .where(eq(notifiers.id, id))
          .get()
      )?.enabled;
    expect(await enabled(dead)).toBe(0);
    expect(await enabled(flaky)).toBe(1);
  });

  it("sends and caches seven-day content on the configured local weekday", async () => {
    registerCron("send-notifications", "* * * * *");
    const weekly = spyOn(content, "buildWeeklyDigestContent");
    spies.push(weekly);
    await notifier("weekly", 4);
    await notifier("weekly", 4);
    await dispatch();
    expect(weekly).toHaveBeenCalledTimes(1);
    expect(weekly).toHaveBeenCalledWith(userId, localDate, "2026-09-24");
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls[0][1].movies
        .map((movie: { title: string }) => movie.title)
        .sort(),
    ).toEqual([localDate, "2026-09-23"]);
    expect(
      (await getDb().select().from(notificationLog).all()).every(
        (entry) => entry.eventKind === "digest",
      ),
    ).toBe(true);
    await dispatch("hidden");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("hides checks with no destinations or no due notifications", async () => {
    await dispatch("hidden");
    await createNotifier(
      userId,
      "discord",
      "Later",
      {},
      "18:00",
      "Pacific/Auckland",
    );
    await dispatch("hidden");
    expect(send).not.toHaveBeenCalled();
  });

  for (const mode of ["daily", "weekly"]) {
    it(`hides empty ${mode} digests even when the schedule is advanced`, async () => {
      const id = await notifier(mode, 4);
      spies.push(
        spyOn(
          content,
          mode === "daily"
            ? "buildNotificationContent"
            : "buildWeeklyDigestContent",
        ).mockResolvedValue({ episodes: [], movies: [], date: localDate }),
      );
      await dispatch("hidden");
      expect(send).not.toHaveBeenCalled();
      expect(
        getDb().select().from(notifiers).where(eq(notifiers.id, id)).get()
          ?.lastSentDate,
      ).toBe(localDate);
    });
  }

  it("shows a mixed batch once as failed even when the next delivery succeeds", async () => {
    await notifier("daily");
    await notifier("daily");
    send.mockRejectedValueOnce(new Error("unavailable"));
    await dispatch("failed");
    expect(send).toHaveBeenCalledTimes(2);
    expect(getRecentJobs()).toHaveLength(1);
  });

  it("keeps a failed check visible if building its content throws before delivery", async () => {
    await notifier("daily");
    spies.push(
      spyOn(content, "buildNotificationContent").mockRejectedValue(
        new Error("content unavailable"),
      ),
    );
    await dispatch("failed");
    expect(send).not.toHaveBeenCalled();
  });

  it("delivers pending New credits to every notifier, then clears them", async () => {
    const ids = [await notifier("daily"), await notifier("weekly", 4)];
    const credit = {
      personId: 31,
      creditKey: "movie:2",
      personName: "Tom Hanks",
      title: "Upcoming",
      role: "Captain",
      releaseDate: "2099-01-01",
      posterPath: null,
    };
    await insertPersonCreditAlerts(ids, [credit]);

    await dispatch();

    expect(send).toHaveBeenCalledTimes(2);
    for (const call of send.mock.calls) {
      expect(call[1].personCredits).toEqual([
        {
          personName: "Tom Hanks",
          title: "Upcoming",
          role: "Captain",
          releaseDate: "2099-01-01",
          posterUrl: null,
        },
      ]);
    }
    for (const id of ids) {
      expect(await listPersonCreditAlerts(id)).toEqual([]);
    }
  });

  it("skips weekly digests on other local weekdays", async () => {
    await notifier("weekly", 0);
    await dispatch("hidden");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps separately enabled streaming alerts when scheduled digests are off", async () => {
    const id = await notifier("off");
    await dispatch("hidden");
    expect(send).not.toHaveBeenCalled();
    expect(
      (await getDb().select().from(notifiers).where(eq(notifiers.id, id)).get())
        ?.enabled,
    ).toBe(1);
    await checkStreamingAlerts([`movie-${localDate}`]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].streamingAlerts[0].kind).toBe("arrival");
  });
});
