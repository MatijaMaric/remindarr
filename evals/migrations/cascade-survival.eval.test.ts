import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { migrateDatabase } from "../../server/db/bun-db";
import { createPreviousDatabase } from "../../server/test-utils/previous-schema";

// Dropping a parent table can silently delete all its dependents even if a
// migration recreates it. A foreign_key_check alone cannot detect those losses.
test("accounts, catalog, personal data and delivery history survive every upgrade", () => {
  using db = new Database(":memory:");
  createPreviousDatabase(db);
  db.exec(`
    INSERT INTO users (id, username, role) VALUES ('u', 'alice', 'admin');
    INSERT INTO account (id, user_id, account_id, provider_id, password)
      VALUES ('a', 'u', 'u', 'credential', 'synthetic');
    INSERT INTO sessions (id, user_id, token, expires_at) VALUES ('s','u','test','2035-01-01');
    INSERT INTO passkey (id, user_id, credential_id, public_key, counter) VALUES ('p','u','key','public',7);
    INSERT INTO titles (id, object_type, title, original_title, tmdb_id, backdrop_url, sa_fetched_at, offers_checked)
      VALUES ('movie-1','MOVIE','Movie','Original','1','backdrop','2027-01-01',1);
    INSERT INTO providers (id,name) VALUES (9,'Video');
    INSERT INTO offers (title_id,provider_id,monetization_type,deep_link) VALUES ('movie-1',9,'FLATRATE','app://one');
    INSERT INTO user_subscribed_providers (user_id,provider_id) VALUES ('u',9);
    INSERT INTO title_genres (title_id,genre) VALUES ('movie-1','Drama');
    INSERT INTO tracked (user_id,title_id,notes,remind_on_release) VALUES ('u','movie-1','Keep',1);
    INSERT INTO watched_titles (user_id,title_id) VALUES ('u','movie-1');
    INSERT INTO watch_history (id,user_id,title_id) VALUES ('history','u','movie-1');
    INSERT INTO owned_media (user_id,title_id,format) VALUES ('u','movie-1','dvd');
    INSERT INTO notifiers (id,user_id,provider,name,config) VALUES ('n','u','discord','Digest','{}');
    INSERT INTO streaming_alerts (id,user_id,title_id,provider_id,provider_name)
      VALUES ('arrived','u','movie-1',9,'Video');
    INSERT INTO streaming_alert_deliveries (notifier_id,title_id,provider_id,kind)
      VALUES ('n','movie-1',9,'arrival');
    INSERT INTO titles (id,object_type,title) VALUES ('tv-2','SHOW','Show');
    INSERT INTO episodes (id,title_id,season_number,episode_number) VALUES (3,'tv-2',1,1);
    INSERT INTO watched_episodes (episode_id,user_id) VALUES (3,'u');
    INSERT INTO episode_comments (id,user_id,title_id,season_number,episode_number,body)
      VALUES ('comment','u','tv-2',1,1,'Review');
    INSERT INTO episode_comment_reactions (comment_id,user_id,emoji) VALUES ('comment','u','like');
  `);

  const tables = [
    "account",
    "sessions",
    "passkey",
    "providers",
    "offers",
    "user_subscribed_providers",
    "title_genres",
    "tracked",
    "watched_titles",
    "watch_history",
    "owned_media",
    "notifiers",
    "streaming_alerts",
    "streaming_alert_deliveries",
    "episodes",
    "watched_episodes",
    "episode_comments",
    "episode_comment_reactions",
  ];
  const rows = () =>
    Object.fromEntries(
      tables.map((table) => [table, db.query(`SELECT * FROM ${table}`).all()]),
    );
  const before = rows();
  migrateDatabase(db);
  migrateDatabase(db);

  expect(rows()).toEqual(before);
  expect(db.query("SELECT id, username, role FROM users").get()).toEqual({
    id: "u",
    username: "alice",
    role: "admin",
  });
  expect(
    db
      .query(
        "SELECT id, title, original_title, backdrop_url, sa_fetched_at FROM titles ORDER BY id",
      )
      .values(),
  ).toEqual([
    ["movie-1", "Movie", "Original", "backdrop", "2027-01-01"],
    ["tv-2", "Show", null, null, null],
  ]);
  expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.query("PRAGMA integrity_check").get()).toEqual({
    integrity_check: "ok",
  });
});
