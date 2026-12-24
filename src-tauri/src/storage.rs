// Keep the portable backup format independent of the on-disk database.
// Each entity occupies a row. Generated columns expose indexed fields while the
// JSON document keeps optional fields and original types intact on round-trip.
use super::*;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
const SCHEMA: &str = r#"
PRAGMA user_version=1;
CREATE TABLE workspace (singleton INTEGER PRIMARY KEY CHECK(singleton=1),root TEXT NOT NULL,rev INTEGER NOT NULL,version INTEGER NOT NULL);
CREATE TABLE groups (pos INTEGER PRIMARY KEY, data TEXT NOT NULL,
 id TEXT GENERATED ALWAYS AS (data->>'id') STORED UNIQUE NOT NULL,
 name TEXT GENERATED ALWAYS AS (data->>'name') STORED NOT NULL);
CREATE TABLE members (pos INTEGER PRIMARY KEY,data TEXT NOT NULL,
 id TEXT GENERATED ALWAYS AS (data->>'id') STORED UNIQUE NOT NULL,
 group_id TEXT GENERATED ALWAYS AS (data->>'group') STORED NOT NULL REFERENCES groups(id),
 name TEXT GENERATED ALWAYS AS (data->>'name') STORED NOT NULL,
 UNIQUE(group_id,name),UNIQUE(id,group_id));
CREATE TABLE projects (pos INTEGER PRIMARY KEY, data TEXT NOT NULL,
 id TEXT GENERATED ALWAYS AS (data->>'id') STORED UNIQUE NOT NULL,
 title TEXT GENERATED ALWAYS AS (data->>'title') STORED NOT NULL,
 code TEXT GENERATED ALWAYS AS (data->>'code') STORED,
 stage TEXT GENERATED ALWAYS AS (data->>'stage') STORED NOT NULL,
 director_id TEXT GENERATED ALWAYS AS (NULLIF(data->>'dir','')) STORED REFERENCES groups(id));
CREATE TABLE tasks (pos INTEGER PRIMARY KEY,data TEXT NOT NULL,
 id TEXT GENERATED ALWAYS AS (data->>'id') STORED UNIQUE NOT NULL,
 project_id TEXT GENERATED ALWAYS AS (data->>'pid') STORED NOT NULL REFERENCES projects(id),
 group_id TEXT GENERATED ALWAYS AS (data->>'group') STORED NOT NULL,
 assignee TEXT GENERATED ALWAYS AS (NULLIF(data->>'assignee','')) STORED,
 day TEXT GENERATED ALWAYS AS (data->>'day') STORED NOT NULL,
 done INTEGER GENERATED ALWAYS AS (data->>'done') STORED NOT NULL,
 FOREIGN KEY(assignee,group_id) REFERENCES members(id,group_id));
CREATE INDEX tasks_by_member ON tasks(assignee,day);
CREATE INDEX tasks_by_project ON tasks(project_id,group_id);
CREATE TABLE logs(pos INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE seen(pos INTEGER PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE marks(scope_day TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE actual(sunday TEXT PRIMARY KEY, episodes INTEGER NOT NULL);
"#;
const LISTS: [&str; 5] = ["groups", "members", "projects", "tasks", "logs"];

fn connect(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
    Ok(conn)
}
fn schema(conn: &Connection) -> Result<()> {
    let v: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(v == 1, "不支持的数据库版本，请使用匹配的场记统筹版本");
    Ok(())
}
pub fn load(path: &Path) -> Result<State> {
    let mut c = connect(path)?;
    schema(&c)?;
    let tx = c.transaction()?;
    let (root, rev, version): (String, i64, u32) = tx.query_row(
        "SELECT root,rev,version FROM workspace WHERE singleton=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let mut db = json!({"rev":rev,"version":version});
    if tx.table_exists(None, "task_catalog")? {
        let raw: Option<String> = tx
            .query_row(
                "SELECT types FROM task_catalog WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(raw) = raw {
            db["taskTypes"] = serde_json::from_str(&raw)?;
        }
    }
    for name in LISTS {
        let sql = format!(
            "SELECT json_group_array(json(data)) FROM (SELECT data FROM {name} ORDER BY pos)"
        );
        let data: String = tx.query_row(&sql, [], |r| r.get(0))?;
        db[name] = serde_json::from_str(&data)?;
    }
    for (name, sql) in [
        (
            "seen",
            "SELECT json_group_array(hash) FROM (SELECT hash FROM seen ORDER BY pos)",
        ),
        (
            "marks",
            "SELECT json_group_object(scope_day,json(data)) FROM marks",
        ),
        (
            "actual",
            "SELECT json_group_object(sunday,episodes) FROM actual",
        ),
    ] {
        let data: String = tx.query_row(sql, [], |r| r.get(0))?;
        db[name] = serde_json::from_str(&data)?;
    }
    tx.commit()?;
    index(&db)?;
    Ok(State {
        root: root.into(),
        db,
    })
}
// Keep positions stable on prepend, append and deletion. IDs are immutable for
// entities; identical log lines and hashes are matched in their stored order.
fn sync_rows(tx: &rusqlite::Transaction<'_>, name: &str, list: &Value) -> Result<()> {
    use std::collections::VecDeque;
    let has_id = !matches!(name, "logs" | "seen");
    let column = if name == "seen" { "hash" } else { "data" };
    let key = if has_id { "id" } else { column };
    let sql = format!("SELECT pos,{key},{column} FROM {name} ORDER BY pos");
    let mut by_key: HashMap<String, VecDeque<(i64, String)>> = HashMap::new();
    let mut query = tx.prepare(&sql)?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        by_key
            .entry(r.get(1)?)
            .or_default()
            .push_back((r.get(0)?, r.get(2)?));
    }
    let mut pending = Vec::new();
    if let Some(items) = list.as_array() {
        for item in items {
            let data = if name == "seen" {
                item.as_str().context("无效指纹")?.to_owned()
            } else {
                item.to_string()
            };
            let id = if has_id { text(item, "id")? } else { &data };
            pending.push((by_key.get_mut(id).and_then(|q| q.pop_front()), data));
        }
    }
    let mut delete = tx.prepare(&format!("DELETE FROM {name} WHERE pos=?"))?;
    for (pos, _) in by_key.values().flatten() {
        delete.execute([pos])?;
    }
    let mut next = pending
        .iter()
        .enumerate()
        .find_map(|(i, (old, _))| old.as_ref().map(|(pos, _)| pos - i as i64))
        .unwrap_or(0);
    let mut inserts = Vec::new();
    for (old, data) in pending {
        if let Some((pos, stored)) = old {
            next = next.max(pos);
            if next == pos && stored == data {
                next += 1;
                continue;
            }
            // Remove changed keys before inserting any of them so that member name swaps work.
            delete.execute([pos])?;
        }
        inserts.push((next, data));
        next += 1;
    }
    let mut insert = tx.prepare(&format!("INSERT INTO {name}(pos,{column}) VALUES (?,?)"))?;
    for (pos, data) in inserts {
        insert.execute(params![pos, data])?;
    }
    Ok(())
}

pub fn save(path: &Path, state: &State, previous: u64) -> Result<()> {
    save_changes(path, state, previous, None)
}
pub fn save_changes(path: &Path, state: &State, previous: u64, old: Option<&Value>) -> Result<()> {
    let fresh = !path.try_exists()?;
    let tmp = if fresh {
        Some(tempfile::NamedTempFile::new_in(
            path.parent().context("缺少数据目录")?,
        )?)
    } else {
        None
    };
    let dest = tmp.as_ref().map(|f| f.path()).unwrap_or(path);
    let mut c = connect(dest)?;
    if !fresh {
        schema(&c)?
    }
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if fresh {
        tx.execute_batch(SCHEMA)?
    } else {
        let rev: i64 = tx.query_row("SELECT rev FROM workspace WHERE singleton=1", [], |r| {
            r.get(0)
        })?;
        ensure!(
            rev == i64::try_from(previous)?,
            "数据版本已变化，请刷新后重试"
        );
        tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
    }
    let b = &state.db;
    tx.execute("INSERT INTO workspace VALUES (1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET root=excluded.root, rev=excluded.rev, version=excluded.version",
        params![state.root.to_str().context("路径无效")?,b["rev"].as_i64(),b["version"].as_i64()])?;
    if b.get("taskTypes").is_some() {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS task_catalog(singleton INTEGER PRIMARY KEY CHECK(singleton=1), types TEXT NOT NULL)")?;
        tx.execute(
            "INSERT OR REPLACE INTO task_catalog VALUES (1,?)",
            [b["taskTypes"].to_string()],
        )?;
    } else if tx.table_exists(None, "task_catalog")? {
        tx.execute("DELETE FROM task_catalog", [])?;
    }
    if let Some(before) = old {
        task_events::record(&tx, before, b)?;
    }
    for name in LISTS.into_iter().chain(["seen"]) {
        sync_rows(&tx, name, &b[name])?;
    }
    for (name, key, col) in [
        ("marks", "scope_day", "data"),
        ("actual", "sunday", "episodes"),
    ] {
        let data = b[name].to_string();
        tx.execute(
            &format!("DELETE FROM {name} WHERE {key} NOT IN (SELECT key FROM json_each(?))"),
            [&data],
        )?;
        tx.execute(&format!("INSERT INTO {name} SELECT key,value FROM json_each(?) WHERE true ON CONFLICT({key}) DO UPDATE SET {col}=excluded.{col} WHERE {name}.{col} IS NOT excluded.{col}"),[&data])?;
    }
    tx.commit()?;
    drop(c);
    if let Some(file) = tmp {
        let saved = load(file.path())?;
        let mut expected = b.clone();
        if expected.get("members").is_none() {
            expected["members"] = json!([]);
        }
        ensure!(
            saved.root == state.root && saved.db == expected,
            "数据库初始化校验失败，原始文件已保留"
        );
        file.persist_noclobber(path)?;
    }
    Ok(())
}
