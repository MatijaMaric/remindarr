import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime,
  spyOn,
} from "bun:test";
import { eq } from "drizzle-orm";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedTitle, makeParsedOffer } from "../test-utils/fixtures";
import { getDb, notifiers, users, providers, offers } from "../db/schema";
import { getRawDb } from "../db/bun-db";
import {
  createUser,
  createNotifier,
  upsertTitles,
  trackTitle,
  markNotifierSent,
  getDueNotifiers,
  getUnalertedProviders,
  setRemindOnRelease,
  markAlerted,
  getArrivalAlertedProviders,
  updateNotifier,
} from "../db/repository";
import { enqueueAdhoc, cancelReleaseReminder } from "./backend";
import { processJobs } from "./worker";
import { registerNotificationJobs } from "./notifications";
import { registerSyncJobs } from "./sync";
import { getJobStats, claimNextJob } from "./queue";
import { checkStreamingAlerts } from "./check-streaming-alerts";
import { checkStreamingDepartures } from "./check-streaming-departures";
import { getCurrentTimeInTimezone } from "./time-utils";
import * as registry from "../notifications/registry";
import * as content from "../notifications/content";

let userId: string;
let spies: ReturnType<typeof spyOn>[] = [];
beforeEach(async () => {
  setupTestDb();
  userId = await createUser("recovery", "hash");
});
afterEach(() => {
  spies.forEach((spy) => spy.mockRestore());
  spies = [];
  teardownTestDb();
});

describe("notifier due windows", () => {
  it("does not infer a deferred schedule from before creation or activation", async () => {
    const id = await createNotifier(
      userId,
      "discord",
      "New",
      {},
      "23:03",
      "UTC",
      null,
      null,
      true,
      { quietHoursStart: "23:00", quietHoursEnd: "08:00" },
    );
    const due = () =>
      getDueNotifiers(
        new Map([["UTC", { date: "2026-09-16", time: "09:00", dayOfWeek: 3 }]]),
      );
    await getDb()
      .update(notifiers)
      .set({ createdAt: "2026-09-16 08:00:00" })
      .where(eq(notifiers.id, id));
    expect(await due()).toHaveLength(0);
    await getDb()
      .update(notifiers)
      .set({ createdAt: "2026-09-15 08:00:00" })
      .where(eq(notifiers.id, id));
    expect(await due()).toHaveLength(1);
    await getDb()
      .update(notifiers)
      .set({ scheduleStartedAt: "2026-09-16T08:00:00.000Z" })
      .where(eq(notifiers.id, id));
    expect(await due()).toHaveLength(0);
    await getDb()
      .update(notifiers)
      .set({ scheduleStartedAt: "2026-09-15T22:00:00.000Z" })
      .where(eq(notifiers.id, id));
    expect(await due()).toHaveLength(1);
    await updateNotifier(id, userId, { enabled: true });
    const activated = await getDb()
      .select()
      .from(notifiers)
      .where(eq(notifiers.id, id))
      .get();
    expect(activated?.scheduleStartedAt?.slice(0, 10)).toBe(
      new Date().toISOString().slice(0, 10),
    );
  });
  it(`delivers 09:03 on the first later tick, retries failure, and deduplicates success`, async () => {
    const dispatch = async () => {
      await registerNotificationJobs();
      await enqueueAdhoc("send-notifications");
      await processJobs();
    };
    const id = await createNotifier(
      userId,
      "discord",
      "Morning",
      {},
      "09:03",
      "UTC",
    );
    let now = new Date("2026-09-16T09:00:00Z");
    const clock = await import("./time-utils");
    spies.push(
      spyOn(clock, "getCurrentTimeInTimezone").mockImplementation((tz) =>
        getCurrentTimeInTimezoneOriginal(tz, now),
      ),
    );
    const send = mock(async () => {});
    send.mockRejectedValueOnce(new Error("503"));
    spies.push(
      spyOn(registry, "getProvider").mockReturnValue({
        name: "discord",
        send,
        validateConfig: () => ({ valid: true }),
      }),
    );
    spies.push(
      spyOn(content, "buildNotificationContent").mockResolvedValue({
        episodes: [],
        movies: [
          { title: "Due", releaseYear: 2026, posterUrl: null, offers: [] },
        ],
        date: "2026-09-16",
      }),
    );
    await dispatch();
    expect(send).not.toHaveBeenCalled();
    now = new Date("2026-09-16T09:05:00Z");
    await dispatch();
    expect(
      (await getDb().select().from(notifiers).where(eq(notifiers.id, id)).get())
        ?.lastSentDate,
    ).toBeNull();
    now = new Date("2026-09-16T11:15:00Z");
    await dispatch();
    await dispatch();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("uses local dates, weekly days and quiet hours, including midnight and DST", async () => {
    const id = await createNotifier(
      userId,
      "discord",
      "Local",
      {},
      "09:03",
      "Pacific/Auckland",
    );
    const due = (iso: string) =>
      getDueNotifiers(
        new Map([
          [
            "Pacific/Auckland",
            getCurrentTimeInTimezone("Pacific/Auckland", new Date(iso)),
          ],
        ]),
      );
    expect(await due("2026-09-16T21:05:00Z")).toHaveLength(1); // Sep 17 locally
    await markNotifierSent(id, "2026-09-17");
    expect(await due("2026-09-16T21:30:00Z")).toHaveLength(0);
    expect(await due("2026-09-17T12:05:00Z")).toHaveLength(0); // next day, before time
    await getDb()
      .update(notifiers)
      .set({
        digestMode: "weekly",
        digestDay: 5,
        quietHoursStart: "08:00",
        quietHoursEnd: "10:00",
      })
      .where(eq(notifiers.id, id));
    expect(await due("2026-09-17T21:05:00Z")).toHaveLength(0); // Friday, quiet
    expect(await due("2026-09-17T22:05:00Z")).toHaveLength(1);
    expect(await due("2026-09-18T22:05:00Z")).toHaveLength(0); // Saturday
    await getDb()
      .update(notifiers)
      .set({
        digestMode: "daily",
        quietHoursStart: "23:00",
        quietHoursEnd: "08:00",
        notifyTime: "00:03",
      })
      .where(eq(notifiers.id, id));
    expect(await due("2026-09-27T11:05:00Z")).toHaveLength(0); // NZ DST, midnight quiet
    expect(await due("2026-09-27T19:05:00Z")).toHaveLength(1);
    await getDb()
      .update(notifiers)
      .set({ digestMode: "off" })
      .where(eq(notifiers.id, id));
    expect(await due("2026-09-27T19:05:00Z")).toHaveLength(0);
  });

  it("defers a weekly notification across midnight without losing its scheduled date", async () => {
    // Freeze creation time before the simulated Wednesday window so
    // schedule_started_at is in the past relative to the test's timestamps.
    setSystemTime(new Date("2027-09-14T00:00:00Z"));
    const id = await createNotifier(
      userId,
      "discord",
      "Late digest",
      {},
      "23:03",
      "UTC",
    );
    setSystemTime();
    await getDb()
      .update(notifiers)
      .set({
        digestMode: "weekly",
        digestDay: 3, // Wednesday (Sun=0 … Sat=6)
        quietHoursStart: "23:00",
        quietHoursEnd: "08:00",
        // created_at defaults to now. The overnight deferral guard ignores a
        // schedule that starts after the deferred local date, so pin the start
        // before 2026-09-16 or this fails once the wall clock passes that day.
        scheduleStartedAt: "2026-09-01 00:00:00",
      })
      .where(eq(notifiers.id, id));
    const due = (iso: string) =>
      getDueNotifiers(
        new Map([["UTC", getCurrentTimeInTimezone("UTC", new Date(iso))]]),
      );
    // 2027-09-15 is a Wednesday; quiet hours (23:00–08:00) block until 08:00.
    expect(await due("2027-09-15T23:05:00Z")).toHaveLength(0);
    expect(await due("2027-09-16T07:55:00Z")).toHaveLength(0);
    const resumed = await due("2027-09-16T08:05:00Z");
    expect(resumed).toHaveLength(1);
    expect(resumed[0].todayDate).toBe("2027-09-15");
    await markNotifierSent(id, resumed[0].todayDate);
    expect(await due("2027-09-16T08:10:00Z")).toHaveLength(0);
  });
});
const getCurrentTimeInTimezoneOriginal = getCurrentTimeInTimezone;

describe("release reminders", () => {
  beforeEach(async () => {
    registerSyncJobs();
    for (const name of [
      "migrate-titles",
      "migrate-offers",
      "migrate-backdrops",
      "sync-deep-links",
    ]) {
      claimNextJob(name);
    }
    await upsertTitles([makeParsedTitle({ id: "movie-42" })]);
    await trackTitle("movie-42", userId);
    await setRemindOnRelease("movie-42", userId, true);
    await createNotifier(userId, "discord", "Reminder", {}, "09:00", "UTC");
  });

  it("retries after a complete outage, then stops after recovery", async () => {
    const send = mock(async () => {});
    send.mockRejectedValueOnce(new Error("destination unavailable"));
    spies.push(
      spyOn(registry, "getProvider").mockReturnValue({
        name: "discord",
        send,
        validateConfig: () => ({ valid: true }),
      }),
    );
    await enqueueAdhoc("release-reminder", { userId, titleId: "movie-42" });
    await processJobs();
    await processJobs();
    expect(send).toHaveBeenCalledTimes(1);
    expect(getJobStats()["release-reminder"].pending).toBe(1);
    getRawDb().run(
      "UPDATE jobs SET run_at = datetime('now', '-1 minute') WHERE name = 'release-reminder'",
    );
    await processJobs();
    await processJobs();
    expect(send).toHaveBeenCalledTimes(2);
    expect(getJobStats()["release-reminder"]).toEqual({
      pending: 0,
      running: 0,
      failed: 0,
      completed: 1,
    });
    expect(
      getRawDb()
        .query(
          "SELECT remind_on_release FROM tracked WHERE title_id = 'movie-42'",
        )
        .get(),
    ).toEqual({ remind_on_release: 0 });
  });

  it("honors delay, cancellation and duplicate completion in the local queue", async () => {
    const send = mock(async () => {});
    spies.push(
      spyOn(registry, "getProvider").mockReturnValue({
        name: "discord",
        send,
        validateConfig: () => ({ valid: true }),
      }),
    );
    const data = { userId, titleId: "movie-42" };
    await enqueueAdhoc("release-reminder", data, {
      runAt: new Date(Date.now() + 86_400_000),
    });
    await processJobs();
    expect(getJobStats()["release-reminder"].pending).toBe(1);
    await cancelReleaseReminder(userId, data.titleId);
    expect(getJobStats()["release-reminder"]).toBeUndefined();
    await enqueueAdhoc("release-reminder", data);
    await processJobs();
    expect(getJobStats()["release-reminder"].completed).toBe(1);
    await enqueueAdhoc("release-reminder", data);
    await processJobs();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

for (const kind of ["arrival", "departure"] as const) {
  it(`${kind} retries only failed destinations, preserving the no-notifier policy`, async () => {
    const titleId = "movie-recovery";
    await getDb()
      .insert(providers)
      .values({ id: 8, name: "Netflix" })
      .onConflictDoNothing();
    await upsertTitles([
      makeParsedTitle({
        id: titleId,
        offers:
          kind === "arrival"
            ? [
                makeParsedOffer({
                  titleId,
                  providerId: 8,
                  providerName: "Netflix",
                  monetizationType: "FLATRATE",
                }),
              ]
            : [],
      }),
    ]);
    await trackTitle(titleId, userId);
    await getDb()
      .update(users)
      .set({ streamingDeparturesEnabled: 1 })
      .where(eq(users.id, userId));
    if (kind === "departure")
      await markAlerted(userId, titleId, 8, "Netflix", "arrival");
    await createNotifier(
      userId,
      "discord",
      "Good",
      { destination: "good" },
      "09:00",
      "UTC",
    );
    await createNotifier(
      userId,
      "discord",
      "Retry",
      { destination: "retry" },
      "09:00",
      "UTC",
    );
    let fails = true;
    const sends: string[] = [];
    spies.push(
      spyOn(registry, "getProvider").mockReturnValue({
        name: "discord",
        validateConfig: () => ({ valid: true }),
        send: async (config) => {
          sends.push(config.destination);
          if (fails && config.destination === "retry") throw new Error("503");
        },
      }),
    );
    const check =
      kind === "arrival" ? checkStreamingAlerts : checkStreamingDepartures;
    await check([titleId]);
    expect(await getUnalertedProviders(userId, titleId, [8], kind)).toEqual([
      8,
    ]);
    fails = false;
    await check([titleId]);
    await check([titleId]);
    expect(sends).toEqual(["good", "retry", "retry"]);
    expect(await getUnalertedProviders(userId, titleId, [8], kind)).toEqual([]);
    const noNotifierUser = await createUser("no-destination", "hash");
    await trackTitle(titleId, noNotifierUser);
    await getDb()
      .update(users)
      .set({ streamingDeparturesEnabled: 1 })
      .where(eq(users.id, noNotifierUser));
    if (kind === "departure")
      await markAlerted(noNotifierUser, titleId, 8, "Netflix", "arrival");
    await check([titleId]);
    expect(
      await getUnalertedProviders(noNotifierUser, titleId, [8], kind),
    ).toEqual([]);
  });
}

for (const allFail of [false, true]) {
  it(`preserves observed arrival history for departure after ${allFail ? "all" : "partial"} delivery failure`, async () => {
    const titleId = "movie-observed";
    await getDb()
      .insert(providers)
      .values({ id: 8, name: "Netflix" })
      .onConflictDoNothing();
    await upsertTitles([
      makeParsedTitle({ id: titleId, offers: [makeParsedOffer({ titleId })] }),
    ]);
    await trackTitle(titleId, userId);
    await getDb()
      .update(users)
      .set({ streamingDeparturesEnabled: 1 })
      .where(eq(users.id, userId));
    for (const destination of ["good", "retry"])
      await createNotifier(
        userId,
        "discord",
        destination,
        { destination },
        "09:00",
        "UTC",
      );
    const deliveries: string[] = [];
    spies.push(
      spyOn(registry, "getProvider").mockReturnValue({
        name: "discord",
        validateConfig: () => ({ valid: true }),
        send: async (config, content) => {
          const kind = content.streamingAlerts![0].kind;
          if (kind === "arrival" && (allFail || config.destination === "retry"))
            throw new Error("503");
          deliveries.push(`${kind}:${config.destination}`);
        },
      }),
    );
    await checkStreamingAlerts([titleId]);
    expect(
      await getUnalertedProviders(userId, titleId, [8], "arrival"),
    ).toEqual([8]);
    expect(await getArrivalAlertedProviders(titleId)).toEqual([
      { userId, providerId: 8, providerName: "Netflix" },
    ]);
    await getDb().delete(offers).where(eq(offers.titleId, titleId));
    await checkStreamingDepartures([titleId]);
    await checkStreamingDepartures([titleId]);
    expect(deliveries.filter((item) => item.startsWith("departure:"))).toEqual([
      "departure:good",
      "departure:retry",
    ]);
    expect(
      await getUnalertedProviders(userId, titleId, [8], "departure"),
    ).toEqual([]);
  });
}

it("looks up event destinations through the covering index", () => {
  const plan = getRawDb()
    .query(
      "EXPLAIN QUERY PLAN SELECT notifier_id FROM streaming_alert_deliveries WHERE title_id = ? AND provider_id = ? AND kind = ?",
    )
    .all("movie-index", 8, "arrival") as { detail: string }[];
  expect(
    plan.some((step) =>
      step.detail.includes("COVERING INDEX idx_streaming_deliveries_event"),
    ),
  ).toBe(true);
  expect(plan.some((step) => step.detail.includes("SCAN"))).toBe(false);
});
