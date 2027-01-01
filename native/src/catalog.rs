//! Catalog reads. Resolve the page before joining genres and providers so that
//! one title with several offers still occupies exactly one slot on the page.

mod offers;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, Row, params_from_iter, types::Value as Sql};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    user_id: Option<String>,
    title_id: Option<String>,
    title_ids: Vec<String>,
    start: Option<String>,
    end: Option<String>,
    object_types: Vec<String>,
    languages: Vec<String>,
    genres: Vec<String>,
    provider_ids: Vec<f64>,
    provider_names: Vec<String>,
    owned: bool,
    exclude_tracked: bool,
    year_min: Option<i64>,
    year_max: Option<i64>,
    min_rating: Option<f64>,
    query: Option<String>,
    category: Option<String>,
    limit: Option<i64>,
    offset: i64,
}

pub fn run(db: &Connection, op: &str, input: Value) -> Result<Value> {
    let mut req: Request = serde_json::from_value(input)?;
    // The TMDB batch result may be stored in a shared response cache.
    if op == "catalog.tmdb" {
        req.user_id = None;
    }
    match op {
        "catalog.genres" => strings(
            db,
            "SELECT DISTINCT genre FROM title_genres ORDER BY genre",
            [],
        ),
        "catalog.languages" => strings(
            db,
            "SELECT DISTINCT original_language FROM titles
             WHERE original_language IS NOT NULL ORDER BY original_language",
            [],
        ),
        "catalog.providers" => {
            let mut stmt = db.prepare_cached(
                "SELECT id, name, technical_name, icon_url FROM providers ORDER BY name",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(json!({
                    "id": row.get::<_, i64>(0)?,
                    "name": row.get::<_, String>(1)?,
                    "technical_name": row.get::<_, Option<String>>(2)?,
                    "icon_url": row.get::<_, Option<String>>(3)?,
                }))
            })?;
            Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
        }
        "catalog.labels" => {
            let mut stmt = db.prepare_cached(
                "SELECT id, title, poster_url FROM titles WHERE id IN (SELECT value FROM json_each(?))",
            )?;
            let rows = stmt.query_map([serde_json::to_string(&req.title_ids)?], |row| {
                Ok(json!([row.get::<_, String>(0)?, {
                    "title": row.get::<_, String>(1)?,
                    "poster_url": row.get::<_, Option<String>>(2)?,
                }]))
            })?;
            Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
        }
        "catalog.month" if req.user_id.is_none() => Ok(json!([])),
        _ => read_titles(db, op, req),
    }
}

fn strings(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<Value> {
    let mut stmt = db.prepare_cached(sql)?;
    let rows = stmt.query_map(params, |row| row.get::<_, String>(0).map(Value::String))?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

/// All SQL fragments are fixed; only bound values come from the request.
/// A list gets one parameter regardless of how many filters are selected.
#[derive(Default)]
struct Filters {
    clauses: Vec<&'static str>,
    values: Vec<Sql>,
}

impl Filters {
    fn add(&mut self, clause: &'static str, value: impl Into<Sql>) {
        self.clauses.push(clause);
        self.values.push(value.into());
    }

    fn add_list(&mut self, clause: &'static str, values: &[String]) -> Result<()> {
        match values {
            [] => {}
            [only] => self.add(clause, only.clone()),
            _ => self.add(
                match clause {
                    "t.object_type = ?" => "t.object_type IN (SELECT value FROM json_each(?))",
                    "t.original_language = ?" => {
                        "t.original_language IN (SELECT value FROM json_each(?))"
                    }
                    _ => bail!("unknown catalog filter"),
                },
                serde_json::to_string(values)?,
            ),
        }
        Ok(())
    }

    fn providers(&mut self, req: &Request) -> Result<()> {
        // A provider name, numeric ID or owned copy can all match this filter.
        // Use the provider index once, instead of probing for each title.
        if req.provider_ids.is_empty() && req.provider_names.is_empty() && !req.owned {
            return Ok(());
        }
        self.clauses.push(
            "t.id IN (
                SELECT title_id FROM offers WHERE provider_id IN (
                    SELECT value FROM json_each(?)
                    UNION ALL
                    SELECT id FROM providers WHERE technical_name IN (SELECT value FROM json_each(?))
                )
                UNION ALL
                SELECT title_id FROM owned_media WHERE user_id = ?
            )",
        );
        self.values
            .push(serde_json::to_string(&req.provider_ids)?.into());
        self.values
            .push(serde_json::to_string(&req.provider_names)?.into());
        self.values.push(if req.owned {
            req.user_id.clone().into()
        } else {
            Sql::Null
        });
        Ok(())
    }
}

fn read_titles(db: &Connection, op: &str, req: Request) -> Result<Value> {
    // ParsedTitle (for TMDB-compatible discovery) uses camelCase and nested
    // scores. The older /titles, /calendar and detail APIs use snake_case.
    let parsed = matches!(op, "catalog.tmdb" | "catalog.browse" | "catalog.find");
    let detail = op == "catalog.detail";
    let mut filters = Filters::default();
    let mut order = "ORDER BY t.release_date DESC, t.rowid DESC";
    match op {
        "catalog.detail" => {
            filters.add(
                "t.id = ?",
                req.title_id.clone().context("missing title ID")?,
            );
            order = "";
        }
        "catalog.tmdb" => {
            filters.add(
                "t.id IN (SELECT value FROM json_each(?))",
                serde_json::to_string(&req.title_ids)?,
            );
            order = "";
        }
        "catalog.recent" => {
            if req.object_types.len() > 1 {
                // Preserve the old multi-type query's equal-date ordering so
                // changing hosts does not shift titles between numbered pages.
                order = "ORDER BY t.release_date DESC, t.object_type, t.rowid";
            }
            if req.exclude_tracked && req.user_id.is_some() {
                filters.clauses.push("tr.title_id IS NULL");
            }
        }
        "catalog.month" => {
            filters.clauses.push("tr.title_id IS NOT NULL");
            order = "ORDER BY t.release_date, t.rowid";
        }
        "catalog.search" => {
            let query = req.query.as_deref().context("missing search term")?;
            filters.add("t.title LIKE ?", format!("%{query}%"));
        }
        "catalog.find" => {
            // Public search treats underscores and percent signs literally.
            let query = req.query.as_deref().context("missing search term")?;
            filters.add(
                "(instr(lower(t.title), lower(?)) > 0 OR instr(lower(t.original_title), lower(?)) > 0)",
                query.to_owned(),
            );
            filters.values.push(query.to_owned().into());
        }
        "catalog.browse" => match req.category.as_deref() {
            Some("upcoming") => order = "ORDER BY t.release_date, t.rowid",
            Some("top_rated") => {
                filters.clauses.push("s.tmdb_score IS NOT NULL");
                order = "ORDER BY s.tmdb_score DESC, t.release_date DESC, t.rowid DESC";
            }
            // Popularity isn't stored locally. Use newest releases first.
            Some("popular") => {}
            _ => bail!("unknown browse category"),
        },
        _ => bail!("unknown catalog operation"),
    }
    if let Some(start) = req.start.as_ref() {
        filters.add("t.release_date >= ?", start.clone());
    }
    if let Some(end) = req.end.as_ref() {
        filters.add(
            if op == "catalog.month" {
                "t.release_date < ?"
            } else {
                "t.release_date <= ?"
            },
            end.clone(),
        );
    }
    filters.add_list("t.object_type = ?", &req.object_types)?;
    filters.add_list("t.original_language = ?", &req.languages)?;
    if !req.genres.is_empty() {
        filters.add(
            "EXISTS (SELECT 1 FROM title_genres g WHERE g.title_id = t.id
                     AND g.genre IN (SELECT value FROM json_each(?)))",
            serde_json::to_string(&req.genres)?,
        );
    }
    filters.providers(&req)?;
    if let Some(year) = req.year_min {
        filters.add("t.release_year >= ?", year);
    }
    if let Some(year) = req.year_max {
        filters.add("t.release_year <= ?", year);
    }
    if let Some(rating) = req.min_rating {
        filters.add(
            if parsed {
                "s.tmdb_score >= ?"
            } else {
                "s.imdb_score >= ?"
            },
            rating,
        );
    }
    let conditions = filters.clauses.join(" AND ");
    let by_provider = !req.provider_ids.is_empty() || !req.provider_names.is_empty() || req.owned;
    // Neither a substring match nor a global rating sort can use the release
    // index to skip titles. A sequential scan is much cheaper than reading
    // the whole table in random date order. A set of provider IDs, however,
    // is selective enough for SQLite to pick the index itself.
    let table = if !by_provider
        && (matches!(op, "catalog.search" | "catalog.find")
            || req.category.as_deref() == Some("top_rated"))
    {
        "titles t NOT INDEXED"
    } else if by_provider && op == "catalog.recent" {
        // A release page needs the first N matches, not a full sort of the
        // provider library. Probe the precomputed membership set in date order.
        if req.object_types.len() == 1 {
            "titles t INDEXED BY idx_titles_type_release"
        } else {
            "titles t INDEXED BY idx_titles_release_date"
        }
    } else {
        "titles t"
    };
    let count = if op == "catalog.browse" {
        let join = if req.min_rating.is_some() || req.category.as_deref() == Some("top_rated") {
            "JOIN scores s ON s.title_id = t.id"
        } else {
            ""
        };
        Some(
            db.prepare_cached(&format!(
                "SELECT COUNT(*) FROM {table} {join} WHERE {conditions}"
            ))?
            .query_row(params_from_iter(&filters.values), |row| {
                row.get::<_, i64>(0)
            })?,
        )
    } else {
        None
    };

    let sql = format!(
        "SELECT t.id, t.object_type, t.title, t.original_title, t.release_year, t.release_date,
                t.runtime_minutes, t.short_description, t.imdb_id, t.tmdb_id, t.poster_url,
                t.age_certification, t.original_language, t.tmdb_url, t.updated_at,
                s.imdb_score, s.imdb_votes, s.tmdb_score, t.backdrop_url,
                tr.title_id IS NOT NULL AS is_tracked, tr.public, tr.notes,
                EXISTS(SELECT 1 FROM watched_titles w WHERE w.user_id = ?1 AND w.title_id = t.id)
                    AS is_watched
         FROM {table} LEFT JOIN scores s ON s.title_id = t.id
         LEFT JOIN tracked tr ON tr.title_id = t.id AND tr.user_id = ?1
         WHERE {conditions} {order} LIMIT ? OFFSET ?"
    );
    let mut values = vec![Sql::from(req.user_id.clone())];
    values.extend(filters.values);
    values.push(req.limit.unwrap_or(-1).into());
    values.push(req.offset.into());
    let mut stmt = db.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |row| title(row, op, parsed))?;
    let mut titles: Vec<Value> = rows.collect::<rusqlite::Result<_>>()?;
    if !titles.is_empty() {
        // json_each.key is the title's slot in the requested page. Both queries
        // can attach their rows without rebuilding a map keyed by title ID.
        let ids = serde_json::to_string(&titles.iter().map(|t| &t["id"]).collect::<Vec<_>>())?;
        let mut stmt = db.prepare_cached(
            "SELECT i.key, g.genre FROM json_each(?) i CROSS JOIN title_genres g
             ON g.title_id = i.value ORDER BY i.key, g.genre",
        )?;
        let mut rows = stmt.query([&ids])?;
        while let Some(row) = rows.next()? {
            let index = row.get::<_, u32>(0)? as usize;
            titles[index]["genres"]
                .as_array_mut()
                .unwrap()
                .push(Value::String(row.get(1)?));
        }
        offers::attach(db, &mut titles, &ids, req.user_id.as_deref(), parsed)?;
    }
    if detail {
        let Some(mut item) = titles.pop() else {
            return Ok(Value::Null);
        };
        item["owned_formats"] = strings(
            db,
            "SELECT format FROM owned_media WHERE user_id = ? AND title_id = ? ORDER BY format",
            [req.user_id, req.title_id],
        )?;
        return Ok(item);
    }
    if let Some(total) = count {
        return Ok(json!({ "titles": titles, "totalResults": total }));
    }
    Ok(Value::Array(titles))
}

fn title(row: &Row, op: &str, parsed: bool) -> rusqlite::Result<Value> {
    let mut item = json!({
        "id": row.get::<_, String>("id")?,
        "title": row.get::<_, String>("title")?,
        "genres": [],
        "offers": [],
    });
    for (field, name) in [
        ("object_type", "objectType"),
        ("original_title", "originalTitle"),
        ("release_date", "releaseDate"),
        ("short_description", "shortDescription"),
        ("imdb_id", "imdbId"),
        ("tmdb_id", "tmdbId"),
        ("poster_url", "posterUrl"),
        ("age_certification", "ageCertification"),
        ("original_language", "originalLanguage"),
        ("tmdb_url", "tmdbUrl"),
    ] {
        item[if parsed { name } else { field }] = row.get::<_, Option<String>>(field)?.into();
    }
    for (field, name) in [
        ("release_year", "releaseYear"),
        ("runtime_minutes", "runtimeMinutes"),
    ] {
        // SQLite's INTEGER affinity also accepts fractional metadata from
        // older watchlist imports. Preserve those values in the JSON reply.
        item[if parsed { name } else { field }] = row.get::<_, Option<f64>>(field)?.into();
    }
    let score = row.get::<_, Option<f64>>("imdb_score")?;
    let votes = row.get::<_, Option<f64>>("imdb_votes")?;
    let tmdb = row.get::<_, Option<f64>>("tmdb_score")?;
    if parsed {
        item["backdropUrl"] = row.get::<_, Option<String>>("backdrop_url")?.into();
        item["scores"] = json!({"imdbScore": score, "imdbVotes": votes, "tmdbScore": tmdb});
        if op != "catalog.tmdb" {
            item["isTracked"] = row.get::<_, bool>("is_tracked")?.into();
        }
    } else {
        item["updated_at"] = row.get::<_, Option<String>>("updated_at")?.into();
        item["imdb_score"] = score.into();
        item["imdb_votes"] = votes.into();
        item["tmdb_score"] = tmdb.into();
        item["is_tracked"] = row.get::<_, bool>("is_tracked")?.into();
        item["is_watched"] = row.get::<_, bool>("is_watched")?.into();
        if op == "catalog.detail" {
            item["notes"] = row.get::<_, Option<String>>("notes")?.into();
            if let Some(public) = row.get::<_, Option<bool>>("public")? {
                item["is_public"] = public.into();
            }
        }
    }
    Ok(item)
}
