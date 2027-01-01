use super::{Dimension, EPISODE_MINUTES, breakdown};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
struct Show {
    count: i64,
    // Julian day in UTC. A malformed legacy timestamp still counts as a play
    // but cannot be adjacent to a valid day.
    days: BTreeMap<Option<i64>, i64>,
}

impl Show {
    fn binge(&self) -> (i64, i64) {
        let mut previous = None;
        let mut best = (0, 0);
        let mut run = (0, 0);
        for (&day, &episodes) in &self.days {
            run = if previous.zip(day).is_some_and(|(a, b)| b == a + 1) {
                (run.0 + 1, run.1 + episodes)
            } else {
                (1, episodes)
            };
            previous = day;
            best = best.max(run);
        }
        best
    }
}

fn title(db: &Connection, id: &str) -> Result<Value> {
    Ok(db
        .prepare_cached("SELECT title, poster_url FROM titles WHERE id = ?1")?
        .query_row([id], |r| {
            Ok(json!({
                "title_id": id,
                "title": r.get::<_, String>(0)?,
                "poster_url": r.get::<_, Option<String>>(1)?,
            }))
        })?)
}

fn edge(db: &Connection, watch: Option<(String, String)>) -> Result<Value> {
    let Some((id, at)) = watch else {
        return Ok(Value::Null);
    };
    let mut item = title(db, &id)?;
    item["watched_at"] = json!(at);
    Ok(item)
}

pub(super) fn compute(db: &Connection, user: &str, year: i32) -> Result<Value> {
    ensure!((1970..=2100).contains(&year), "invalid review year");
    let start = format!("{year}-01-01");
    let end = format!("{}-01-01", year + 1);
    let period = Some((start.as_str(), end.as_str()));
    let mut movies = 0_i64;
    let mut episodes = 0_i64;
    let mut minutes = 0.0;
    let mut unknown = 0_i64;
    let mut shows = BTreeMap::<String, Show>::new();
    let mut first: Option<(String, String)> = None;
    let mut last: Option<(String, String)> = None;

    // Read each event once. Only the winning titles need names and posters.
    // Watched title rows also contribute to the first/last watch when the
    // type is SHOW, but only MOVIE rows count towards movie totals.
    let mut statement = db.prepare_cached(&format!(
        "SELECT wt.title_id, wt.watched_at, ti.runtime_minutes,
                ti.object_type = 'MOVIE', 0, NULL
         FROM watched_titles wt JOIN titles ti ON ti.id = wt.title_id
         WHERE wt.user_id = ?1 AND wt.watched_at >= ?2 AND wt.watched_at < ?3
         UNION ALL
         SELECT e.title_id, we.watched_at, {EPISODE_MINUTES},
                0, 1, CAST(julianday(date(we.watched_at)) AS INTEGER)
         FROM watched_episodes we
         JOIN episodes e ON e.id = we.episode_id JOIN titles ti ON ti.id = e.title_id
         WHERE we.user_id = ?1 AND we.watched_at >= ?2 AND we.watched_at < ?3"
    ))?;
    let mut rows = statement.query(params![user, start, end])?;
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str()?;
        let at = row.get_ref(1)?.as_str()?;
        let runtime = row.get::<_, Option<f64>>(2)?;
        if row.get::<_, bool>(3)? {
            movies += 1;
            minutes += runtime.unwrap_or(0.0);
        } else if row.get::<_, bool>(4)? {
            episodes += 1;
            minutes += runtime.unwrap_or(0.0);
            unknown += i64::from(runtime.is_none());
            let show = shows.entry(id.to_owned()).or_default();
            show.count += 1;
            *show.days.entry(row.get(5)?).or_default() += 1;
        }
        if first.as_ref().is_none_or(|(_, date)| at < date.as_str()) {
            first = Some((id.to_owned(), at.to_owned()));
        }
        if last.as_ref().is_none_or(|(_, date)| at >= date.as_str()) {
            last = Some((id.to_owned(), at.to_owned()));
        }
    }

    let mut best = (0, 0);
    let mut best_id = None;
    let mut ranking = Vec::new();
    for (id, show) in shows {
        let run = show.binge();
        if run > best {
            best = run;
            best_id = Some(id.clone());
        }
        ranking.push((show.count, id));
    }
    let mut binge = Value::Null;
    if let Some(id) = best_id {
        binge = title(db, &id)?;
        binge["days"] = json!(best.0);
        binge["episodes"] = json!(best.1);
    }
    ranking.sort_unstable_by(|a, b| b.cmp(a));
    let mut top_shows = Vec::new();
    for (count, id) in ranking.into_iter().take(5) {
        let mut show = title(db, &id)?;
        show["count"] = json!(count);
        top_shows.push(show);
    }
    Ok(json!({
        "year": year,
        "movies_watched": movies,
        "episodes_watched": episodes,
        "watch_time_minutes": minutes,
        "watch_time_unknown_episodes": unknown,
        "top_genres": breakdown(db, user, Dimension::Genre, 5, period)?,
        "top_providers": breakdown(db, user, Dimension::Provider, 5, period)?,
        "top_shows": top_shows,
        "longest_binge": binge,
        "most_rewatched": most_rewatched(db, user, &start, &end)?,
        "first_watch": edge(db, first)?,
        "last_watch": edge(db, last)?,
        "years": years(db, user)?,
    }))
}

fn most_rewatched(db: &Connection, user: &str, start: &str, end: &str) -> Result<Value> {
    // Group by exact episode (NULL for a movie). Subtract one play only
    // when the first play was this year. This also handles timestamp ties
    // without searching all earlier plays once for every history row.
    let result: Option<(String, i64)> = db
        .prepare_cached(
            "WITH plays AS (
                SELECT title_id, sum(watched_at >= ?2) - (min(watched_at) >= ?2) AS replays
                FROM watch_history
                WHERE user_id = ?1 AND watched_at < ?3
                GROUP BY title_id, episode_id
             )
             SELECT title_id, sum(replays) AS n FROM plays
             GROUP BY title_id HAVING n > 0 ORDER BY n DESC, title_id ASC LIMIT 1",
        )?
        .query_row(params![user, start, end], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((id, count)) = result else {
        return Ok(Value::Null);
    };
    let mut item = title(db, &id)?;
    item["rewatches"] = json!(count);
    Ok(item)
}

fn years(db: &Connection, user: &str) -> Result<Vec<i32>> {
    let mut statement = db.prepare_cached(
        "SELECT CAST(year AS INTEGER) FROM (
            SELECT strftime('%Y', watched_at) AS year FROM watched_titles WHERE user_id = ?1
            UNION
            SELECT strftime('%Y', watched_at) FROM watched_episodes WHERE user_id = ?1
            UNION
            SELECT strftime('%Y', watched_at) FROM watch_history WHERE user_id = ?1
         ) WHERE year IS NOT NULL ORDER BY year DESC",
    )?;
    Ok(statement
        .query_map([user], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binge_prioritizes_consecutive_days_then_number_of_episodes() {
        let show = Show {
            count: 15,
            days: [
                (None, 6),
                (Some(1), 2),
                (Some(2), 2),
                (Some(4), 1),
                (Some(5), 4),
            ]
            .into_iter()
            .collect(),
        };
        assert_eq!(show.binge(), (2, 5));
    }

    #[test]
    fn rewatches_are_scoped_by_viewer_episode_and_year() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE titles(id TEXT PRIMARY KEY, title TEXT, poster_url TEXT);
             CREATE TABLE watch_history(user_id TEXT, title_id TEXT, episode_id INTEGER, watched_at TEXT);
             INSERT INTO titles VALUES ('m', 'Movie', NULL), ('s', 'Show', NULL);
             INSERT INTO watch_history VALUES
                ('other','s',1,'2024-01-01'),
                ('viewer','s',1,'2025-01-01'),
                ('viewer','s',2,'2025-01-01'),
                ('viewer','s',2,'2026-01-01'),
                ('viewer','m',NULL,'2024-12-31'),
                ('viewer','m',NULL,'2025-01-01'),
                ('viewer','m',NULL,'2025-01-01');",
        )?;
        let first = most_rewatched(&db, "viewer", "2025-01-01", "2026-01-01")?;
        assert_eq!(first["title_id"], "m");
        assert_eq!(first["rewatches"], 2);
        let next = most_rewatched(&db, "viewer", "2026-01-01", "2027-01-01")?;
        assert_eq!(next["title_id"], "s");
        assert_eq!(next["rewatches"], 1);
        assert!(most_rewatched(&db, "other", "2025-01-01", "2026-01-01")?.is_null());
        Ok(())
    }
}
