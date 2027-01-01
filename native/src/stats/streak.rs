use anyhow::Result;
use chrono::{NaiveDate, SecondsFormat, Utc};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

/// Backfill runs on the engine writer. The read and upsert share its
/// immediate transaction, so a newer watch cannot be lost in between.
pub(super) fn recompute(db: &Connection, user: &str) -> Result<Value> {
    let mut statement = db.prepare_cached(
        "SELECT DISTINCT date(watched_at) AS day FROM watch_history
         WHERE user_id = ?1 AND day IS NOT NULL ORDER BY day",
    )?;
    let mut rows = statement.query([user])?;
    let mut last: Option<NaiveDate> = None;
    let mut current = 0;
    let mut longest = 0;
    while let Some(row) = rows.next()? {
        let day = NaiveDate::parse_from_str(row.get_ref(0)?.as_str()?, "%F")?;
        current = if last.and_then(|d| d.succ_opt()) == Some(day) {
            current + 1
        } else {
            1
        };
        longest = longest.max(current);
        last = Some(day);
    }
    let now = Utc::now();
    if last.is_some_and(|d| (now.date_naive() - d).num_days() > 1) {
        current = 0;
    }
    let timestamp = now.to_rfc3339_opts(SecondsFormat::Millis, true);
    let date = last.map(|day| day.to_string());
    db.prepare_cached(
        "INSERT INTO user_streaks(user_id, current_streak, longest_streak, last_watch_date, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id) DO UPDATE SET
           current_streak = excluded.current_streak, longest_streak = excluded.longest_streak,
           last_watch_date = excluded.last_watch_date, updated_at = excluded.updated_at",
    )?.execute(params![user, current, longest, date, timestamp])?;
    Ok(json!({
        "userId": user,
        "currentStreak": current,
        "longestStreak": longest,
        "lastWatchDate": date,
        "updatedAt": timestamp,
    }))
}
