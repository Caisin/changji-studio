// Persist workflow transitions in the same SQLite transaction as their tasks.
// A failed save must never notify anyone. Snapshot restore and schema migration
// call storage::save without a previous workspace, so neither replays history.
use super::*;
use rusqlite::{params, Transaction};

pub(crate) fn participants(task: &Value) -> HashSet<&str> {
    task["assignee"]
        .as_str()
        .into_iter()
        .chain(
            task["helpers"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        )
        .filter(|id| !id.is_empty())
        .collect()
}
fn pending(t: &Value) -> bool {
    t["submission"].is_object()
        && t["done"] != true
        && t["submission"]["feedback"]
            .as_str()
            .unwrap_or_default()
            .is_empty()
}
fn short(s: &str) -> String {
    s.chars().take(160).collect()
}
pub fn schema(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch("CREATE TABLE IF NOT EXISTS task_events(
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, recipient TEXT NOT NULL,
      task TEXT NOT NULL, project TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS task_recipients ON task_events(recipient,seq);
      CREATE INDEX IF NOT EXISTS task_history ON task_events(task);
      CREATE TABLE IF NOT EXISTS task_ack(event TEXT NOT NULL REFERENCES task_events(id) ON DELETE CASCADE,
        device TEXT NOT NULL, PRIMARY KEY(event,device));")?;
    Ok(())
}
pub fn title(t: &Value) -> String {
    let kind = t["taskType"].as_str().unwrap_or(
        if t["group"].as_str().is_some_and(|g| g.starts_with('a')) {
            "资产"
        } else {
            "剪辑"
        },
    );
    t["step"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(short)
        .unwrap_or_else(|| format!("{kind}任务"))
}
pub fn record(tx: &Transaction<'_>, old: &Value, db: &Value) -> Result<()> {
    schema(tx)?;
    if old["tasks"] == db["tasks"] {
        return Ok(());
    }
    let mut previous: HashMap<_, _> = old["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| (&v["id"], v))
        .collect();
    let projects: HashMap<_, _> = db["projects"]
        .as_array()
        .context("项目列表无效")?
        .iter()
        .map(|v| (&v["id"], v))
        .collect();
    let now = chrono::Utc::now().timestamp_millis();
    let mut insert =
        tx.prepare("INSERT INTO task_events(id,recipient,task,project,payload) VALUES(?,?,?,?,?)")?;
    for t in db["tasks"].as_array().context("任务列表无效")? {
        let prev = previous.remove(&t["id"]).unwrap_or(&Value::Null);
        if prev == t || t["group"] == "s" {
            continue;
        }
        let task = text(t, "id")?;
        let pid = text(t, "pid")?;
        let Some(project) = projects.get(&t["pid"]) else {
            continue;
        };
        let before = participants(prev);
        let after = participants(t);
        // A reassignment cancels undelivered notices, even if a person returns later.
        for member in before.difference(&after) {
            tx.execute(
                "DELETE FROM task_events WHERE task=? AND recipient=?",
                params![task, member],
            )?;
        }
        let role_changed = |member: &str| (prev["assignee"] == member) != (t["assignee"] == member);
        let title = title(t);
        let mut emit = |event: &str, recipient: &str, detail: &str| -> Result<()> {
            let id = Uuid::new_v4().to_string();
            let payload = json!({"id":id,"kind":event,"time":now,"pid":pid,"task":task,"title":title,"project":short(text(project,"title")?),"detail":short(detail)});
            insert.execute(params![id, recipient, task, pid, payload.to_string()])?;
            Ok(())
        };
        if pending(t) && !pending(prev) && !prev.is_null() {
            emit("submitted", "", text(&t["submission"], "by")?)?;
        } else if pending(prev) && !pending(t) && t["submission"].is_object() {
            for member in &after {
                emit(
                    if t["done"] == true {
                        "approved"
                    } else {
                        "returned"
                    },
                    member,
                    t["submission"]["feedback"].as_str().unwrap_or(""),
                )?;
            }
        } else if !pending(t) && t["done"] == false {
            for member in &after {
                if before.contains(member) {
                    if !role_changed(member) {
                        continue;
                    }
                    tx.execute("DELETE FROM task_events WHERE task=? AND recipient=? AND payload->>'kind'='assigned'",params![task,member])?;
                }
                emit(
                    "assigned",
                    member,
                    if t["assignee"] == **member {
                        "负责人"
                    } else {
                        "协作成员"
                    },
                )?;
            }
        }
    }
    let comments = !previous.is_empty() && tx.table_exists(None, "task_comments")?;
    for id in previous.keys() {
        if comments {
            tx.execute("DELETE FROM task_comments WHERE task=?", [id.as_str()])?;
        }
        tx.execute("DELETE FROM task_events WHERE task=?", [id.as_str()])?;
    }
    Ok(())
}
