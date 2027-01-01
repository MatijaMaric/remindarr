//! All of a page's statistics are read inside one engine transaction. In
//! particular, a watch cannot land between the overview and its breakdowns.
mod review;
mod streak;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

// Keep in sync with episode-runtime.ts, including zero/negative durations.
const EPISODE_MINUTES: &str = "CASE WHEN e.runtime_minutes > 0 THEN e.runtime_minutes
          WHEN ti.runtime_minutes > 0 THEN ti.runtime_minutes END";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    user_id: String,
    year: Option<i32>,
    limit: Option<i64>,
    // The host chooses month labels in its local timezone. SQLite still
    // assigns watch events to UTC months as it does for calendar years.
    #[serde(default)]
    months: Vec<String>,
}

pub fn run(db: &Connection, op: &str, input: Value) -> Result<Value> {
    let request: Request = serde_json::from_value(input)?;
    let user = request.user_id.as_str();
    let limit = request.limit.unwrap_or(10);
    match op {
        "stats.dashboard" | "stats.profile" => {
            let mut page = json!({
                "overview": overview(db, user)?,
                "genres": breakdown(db, user, Dimension::Genre, limit, None)?,
                "monthly": monthly(db, user, request.months)?,
            });
            if op == "stats.dashboard" {
                let (shows, remaining) = watchlist(db, user)?;
                page["languages"] = breakdown(db, user, Dimension::Language, limit, None)?;
                page["shows_by_status"] = serde_json::to_value(shows)?;
                page["remainingMinutes"] = json!(remaining);
                page["minutesPerDay"] = json!(pace(db, user)?);
            }
            Ok(page)
        }
        "stats.overview" => overview(db, user),
        "stats.genres" => breakdown(db, user, Dimension::Genre, limit, None),
        "stats.languages" => breakdown(db, user, Dimension::Language, limit, None),
        "stats.monthly" => monthly(db, user, request.months),
        "stats.shows" => Ok(serde_json::to_value(watchlist(db, user)?.0)?),
        "stats.pace" => Ok(json!({ "minutesPerDay": pace(db, user)? })),
        "stats.remaining" => Ok(json!(watchlist(db, user)?.1)),
        "stats.year" => review::compute(db, user, request.year.context("missing review year")?),
        "stats.recomputeStreak" => streak::recompute(db, user),
        _ => bail!("unknown statistics operation"),
    }
}

fn overview(db: &Connection, user: &str) -> Result<Value> {
    let (tracked_movies, tracked_shows): (i64, i64) = db
        .prepare_cached(
            "SELECT count(*) FILTER (WHERE ti.object_type = 'MOVIE'),
                    count(*) FILTER (WHERE ti.object_type = 'SHOW')
             FROM tracked t JOIN titles ti ON ti.id = t.title_id
             WHERE t.user_id = ?1",
        )?
        .query_row([user], |r| Ok((r.get(0)?, r.get(1)?)))?;
    // Older user-supplied imports may have fractional durations despite
    // SQLite's INTEGER affinity. Read both integer and real storage classes.
    let (movies, movie_minutes): (i64, f64) = db
        .prepare_cached(
            "SELECT count(*), coalesce(sum(ti.runtime_minutes), 0)
             FROM watched_titles wt JOIN titles ti ON ti.id = wt.title_id
             WHERE wt.user_id = ?1",
        )?
        .query_row([user], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let (episodes, show_minutes, unknown): (i64, f64, i64) = db
        .prepare_cached(&format!(
            "SELECT count(*), coalesce(sum({EPISODE_MINUTES}), 0), count(*) - count({EPISODE_MINUTES})
             FROM watched_episodes we
             JOIN episodes e ON e.id = we.episode_id
             JOIN titles ti ON ti.id = e.title_id
             WHERE we.user_id = ?1"
        ))?
        .query_row([user], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    Ok(json!({
        "tracked_movies": tracked_movies,
        "tracked_shows": tracked_shows,
        "watched_movies": movies,
        "watched_episodes": episodes,
        "watch_time_minutes": movie_minutes + show_minutes,
        "watch_time_minutes_movies": movie_minutes,
        "watch_time_minutes_shows": show_minutes,
        "watch_time_unknown_episodes": unknown,
    }))
}

enum Dimension {
    Genre,
    Language,
    Provider,
}

/// One vote per title, even when multiple episodes were watched or more
/// than one presentation of the title is on offer from a single service.
fn breakdown(
    db: &Connection,
    user: &str,
    dimension: Dimension,
    limit: i64,
    period: Option<(&str, &str)>,
) -> Result<Value> {
    let (key, sql) = match dimension {
        Dimension::Genre => (
            "genre",
            "SELECT tg.genre, count(*) AS n FROM watched w
             JOIN title_genres tg ON tg.title_id = w.title_id GROUP BY tg.genre",
        ),
        Dimension::Language => (
            "language",
            "SELECT ti.original_language, count(*) AS n FROM watched w
             JOIN titles ti ON ti.id = w.title_id
             WHERE ti.original_language IS NOT NULL GROUP BY ti.original_language",
        ),
        Dimension::Provider => (
            "name",
            "SELECT p.name, count(DISTINCT w.title_id) AS n, p.id
             FROM watched w
             JOIN offers o ON o.title_id = w.title_id AND o.monetization_type = 'FLATRATE'
             JOIN providers p ON p.id = o.provider_id GROUP BY p.id",
        ),
    };
    let mut statement = db.prepare_cached(&format!(
        "WITH watched(title_id) AS (
            SELECT wt.title_id FROM watched_titles wt
            WHERE wt.user_id = ?1 AND (?2 IS NULL OR (
                wt.watched_at >= ?2 AND wt.watched_at < ?3
                AND EXISTS (SELECT 1 FROM titles WHERE id = wt.title_id AND object_type = 'MOVIE')
            ))
            UNION
            SELECT e.title_id FROM watched_episodes we JOIN episodes e ON e.id = we.episode_id
            WHERE we.user_id = ?1 AND (?2 IS NULL OR (we.watched_at >= ?2 AND we.watched_at < ?3))
        )
        {sql} ORDER BY n DESC LIMIT ?4"
    ))?;
    let (start, end) = period.unzip();
    let mut rows = statement.query(params![user, start, end, limit])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item = json!({ (key): row.get::<_, String>(0)?, "count": row.get::<_, i64>(1)? });
        if matches!(dimension, Dimension::Provider) {
            item["provider_id"] = json!(row.get::<_, i64>(2)?);
        }
        result.push(item);
    }
    Ok(Value::Array(result))
}

fn monthly(db: &Connection, user: &str, months: Vec<String>) -> Result<Value> {
    let mut statement = db.prepare_cached(
        "SELECT strftime('%Y-%m', watched_at) AS month, count(*), 0
         FROM watched_titles WHERE user_id = ?1 AND watched_at >= date('now', ?2)
         GROUP BY month
         UNION ALL
         SELECT strftime('%Y-%m', watched_at) AS month, 0, count(*)
         FROM watched_episodes WHERE user_id = ?1 AND watched_at >= date('now', ?2)
         GROUP BY month",
    )?;
    let mut rows = statement.query(params![user, format!("-{} months", months.len())])?;
    let mut counts = HashMap::<String, (i64, i64)>::new();
    while let Some(row) = rows.next()? {
        if let Some(month) = row.get::<_, Option<String>>(0)? {
            let entry = counts.entry(month).or_default();
            entry.0 += row.get::<_, i64>(1)?;
            entry.1 += row.get::<_, i64>(2)?;
        }
    }
    Ok(Value::Array(
        months
            .into_iter()
            .map(|month| {
                let (movies, episodes) = counts.get(&month).copied().unwrap_or_default();
                json!({ "month": month, "movies_watched": movies, "episodes_watched": episodes })
            })
            .collect(),
    ))
}

#[derive(Default, Serialize)]
struct Shows {
    watching: i64,
    caught_up: i64,
    completed: i64,
    not_started: i64,
    unreleased: i64,
    on_hold: i64,
    dropped: i64,
    plan_to_watch: i64,
}

impl Shows {
    fn add(&mut self, status: Option<&str>, total: i64, watched: i64, released: i64) {
        match status {
            Some("on_hold") => self.on_hold += 1,
            Some("dropped") => self.dropped += 1,
            Some("plan_to_watch") => self.plan_to_watch += 1,
            Some("watching") => self.watching += 1,
            Some("caught_up") => self.caught_up += 1,
            Some("completed") => self.completed += 1,
            Some("not_started") => self.not_started += 1,
            Some("unreleased") => self.unreleased += 1,
            _ if released == 0 => self.unreleased += 1,
            _ if watched == 0 => self.not_started += 1,
            _ if total == watched && total == released => self.completed += 1,
            _ if watched == released && total > released => self.caught_up += 1,
            _ if released > watched => self.watching += 1,
            _ => {}
        }
    }
}

/// Count show statuses and sum unwatched runtime in the same scan. Missing
/// episode and show runtimes make the ETA unknown, never artificially short.
fn watchlist(db: &Connection, user: &str) -> Result<(Shows, Option<f64>)> {
    let mut statement = db.prepare_cached(&format!(
        "SELECT ti.object_type, t.user_status, count(e.id), count(we.episode_id),
                count(*) FILTER (WHERE e.air_date <= date('now')),
                coalesce(sum({EPISODE_MINUTES}) FILTER (
                    WHERE we.episode_id IS NULL AND e.air_date <= date('now')), 0),
                count(*) FILTER (WHERE we.episode_id IS NULL AND e.air_date <= date('now')
                                 AND ({EPISODE_MINUTES}) IS NULL)
         FROM tracked t
         JOIN titles ti ON ti.id = t.title_id
         LEFT JOIN episodes e ON e.title_id = t.title_id
         LEFT JOIN watched_episodes we ON we.episode_id = e.id AND we.user_id = ?1
         WHERE t.user_id = ?1 GROUP BY t.title_id"
    ))?;
    let mut rows = statement.query([user])?;
    let mut shows = Shows::default();
    let mut remaining = Some(0.0);
    while let Some(row) = rows.next()? {
        if row.get_ref(0)?.as_str()? == "SHOW" {
            let status = row.get::<_, Option<String>>(1)?;
            shows.add(status.as_deref(), row.get(2)?, row.get(3)?, row.get(4)?);
        }
        if row.get::<_, i64>(6)? > 0 {
            remaining = None;
        } else if let Some(total) = &mut remaining {
            *total += row.get::<_, f64>(5)?;
        }
    }
    Ok((shows, remaining))
}

fn pace(db: &Connection, user: &str) -> Result<Option<f64>> {
    // UNION collapses the same watched episode recorded in both sources.
    let total: Option<f64> = db
        .prepare_cached(&format!(
            "SELECT CASE WHEN count(*) = count({EPISODE_MINUTES}) THEN sum({EPISODE_MINUTES}) END
             FROM (
                SELECT episode_id FROM watch_history
                WHERE user_id = ?1 AND watched_at >= datetime('now', '-30 days')
                UNION
                SELECT episode_id FROM watched_episodes
                WHERE user_id = ?1 AND watched_at >= datetime('now', '-30 days')
             ) watched
             JOIN episodes e ON e.id = watched.episode_id
             JOIN titles ti ON ti.id = e.title_id"
        ))?
        .query_row([user], |row| row.get(0))?;
    Ok(total.filter(|&n| n != 0.0).map(|minutes| minutes / 30.0))
}
