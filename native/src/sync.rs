//! Catalog writes. The dispatcher holds one immediate transaction per request.
//! Each SQL statement is prepared once per batch, regardless of its size.
use std::collections::{HashMap, HashSet};

use anyhow::{Result, bail};
use rusqlite::{Statement, Transaction, params};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Batch {
    titles: Vec<Title>,
    // Supplied by the parser's provider map so new aliases take effect here too.
    canonical_providers: HashMap<i64, i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Title {
    id: String,
    object_type: String,
    title: String,
    original_title: Option<String>,
    // User-supplied catalog fields are JS numbers. SQLite's INTEGER affinity
    // keeps whole values compact while preserving fractional metadata.
    release_year: Option<f64>,
    release_date: Option<String>,
    runtime_minutes: Option<f64>,
    short_description: Option<String>,
    original_language: Option<String>,
    imdb_id: Option<String>,
    tmdb_id: Option<String>,
    poster_url: Option<String>,
    backdrop_url: Option<String>,
    age_certification: Option<String>,
    tmdb_url: Option<String>,
    #[serde(default)]
    genres: Vec<String>,
    scores: Scores,
    offers: Vec<Offer>,
    #[serde(default)]
    offers_fetched: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scores {
    imdb_score: Option<f64>,
    imdb_votes: Option<f64>,
    tmdb_score: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    provider_id: i64,
    provider_name: String,
    provider_technical_name: String,
    provider_icon_url: String,
    monetization_type: String,
    presentation_type: String,
    price_value: Option<f64>,
    price_currency: Option<String>,
    url: String,
    available_to: Option<String>,
}

/// Imports keep the last copy of each title, in order of first appearance.
/// Syncs instead apply every change in order, including partial offer updates.
fn unique_imports(titles: Vec<Title>) -> Vec<Title> {
    let mut positions = HashMap::with_capacity(titles.len());
    let mut unique = Vec::with_capacity(titles.len());
    for title in titles {
        if let Some(&index) = positions.get(&title.id) {
            unique[index] = title;
        } else {
            positions.insert(title.id.clone(), unique.len());
            unique.push(title);
        }
    }
    unique
}

type DeepLinks = HashMap<(i64, String), String>;

fn load_links(
    select: &mut Statement<'_>,
    id: &str,
    aliases: &HashMap<i64, i64>,
) -> Result<DeepLinks> {
    let mut links = HashMap::new();
    let mut rows = select.query([id])?;
    while let Some(row) = rows.next()? {
        let provider: i64 = row.get(0)?;
        let kind: String = row.get(1)?;
        let link: String = row.get(2)?;
        if let Some(&canonical) = aliases.get(&provider) {
            links.insert((canonical, kind.clone()), link.clone());
        }
        links.insert((provider, kind), link);
    }
    Ok(links)
}

pub fn run(db: &Transaction<'_>, op: &str, input: Value) -> Result<Value> {
    let overwrite = match op {
        "sync.upsert" => true,
        "sync.insert" => false,
        _ => bail!("unknown catalog write operation"),
    };
    let batch: Batch = serde_json::from_value(input)?;
    let titles = if overwrite {
        batch.titles
    } else {
        unique_imports(batch.titles)
    };

    // An insert-only conflict changes zero rows, so none of its child data
    // (including provider metadata) can affect the shared catalog.
    let mut write_title = db.prepare_cached(
        "INSERT INTO titles (
            id, object_type, title, original_title, release_year, release_date,
            runtime_minutes, short_description, original_language, imdb_id, tmdb_id,
            poster_url, backdrop_url, age_certification, tmdb_url, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
            title=excluded.title, original_title=excluded.original_title,
            release_year=excluded.release_year, release_date=excluded.release_date,
            runtime_minutes=excluded.runtime_minutes, short_description=excluded.short_description,
            original_language=excluded.original_language, imdb_id=excluded.imdb_id, tmdb_id=excluded.tmdb_id,
            poster_url=excluded.poster_url, backdrop_url=excluded.backdrop_url,
            age_certification=excluded.age_certification, tmdb_url=excluded.tmdb_url,
            updated_at=excluded.updated_at
         WHERE ?",
    )?;
    let mut write_provider = db.prepare_cached(
        "INSERT INTO providers (id, name, technical_name, icon_url) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            name=excluded.name, technical_name=excluded.technical_name, icon_url=excluded.icon_url
         WHERE ?",
    )?;
    let mut write_scores = db.prepare_cached(
        "INSERT INTO scores (title_id, imdb_score, imdb_votes, tmdb_score) VALUES (?, ?, ?, ?)
         ON CONFLICT(title_id) DO UPDATE SET
            imdb_score=excluded.imdb_score, imdb_votes=excluded.imdb_votes, tmdb_score=excluded.tmdb_score",
    )?;
    let mut clear_genres = db.prepare_cached("DELETE FROM title_genres WHERE title_id=?")?;
    let mut add_genre = db.prepare_cached(
        "INSERT INTO title_genres (title_id, genre) VALUES (?, ?) ON CONFLICT DO NOTHING",
    )?;
    let mut select_links = db.prepare_cached(
        "SELECT provider_id, monetization_type, deep_link FROM offers
         WHERE title_id=? AND deep_link <> '' AND provider_id IS NOT NULL
            AND monetization_type IS NOT NULL ORDER BY id",
    )?;
    let mut clear_offers = db.prepare_cached("DELETE FROM offers WHERE title_id=?")?;
    let mut add_offer = db.prepare_cached(
        "INSERT INTO offers (
            title_id, provider_id, monetization_type, presentation_type, price_value,
            price_currency, url, deep_link, available_to
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )?;

    let mut count = 0usize;
    let mut seen_providers = HashSet::new();
    for title in titles {
        let changed = write_title.execute(params![
            title.id,
            title.object_type,
            title.title,
            title.original_title,
            title.release_year,
            title.release_date,
            title.runtime_minutes,
            title.short_description,
            title.original_language,
            title.imdb_id,
            title.tmdb_id,
            title.poster_url,
            title.backdrop_url,
            title.age_certification,
            title.tmdb_url,
            overwrite,
        ])?;
        if changed == 0 {
            continue;
        }
        count += 1;
        write_scores.execute(params![
            title.id,
            title.scores.imdb_score,
            title.scores.imdb_votes,
            title.scores.tmdb_score,
        ])?;
        if overwrite {
            clear_genres.execute([&title.id])?;
        }
        for genre in title.genres {
            add_genre.execute(params![title.id, genre])?;
        }

        // A missing provider response must leave availability intact. A
        // successful response with no offers explicitly clears it.
        if title.offers.is_empty() && !title.offers_fetched {
            continue;
        }
        let links = if overwrite && !title.offers.is_empty() {
            load_links(&mut select_links, &title.id, &batch.canonical_providers)?
        } else {
            HashMap::new()
        };
        if overwrite {
            clear_offers.execute([&title.id])?;
        }
        for offer in title.offers {
            if seen_providers.insert(offer.provider_id) {
                write_provider.execute(params![
                    offer.provider_id,
                    offer.provider_name,
                    offer.provider_technical_name,
                    offer.provider_icon_url,
                    overwrite,
                ])?;
            }
            let key = (offer.provider_id, offer.monetization_type);
            add_offer.execute(params![
                title.id,
                key.0,
                key.1,
                offer.presentation_type,
                offer.price_value,
                offer.price_currency,
                offer.url,
                links.get(&key),
                offer.available_to,
            ])?;
        }
    }
    Ok(Value::from(count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn duplicate_imports_use_last_metadata_at_first_position() {
        let batch: Batch = serde_json::from_value(json!({
            "canonicalProviders": { "1899": 384 },
            "titles": [
                {"id":"a", "objectType":"MOVIE", "title":"old", "offers":[], "scores":{}},
                {"id":"b", "objectType":"SHOW", "title":"show", "offers":[], "scores":{}},
                {"id":"a", "objectType":"MOVIE", "title":"new", "offers":[], "scores":{}}
            ]
        }))
        .unwrap();
        let rows = unique_imports(batch.titles);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].title, "new");
        assert_eq!(rows[1].title, "show");
        assert_eq!(batch.canonical_providers.get(&1899), Some(&384));
    }

    #[test]
    fn provider_aliases_keep_links_separate_by_offer_type() -> Result<()> {
        let db = rusqlite::Connection::open_in_memory()?;
        let mut query = db.prepare(
            "SELECT 119, 'RENT', ?1 UNION ALL SELECT 119, 'BUY', 'app://buy'
             UNION ALL SELECT 9, 'RENT', 'app://new'",
        )?;
        let links = load_links(&mut query, "app://rent", &HashMap::from([(119, 9)]))?;
        assert_eq!(links[&(119, "RENT".into())], "app://rent");
        assert_eq!(links[&(9, "RENT".into())], "app://new");
        assert_eq!(links[&(9, "BUY".into())], "app://buy");
        assert!(!links.contains_key(&(9, "FREE".into())));
        Ok(())
    }
}
