//! Batch-load offers in the same read snapshot as their titles. Plex library
//! rows are scoped to the viewer and precede the title's shared offers.

use anyhow::Result;
use rusqlite::{Connection, Row};
use serde_json::{Value, json};
use std::fmt::Write;

pub(super) fn attach(
    db: &Connection,
    titles: &mut [Value],
    ids: &str,
    user_id: Option<&str>,
    parsed: bool,
) -> Result<()> {
    if let Some(user_id) = user_id {
        let mut stmt = db.prepare_cached(
            "SELECT i.key, p.title_id, p.rating_key, p.plex_slug, p.media_type,
                    CASE WHEN json_valid(a.config) THEN json_extract(a.config, '$.serverId') END
             FROM json_each(?) i CROSS JOIN plex_library_items p ON p.title_id = i.value
             JOIN integrations a ON a.id = p.integration_id AND a.user_id = p.user_id
             WHERE p.user_id = ?",
        )?;
        let mut rows = stmt.query([ids, user_id])?;
        while let Some(row) = rows.next()? {
            // Never send the integration configuration through the IPC channel.
            let Ok(server) = row.get_ref(5)?.as_str() else {
                continue;
            };
            if server.is_empty() {
                continue;
            }
            let url = plex_link(
                server,
                &row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?.as_deref(),
                &row.get::<_, String>(4)?,
            );
            let index = row.get::<_, u32>(0)? as usize;
            let mut offer = json!({
                "id": 0,
                "title_id": row.get::<_, String>(1)?,
                "provider_id": 9999,
                "provider_name": "Plex",
                "provider_technical_name": "plex",
                "provider_icon_url": "/plex-icon.svg",
                "monetization_type": "FLATRATE",
                "presentation_type": null,
                "price_value": null,
                "price_currency": null,
                "url": url,
                "available_to": null
            });
            if parsed {
                offer = as_parsed(offer);
            }
            titles[index]["offers"].as_array_mut().unwrap().push(offer);
        }
    }

    let mut stmt = db.prepare_cached(
        "SELECT i.key, o.id, o.title_id, o.provider_id, o.monetization_type, o.presentation_type,
                o.price_value, o.price_currency, COALESCE(o.deep_link, o.url) AS url,
                o.available_to, p.name, p.technical_name, p.icon_url
         FROM json_each(?) i CROSS JOIN offers o ON o.title_id = i.value
         JOIN providers p ON p.id = o.provider_id ORDER BY i.key, o.id",
    )?;
    let mut rows = stmt.query([ids])?;
    while let Some(row) = rows.next()? {
        let index = row.get::<_, u32>(0)? as usize;
        let mut offer = from_row(row)?;
        if parsed {
            offer = as_parsed(offer);
        }
        titles[index]["offers"].as_array_mut().unwrap().push(offer);
    }
    Ok(())
}

fn from_row(row: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "title_id": row.get::<_, String>("title_id")?,
        "provider_id": row.get::<_, i64>("provider_id")?,
        "monetization_type": row.get::<_, Option<String>>("monetization_type")?,
        "presentation_type": row.get::<_, Option<String>>("presentation_type")?,
        "price_value": row.get::<_, Option<f64>>("price_value")?,
        "price_currency": row.get::<_, Option<String>>("price_currency")?,
        "url": row.get::<_, Option<String>>("url")?,
        "available_to": row.get::<_, Option<String>>("available_to")?,
        "provider_name": row.get::<_, String>("name")?,
        "provider_technical_name": row.get::<_, Option<String>>("technical_name")?,
        "provider_icon_url": row.get::<_, Option<String>>("icon_url")?,
    }))
}

/// The TMDB parser's offer format uses empty strings for missing labels.
fn as_parsed(mut offer: Value) -> Value {
    json!({
        "titleId": offer["title_id"].take(),
        "providerId": offer["provider_id"].take(),
        "providerName": offer["provider_name"].take(),
        "providerTechnicalName": offer["provider_technical_name"].as_str().unwrap_or_default(),
        "providerIconUrl": offer["provider_icon_url"].as_str().unwrap_or_default(),
        "monetizationType": offer["monetization_type"].as_str().unwrap_or_default(),
        "presentationType": offer["presentation_type"].as_str().unwrap_or_default(),
        "priceValue": offer["price_value"].take(),
        "priceCurrency": offer["price_currency"].take(),
        "url": offer["url"].as_str().unwrap_or_default(),
        "availableTo": offer["available_to"].take()
    })
}

// Keep the app.plex.tv URL and its Android hints in sync with buildPlexDeepLink.
fn plex_link(server: &str, key: &str, slug: Option<&str>, media: &str) -> String {
    fn component(out: &mut String, text: &str) {
        for byte in text.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                out.push(byte as char);
            } else {
                write!(out, "%{byte:02X}").unwrap();
            }
        }
    }
    let mut link =
        format!("https://app.plex.tv/#!/server/{server}/details?key=%2Flibrary%2Fmetadata%2F");
    component(&mut link, key);
    if let Some(slug) = slug.filter(|s| !s.is_empty() && !media.is_empty()) {
        link.push_str("&watchSlug=");
        component(&mut link, slug);
        link.push_str("&mediaType=");
        component(&mut link, media);
    }
    link
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plex_encodes_path_and_android_parameters_separately() {
        assert_eq!(
            plex_link("srv", "a/b", Some("Život! (2024) & 100%"), "movie"),
            "https://app.plex.tv/#!/server/srv/details?key=%2Flibrary%2Fmetadata%2Fa%2Fb&watchSlug=%C5%BDivot!%20(2024)%20%26%20100%25&mediaType=movie"
        );
        assert_eq!(
            plex_link("srv", "123", None, "show"),
            "https://app.plex.tv/#!/server/srv/details?key=%2Flibrary%2Fmetadata%2F123"
        );
    }
}
