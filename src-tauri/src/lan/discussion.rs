// Comments have their own sequence, so a conversation never invalidates an
// open task editor or overwrites another member's work on the project.
use super::*;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::BTreeMap;
mod media;
pub(crate) use media::backup_paths;
const PAGE: i64 = 40;
fn schema(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_comments(
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, task TEXT NOT NULL, pid TEXT NOT NULL,
        author TEXT NOT NULL, token TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(author,task,token));
        CREATE INDEX IF NOT EXISTS comment_thread ON task_comments(task,pid,seq);",
    )?;
    Ok(())
}
struct Scope {
    me: String,
    write: bool,
    people: BTreeMap<String, String>,
    task: Value,
    project: String,
}
fn trim(s: &str) -> String {
    s.chars().take(160).collect()
}
fn one(tx: &Transaction<'_>, v: &Value, id: &str) -> Result<Value> {
    let raw: String = tx
        .query_row(
            "SELECT data FROM task_comments WHERE task=? AND pid=? AND id=?",
            params![text(v, "task")?, text(v, "pid")?, id],
            |r| r.get(0),
        )
        .optional()?
        .context("评论不存在或不属于当前任务")?;
    Ok(serde_json::from_str(&raw)?)
}
impl Lan {
    fn discussion<T>(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
        f: impl FnOnce(&Transaction<'_>, Scope) -> Result<T>,
    ) -> Result<T> {
        let store = self.store.lock().unwrap();
        let mut db =
            Connection::open_with_flags(store.path(), rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction()?;
        let pid = text(v, "pid")?;
        let (t, project): (String, String) = tx
            .query_row(
                "SELECT t.data,p.title FROM tasks t JOIN projects p ON p.id=t.project_id
             WHERE t.id=? AND t.project_id=? AND t.group_id!='s' AND p.stage!='discard'
             AND p.data->>'deletedAt' IS NULL",
                params![text(v, "task")?, pid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .context("任务不存在或已移除")?;
        let task: Value = serde_json::from_str(&t)?;
        let mut access = self.access.lock().unwrap();
        let cfg = self.config.lock().unwrap();
        let participants = task_events::participants(&task);
        // Apply automatic membership for this project even if the recipient
        // has not opened it yet. Avoid loading all other projects on each poll.
        if access.has_defaults()? {
            let mut q = tx.prepare("SELECT id FROM members")?;
            let members = q
                .query_map([], |row| row.get::<_, String>(0))?
                .map(|row| row.map(|id| json!({"id":id})))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            access.sync_studio(&json!({"projects":[{"id":pid}],"members":members}), None)?;
        }
        let (me, write) = if let Some(device) = peer {
            ensure!(
                cfg.online && self.epoch.load(SeqCst) == epoch,
                "工作室已下线"
            );
            let mid = cfg
                .contacts
                .get(device)
                .map(|c| c.member.as_str())
                .filter(|id| !id.is_empty())
                .context("请先关联工作室成员")?;
            let rights = access.rights(pid, device, mid)?;
            ensure!(
                access.task_grants(device, mid).contains(pid)
                    && (participants.contains(mid) || rights.team),
                "没有此任务的讨论权限"
            );
            (mid.to_string(), rights.report)
        } else {
            (String::new(), true)
        };
        let team = access.discussion_members(pid, &cfg, &participants)?;
        let mut people = BTreeMap::from([(String::new(), "管理员".to_string())]);
        {
            let mut q = tx.prepare("SELECT id,name FROM members")?;
            let mut rows = q.query([])?;
            while let Some(row) = rows.next()? {
                let id = row.get_ref(0)?.as_str()?;
                if team.contains(id) {
                    people.insert(id.to_string(), row.get(1)?);
                }
            }
        }
        ensure!(people.contains_key(&me), "成员已移除");
        schema(&tx)?;
        let result = f(
            &tx,
            Scope {
                me,
                write,
                people,
                task,
                project,
            },
        )?;
        tx.commit()?;
        Ok(result)
    }
    fn discussion_page(&self, peer: Option<&str>, v: &Value, epoch: usize) -> Result<Value> {
        self.discussion(peer, v, epoch, |tx, s| read_page(tx, s, v))
    }
    fn post(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
        commit: bool,
        id: &str,
        file: &Value,
    ) -> Result<Value> {
        self.discussion(peer, v, epoch, |tx, s| {
            write_comment(tx, s, v, commit, id, file)
        })
    }
    pub(super) fn serve_discussion(&self, ch: &mut Channel, v: &Value, epoch: usize) -> Result<()> {
        let peer = ch.peer.clone();
        let reply = match text(v, "op")? {
            "task_comments" => self.discussion_page(Some(&peer), v, epoch)?,
            "task_comment_post" => self.receive_comment(Some(&peer), v, epoch, None)?,
            "task_comment_share" => self.share_comment(&peer, v, epoch)?,
            "task_source_check" => self.check_viewer(&peer, v, epoch)?,
            "task_comment_files" | "task_comment_get" | "task_source_list" | "task_source_get" => {
                return self.serve_media(&peer, v, ch, epoch)
            }
            _ => bail!("未知讨论请求"),
        };
        ch.send(reply)
    }
    pub(super) fn discussion_action(
        &self,
        op: &str,
        mut v: Value,
        chosen: &[PathBuf],
    ) -> Result<Value> {
        let epoch = self.epoch.load(SeqCst);
        let host = text(&v, "id")?.to_owned();
        v["op"] = json!(op);
        match op {
            "task_comments" if !host.is_empty() => Ok(self.remote(&host, v)?.1),
            "task_comments" => self.discussion_page(None, &v, epoch),
            "task_comment_files" => self.list_comment(&host, &v, epoch),
            "task_comment_drop" => self.drop_comments(&host, &v, epoch, chosen),
            "task_comment_post" => self.send_comment(&host, v, epoch, chosen.first()),
            "task_comment_download" | "task_comment_preview" => self.download_comment(
                &host,
                v,
                epoch,
                chosen.first(),
                op == "task_comment_preview",
            ),
            _ => bail!("未知讨论操作"),
        }
    }
}

// Keep the discussion out of regular project payloads, including shared_view.
// A backup carries the ordered rows but never replays already-sent alerts.
pub(crate) fn backup(home: &Path, data: &mut Value) -> Result<()> {
    let path = home.join("studio.sqlite3");
    if !path.is_file() {
        return Ok(());
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !db.table_exists(None, "task_comments")? {
        return Ok(());
    }
    let mut q = db.prepare("SELECT task,pid,token,data FROM task_comments ORDER BY seq")?;
    let mut rows = q.query([])?;
    let mut comments = vec![];
    while let Some(r) = rows.next()? {
        let get = |n| r.get::<_, String>(n);
        let item: Value = serde_json::from_str(&get(3)?)?;
        comments.push(json!({"task":get(0)?,"pid":get(1)?,"token":get(2)?,"item":item}));
    }
    data["backupComments"] = Value::Array(comments);
    Ok(())
}
pub(crate) fn restore(path: &Path, comments: &Value) -> Result<()> {
    let mut db = Connection::open(path)?;
    let tx = db.transaction()?;
    schema(&tx)?;
    for row in comments.as_array().context("讨论数据格式错误")? {
        let item = &row["item"];
        let id = text(item, "id")?;
        ensure!(
            Uuid::parse_str(id)?.to_string() == id
                && item["mentions"].is_array()
                && item["name"].is_string()
                && item["text"].is_string(),
            "无效评论"
        );
        let token = Uuid::parse_str(text(row, "token")?)?.to_string();
        let count=tx.execute("INSERT INTO task_comments(id,task,pid,author,token,data) SELECT ?,id,project_id,?,?,? FROM tasks WHERE id=? AND project_id=?",params![id,text(item,"author")?,token,item.to_string(),text(row,"task")?,text(row,"pid")?])?;
        ensure!(count == 1, "评论所属任务不存在");
    }
    tx.commit()?;
    Ok(())
}

fn read_page(tx: &Transaction<'_>, s: Scope, v: &Value) -> Result<Value> {
    let task = text(v, "task")?;
    let pid = text(v, "pid")?;
    let count: i64 = tx.query_row(
        "SELECT count(*) FROM task_comments WHERE task=? AND pid=?",
        params![task, pid],
        |r| r.get(0),
    )?;
    let offset = if let Some(id) = v["focus"].as_str().filter(|s| !s.is_empty()) {
        one(tx, v, id)?;
        let newer: i64 = tx.query_row(
            "SELECT count(*) FROM task_comments WHERE task=? AND pid=?
                    AND seq>(SELECT seq FROM task_comments WHERE id=?)",
            params![task, pid, id],
            |r| r.get(0),
        )?;
        newer / PAGE * PAGE
    } else {
        v["offset"].as_i64().unwrap_or_default().clamp(0, count)
    };
    let mut query = tx.prepare(
        "SELECT data FROM task_comments WHERE task=? AND pid=? ORDER BY seq DESC LIMIT ? OFFSET ?",
    )?;
    let mut rows = query.query(params![task, pid, PAGE, offset])?;
    let mut items = vec![];
    while let Some(row) = rows.next()? {
        items.push(serde_json::from_str::<Value>(row.get_ref(0)?.as_str()?)?);
    }
    items.reverse();
    Ok(
        json!({"items":items,"offset":offset,"count":count,"me":s.me,"canPost":s.write,
                "people":s.people.iter().map(|(id,name)|json!({"id":id,"name":name})).collect::<Vec<_>>() }),
    )
}
fn write_comment(
    tx: &Transaction<'_>,
    s: Scope,
    v: &Value,
    commit: bool,
    id: &str,
    file: &Value,
) -> Result<Value> {
    ensure!(s.write, "任务只读，无法评论");
    let token = Uuid::parse_str(text(v, "token")?)?.to_string();
    let task = text(v, "task")?;
    let pid = text(v, "pid")?;
    if let Some(existing) = tx
        .query_row(
            "SELECT id FROM task_comments WHERE task=? AND author=? AND token=?",
            params![task, s.me, token],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(json!({"id":existing,"duplicate":true}));
    }
    let body = text(v, "text")?.trim();
    ensure!(
        body.chars().count() <= 4000 && (!body.is_empty() || file.is_object()),
        "请输入评论或选择附件，文字最多 4000 字"
    );
    let mentions: Vec<String> = serde_json::from_value(v["mentions"].clone())?;
    ensure!(
        mentions.iter().collect::<HashSet<_>>().len() == mentions.len(),
        "请勿重复提及同一成员"
    );
    ensure!(
        mentions.len() <= 50
            && mentions
                .iter()
                .all(|m| m != &s.me && s.people.contains_key(m)),
        "只能提及可访问任务的成员，每次最多 50 人"
    );
    let reply = v["reply"]
        .as_str()
        .filter(|v| !v.is_empty())
        .map(|id| one(tx, v, id))
        .transpose()?;
    if !commit {
        return Ok(json!({"ready":true}));
    }
    let author = &s.people[&s.me];
    let now = chrono::Utc::now().timestamp_millis();
    let quote = reply.as_ref().map(|r| {
        json!({
            "id":r["id"],"name":r["name"],
            "text":trim(r["text"].as_str().unwrap_or_default()),"file":r["file"]["name"]
        })
    });
    let tags = mentions
        .iter()
        .map(|id| json!({"id":id,"name":s.people[id]}))
        .collect::<Vec<_>>();
    let value = json!({"id":id,"author":s.me,"name":author,"time":now,"text":body,"mentions":tags,"quote":quote,"file":file});
    tx.execute(
        "INSERT INTO task_comments(id,task,pid,author,token,data) VALUES(?,?,?,?,?,?)",
        params![id, task, pid, s.me, token, value.to_string()],
    )?;
    task_events::schema(tx)?;
    let mut recipients: HashSet<String> = task_events::participants(&s.task)
        .into_iter()
        .map(String::from)
        .collect();
    recipients.insert(String::new());
    recipients.extend(mentions.iter().cloned());
    // Keep people who already spoke in the conversation informed while
    // they still have access. Being mentioned never creates a grant.
    let mut prev =
        tx.prepare("SELECT DISTINCT author FROM task_comments WHERE task=? AND pid=?")?;
    for row in prev.query_map(params![task, pid], |r| r.get::<_, String>(0))? {
        recipients.insert(row?);
    }
    let snippet = if body.is_empty() {
        file["name"].as_str().unwrap_or("附件")
    } else {
        body
    };
    let detail = trim(&format!("{author} · {snippet}"));
    for mid in recipients {
        if mid == s.me || !s.people.contains_key(&mid) {
            continue;
        }
        let kind = if mentions.contains(&mid) {
            "mention"
        } else if reply.as_ref().is_some_and(|r| r["author"] == mid) {
            "reply"
        } else {
            "comment"
        };
        let uid = Uuid::new_v4().to_string();
        let alert = json!({
            "id":uid,"kind":kind,"time":now,"pid":pid,"task":task,
            "title":task_events::title(&s.task),"project":trim(&s.project),"detail":detail,"comment":id
        });
        tx.execute(
            "INSERT INTO task_events(id,recipient,task,project,payload) VALUES(?,?,?,?,?)",
            params![uid, mid, task, pid, alert.to_string()],
        )?;
    }
    Ok(json!({"id":id}))
}
