//! A single-file SQLite snapshot from a reader's consistent WAL view.
//! Only the server supplies the configured directory and retention policy.

use anyhow::{Result, ensure};
use chrono::{NaiveDateTime, Utc};
use rusqlite::{
    Connection, OpenFlags, Transaction,
    backup::{Backup, StepResult},
};
use serde::Deserialize;
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

const FILE_FORMAT: &str = "remindarr-%Y-%m-%dT%H-%M-%S-%3fZ.db";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    directory: PathBuf,
    retain: usize,
}

pub fn run(source: &Transaction<'_>, op: &str, input: Value) -> Result<Value> {
    ensure!(op == "backup.snapshot", "unknown backup operation");
    let Options { directory, retain } = serde_json::from_value(input)?;
    ensure!(
        directory.is_absolute() && retain > 0,
        "invalid backup configuration"
    );
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.recursive(true).create(&directory)?;

    let path = directory.join(Utc::now().format(FILE_FORMAT).to_string());
    publish(source, &path)?;
    // Never prune a previous snapshot before a new one has been verified.
    let active = source.path().map(Path::new);
    let pruned = prune(&directory, &path, active, retain)?;
    Ok(json!({ "path": path, "pruned": pruned }))
}

fn start_copy<'src, 'dst>(
    source: &'src Transaction<'_>,
    dest: &'dst mut Connection,
) -> Result<Backup<'src, 'dst>> {
    // BEGIN DEFERRED alone does not pin a WAL snapshot. Without an explicit
    // read, a concurrent commit can restart every subsequent backup step.
    source.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))?;
    Ok(Backup::new(source, dest)?)
}

fn publish(source: &Transaction<'_>, path: &Path) -> Result<()> {
    let temp = path.with_extension("db.partial");
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let file = options.write(true).create_new(true).open(&temp)?;
    let result = (|| -> Result<()> {
        let mut dest = Connection::open_with_flags(
            &temp,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        {
            let deadline = Instant::now() + Duration::from_secs(45);
            let copy = start_copy(source, &mut dest)?;
            loop {
                ensure!(Instant::now() < deadline, "backup timed out");
                match copy.step(512)? {
                    StepResult::Done => break,
                    StepResult::More => continue,
                    _ => thread::sleep(Duration::from_millis(10)),
                }
            }
        }
        // A portable snapshot must remain readable without WAL sidecars.
        let mode: String = dest.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
        ensure!(mode == "delete", "could not finalize backup journal");
        let check: String = dest.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        ensure!(check == "ok", "backup failed quick_check");
        dest.close().map_err(|(_, e)| e)?;
        file.sync_all()?;
        publish_file(&temp, path)?;
        #[cfg(unix)]
        fs::File::open(path.parent().unwrap())?.sync_all()?;
        Ok(())
    })();
    drop(file);
    let removed = fs::remove_file(temp);
    result?;
    removed?;
    Ok(())
}

// A hard link publishes the verified file atomically without overwriting an
// existing snapshot, including on a timestamp collision.
#[cfg(not(windows))]
fn publish_file(temp: &Path, path: &Path) -> std::io::Result<()> {
    fs::hard_link(temp, path)
}

#[cfg(windows)]
fn publish_file(temp: &Path, path: &Path) -> std::io::Result<()> {
    match fs::hard_link(temp, path) {
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::Unsupported
            ) => {}
        result => return result,
    }
    // Sandboxed Windows volumes may disallow hard links. Use an exclusive
    // destination so this path still cannot replace an existing snapshot.
    let mut source = fs::File::open(temp)?;
    let mut dest = fs::File::create_new(path)?;
    let result = std::io::copy(&mut source, &mut dest).and_then(|_| dest.sync_all());
    if result.is_err() {
        drop(dest);
        let _ = fs::remove_file(path);
    }
    result
}

fn prune(directory: &Path, current: &Path, active: Option<&Path>, retain: usize) -> Result<usize> {
    let mut previous = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() || entry.path() == current {
            continue;
        }
        let name = entry.file_name();
        if active.and_then(Path::file_name) == Some(name.as_os_str()) {
            continue;
        }
        let Some(name) = name.to_str() else { continue };
        // Match only the exact filenames written by this application.
        if NaiveDateTime::parse_from_str(name, FILE_FORMAT)
            .is_ok_and(|date| date.format(FILE_FORMAT).to_string() == name)
        {
            previous.push(entry.path());
        }
    }
    previous.sort_unstable();
    // Keep the new snapshot even if the system clock moved backwards.
    let count = previous.len().saturating_sub(retain - 1);
    for path in previous.iter().take(count) {
        fs::remove_file(path)?;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_unsupported_inputs_before_creating_files() {
        let db = Connection::open_in_memory().unwrap();
        let source = db.unchecked_transaction().unwrap();
        let directory = std::env::temp_dir();
        for input in [
            json!({"directory":directory, "retain":0}),
            json!({"directory":"relative", "retain":1}),
            json!({"directory":directory, "retain":1, "path":"custom.db"}),
        ] {
            assert!(run(&source, "backup.snapshot", input).is_err());
        }
        assert!(run(&source, "backup.unknown", Value::Null).is_err());
    }

    #[test]
    fn publishes_once_and_never_prunes_the_active_database() -> Result<()> {
        let directory = std::env::temp_dir().join(format!(
            "remindarr-backup-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory)?;
        let active = directory.join("remindarr-2024-01-01T04-00-00-000Z.db");
        let saved = directory.join("remindarr-2025-01-01T04-00-00-000Z.db");
        {
            let source = Connection::open(&active)?;
            source
                .execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE test AS SELECT 42 AS x;")?;
            source.pragma_update(None, "query_only", true)?;
            let tx = source.unchecked_transaction()?;
            let mut probe = Connection::open_in_memory()?;
            {
                let copy = start_copy(&tx, &mut probe)?;
                let writer = Connection::open(&active)?;
                writer.execute("UPDATE test SET x = 100", [])?;
                assert!(matches!(copy.step(-1)?, StepResult::Done));
            }
            assert_eq!(
                probe.query_row("SELECT x FROM test", [], |row| row.get::<_, i64>(0))?,
                42
            );
            publish(&tx, &saved)?;
            assert!(publish(&tx, &saved).is_err());
            assert_eq!(prune(&directory, &saved, Some(&active), 1)?, 0);
            assert!(active.exists());
        }
        let saved_db = Connection::open_with_flags(&saved, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        assert_eq!(
            saved_db.query_row("SELECT x FROM test", [], |row| row.get::<_, i64>(0))?,
            42
        );
        drop(saved_db);
        fs::remove_file(saved)?;
        fs::remove_file(active)?;
        fs::remove_dir(directory)?;
        Ok(())
    }
}
