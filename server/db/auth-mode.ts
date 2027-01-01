import type { Database } from "bun:sqlite";

// Earlier installations always allowed local login. A missing marker therefore
// counts as mixed mode, including on the first startup after a restore.
export function applyAuthMode(db: Database, oidcOnly: boolean): boolean {
  const mode = oidcOnly ? "pocketid" : "mixed";
  return db
    .transaction(() => {
      const previous = db
        .query<
          { value: string },
          []
        >("SELECT value FROM settings WHERE key='login_mode'")
        .get();
      if (previous?.value === mode) return false;

      const changed = (previous?.value ?? "mixed") !== mode;
      if (changed) {
        // Discard both active sessions and unfinished login, link and reset
        // flows. Dormant credential and passkey records stay with their owners.
        db.exec(
          "DELETE FROM sessions; DELETE FROM verification; DELETE FROM oidc_states",
        );
      }
      db.query(
        "INSERT INTO settings (key, value) VALUES ('login_mode', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run(mode);
      return changed;
    })
    .immediate();
}
