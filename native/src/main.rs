//! Local query engine. Only the server owns the pipes and selects the file.
//! API clients cannot submit SQL, choose a path, or connect to a second port.
mod backup;
mod catalog;
mod csv;
mod stats;
mod sync;

use anyhow::{Result, bail};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::sync::mpsc::{self, SyncSender};
use std::thread;
use std::time::Duration;

#[derive(Deserialize)]
struct Request {
    id: u64,
    op: String,
    #[serde(default)]
    input: Value,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Reply {
    Success { id: u64, result: Value },
    Failure { id: u64, error: String },
}

fn is_write(op: &str) -> bool {
    op.starts_with("sync.") || op == "stats.recomputeStreak"
}

fn open(path: &Path, write: bool) -> Result<Connection> {
    let mode = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    // Bun creates and migrates the database before launching us. Never create
    // an empty file here if an operator moved the database.
    let db = Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.pragma_update(None, "foreign_keys", true)?;
    db.pragma_update(None, "query_only", !write)?;
    if !write {
        // SQLite maps file pages on demand. The OS can share clean pages
        // between the two read connections without two large heap caches.
        db.pragma_update(None, "mmap_size", 256 * 1024 * 1024)?;
    }
    db.set_prepared_statement_cache_capacity(64);
    Ok(db)
}

fn execute(db: &mut Connection, req: Request) -> Result<Value> {
    let op = req.op.as_str();
    if op.starts_with("csv.") {
        return csv::run(op, req.input);
    }
    let behavior = if is_write(op) {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let value = match op.split_once('.').map(|(prefix, _)| prefix) {
        Some("backup") => backup::run(&tx, op, req.input)?,
        Some("catalog") => catalog::run(&tx, op, req.input)?,
        Some("stats") => stats::run(&tx, op, req.input)?,
        Some("sync") => sync::run(&tx, op, req.input)?,
        _ if op == "health" => {
            let _: i32 =
                tx.query_row("SELECT 1 FROM sqlite_schema LIMIT 1", [], |row| row.get(0))?;
            Value::Bool(true)
        }
        _ => bail!("unknown operation"),
    };
    tx.commit()?;
    Ok(value)
}

fn serve(mut db: Connection, jobs: mpsc::Receiver<Request>) -> Result<()> {
    for req in jobs {
        let id = req.id;
        let response = match execute(&mut db, req) {
            Ok(result) => Reply::Success { id, result },
            Err(error) => {
                // SQL parameters and parser errors can contain private data.
                let code = error
                    .downcast_ref::<rusqlite::Error>()
                    .and_then(|e| e.sqlite_error_code())
                    .map(|code| format!("{code:?}"))
                    .unwrap_or_else(|| "InvalidQuery".into());
                Reply::Failure { id, error: code }
            }
        };
        // One lock per full response. Replies may arrive in any order.
        let mut line = serde_json::to_vec(&response)?;
        line.push(b'\n');
        let mut out = io::stdout().lock();
        out.write_all(&line)?;
        out.flush()?;
    }
    Ok(())
}

fn main() -> Result<()> {
    let path = std::env::args_os()
        .nth(1)
        .ok_or_else(|| anyhow::anyhow!("database path required"))?;
    let path = Path::new(&path);
    // Keep write order, allow independent WAL snapshots while a batch commits.
    let mut workers = Vec::new();
    let mut start = |write| -> Result<SyncSender<Request>> {
        let db = open(path, write)?;
        // The parent admits at most 128 requests across all queues. Even if
        // every pending request is a write, a blocked writer cannot stall
        // dispatch of an unrelated read.
        let (send, receive) = mpsc::sync_channel(128);
        workers.push(thread::spawn(move || serve(db, receive)));
        Ok(send)
    };
    let writer = start(true)?;
    let readers = [start(false)?, start(false)?];
    let mut next = 0;
    for line in io::stdin().lock().lines() {
        let req: Request =
            serde_json::from_str(&line?).map_err(|_| anyhow::anyhow!("invalid request frame"))?;
        let target = if is_write(&req.op) {
            &writer
        } else {
            let reader = &readers[next];
            next = (next + 1) % readers.len();
            reader
        };
        target
            .send(req)
            .map_err(|_| anyhow::anyhow!("database worker stopped"))?;
    }
    drop((writer, readers));
    for worker in workers {
        worker
            .join()
            .map_err(|_| anyhow::anyhow!("database worker panicked"))??;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_and_write_boundaries() {
        assert!(is_write("sync.upsert"));
        assert!(is_write("sync.insert"));
        assert!(is_write("stats.recomputeStreak"));
        assert!(!is_write("stats.dashboard"));
        assert!(!is_write("catalog.recent"));
        assert!(!is_write("unknown"));
    }

    #[test]
    fn protocol_denies_arbitrary_queries() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE titles(id TEXT PRIMARY KEY)")
            .unwrap();
        let request = |op: &str| Request {
            id: 1,
            op: op.into(),
            input: Value::Null,
        };
        assert!(execute(&mut db, request("DROP TABLE titles")).is_err());
        assert_eq!(
            execute(&mut db, request("health")).unwrap(),
            Value::Bool(true)
        );
    }
}
