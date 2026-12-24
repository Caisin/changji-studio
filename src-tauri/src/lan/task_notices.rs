// Task alerts are a private system conversation. An authenticated host may
// only link to its own workspace, never to a local task or an arbitrary URL.
use super::*;
use rusqlite::{params, Connection, OptionalExtension};

const BATCH: usize = 64;
#[derive(Serialize, Deserialize)]
struct Alert {
    id: String,
    kind: String,
    time: i64,
    pid: String,
    task: String,
    title: String,
    project: String,
    detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    comment: Option<String>,
}

impl Lan {
    fn store_alerts(&self, host: &str, studio: &str, events: &[Alert]) -> Result<()> {
        let mut db = self.chat.lock().unwrap();
        let tx = db.transaction()?;
        let mut inserted = 0;
        for e in events {
            ensure!(
                Uuid::parse_str(&e.id).is_ok()
                    && e.time > 0
                    && matches!(
                        e.kind.as_str(),
                        "assigned"
                            | "approved"
                            | "returned"
                            | "submitted"
                            | "comment"
                            | "reply"
                            | "mention"
                    )
                    && match e.kind.as_str() {
                        "submitted" => host.is_empty(),
                        "comment" | "reply" | "mention" => e
                            .comment
                            .as_deref()
                            .is_some_and(|c| Uuid::parse_str(c).is_ok()),
                        _ => !host.is_empty(),
                    }
                    && !e.task.is_empty()
                    && !e.pid.is_empty()
                    && e.task.len() <= 512
                    && e.pid.len() <= 512
                    && [&e.title, &e.project, &e.detail]
                        .iter()
                        .all(|s| s.chars().count() <= 160),
                "任务提醒内容无效"
            );
            let mut card = serde_json::to_value(e)?;
            card["host"] = json!(host);
            card["studio"] = json!(studio);
            inserted += tx.execute(
                "INSERT OR IGNORE INTO task_inbox(host,event,card) VALUES(?,?,?)",
                params![host, e.id, card.to_string()],
            )?;
        }
        tx.commit()?;
        if inserted > 0 {
            self.chat_revision.fetch_add(1, SeqCst);
        }
        Ok(())
    }
    pub(super) fn receive_task_alerts(
        &self,
        peer: &str,
        ip: Ipv4Addr,
        req: &Value,
        epoch: usize,
    ) -> Result<Value> {
        let rows = req["events"]
            .as_array()
            .filter(|v| !v.is_empty() && v.len() <= BATCH)
            .context("无效的任务通知批次")?;
        let events = rows
            .iter()
            .map(|v| serde_json::from_value(v.clone()))
            .collect::<serde_json::Result<Vec<Alert>>>()?;
        // Direct grants may arrive before the user first visits the studio selector.
        if !self.access.lock().unwrap().hosts.contains_key(peer) {
            ensure!(
                self.hello(ip, Some(peer))?["tasks"] == true,
                "未加入该工作室"
            );
        }
        let access = self.access.lock().unwrap();
        let studio = &access.hosts.get(peer).context("未知工作室")?.name;
        ensure!(self.online() && self.epoch.load(SeqCst) == epoch, "已离线");
        self.store_alerts(peer, studio, &events)?;
        Ok(json!({"received":events.iter().map(|e| &e.id).collect::<Vec<_>>()}))
    }
    fn pending_alerts(&self, peer: &str) -> Result<Vec<Alert>> {
        let store = self.store.lock().unwrap();
        let path = store.path();
        if !path.is_file() {
            return Ok(vec![]);
        }
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if !db.table_exists(None, "task_events")? {
            return Ok(vec![]);
        }
        let mut access = self.access.lock().unwrap();
        let cfg = self.config.lock().unwrap();
        let mid = if peer.is_empty() {
            ""
        } else {
            ensure!(cfg.online, "设备已下线");
            cfg.contacts
                .get(peer)
                .map(|c| c.member.as_str())
                .filter(|m| !m.is_empty())
                .context("设备未关联成员")?
        };
        let mut stmt = db.prepare(
            "SELECT e.payload,e.project,t.data FROM task_events e
            JOIN tasks t ON t.id=e.task AND t.project_id=e.project
            JOIN projects p ON p.id=e.project
            WHERE e.recipient=?1 AND p.stage!='discard' AND p.data->>'deletedAt' IS NULL
            AND NOT EXISTS(SELECT 1 FROM task_ack WHERE event=e.id AND device=?2)
            ORDER BY e.seq",
        )?;
        let mut rows = stmt.query(params![mid, peer])?;
        let mut next = rows.next()?;
        if next.is_none() {
            return Ok(vec![]);
        }
        if !mid.is_empty() && access.automatic(mid)?.is_some() {
            access.sync_studio(&store.load()?.db, Some(mid))?;
        }
        let allowed = access.task_grants(peer, mid);
        let supports_comments = peer.is_empty()
            || self
                .peers
                .lock()
                .unwrap()
                .get(peer)
                .is_some_and(|p| p.comments);
        let mut batch = Vec::new();
        while let Some(row) = next {
            let pid = row.get_ref(1)?.as_str()?;
            let item: Alert = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
            if (item.comment.is_none() || supports_comments)
                && (peer.is_empty()
                    || (allowed.contains(pid)
                        && (task_events::participants(&serde_json::from_str(
                            row.get_ref(2)?.as_str()?,
                        )?)
                        .contains(mid)
                            || (item.comment.is_some() && access.rights(pid, peer, mid)?.team))))
            {
                batch.push(item);
                if batch.len() >= BATCH {
                    break;
                }
            }
            next = rows.next()?;
        }
        Ok(batch)
    }
    pub(super) fn deliver_alerts(&self, peer: &str) -> Result<()> {
        let batch = self.pending_alerts(peer)?;
        if batch.is_empty() {
            return Ok(());
        }
        // Do not hold workspace/permission locks during network I/O. A lost
        // reply is safe: the inbox has a unique (authenticated host, event) key.
        if peer.is_empty() {
            self.store_alerts("", &self.studio, &batch)?;
        } else {
            let (_, reply) = self.remote(peer, json!({"op":"task_alerts","events":batch}))?;
            ensure!(
                reply["received"] == json!(batch.iter().map(|e| &e.id).collect::<Vec<_>>()),
                "任务通知未确认"
            );
        }
        let store = self.store.lock().unwrap();
        let mut db =
            Connection::open_with_flags(store.path(), rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction()?;
        for item in batch {
            tx.execute("INSERT OR IGNORE INTO task_ack(event,device) SELECT id,? FROM task_events WHERE id=?",params![peer,item.id])?;
        }
        tx.commit()?;
        Ok(())
    }
    // One read-only queue check per studio, including when no window is open.
    // Re-check ownership and grants separately at delivery time.
    fn destinations(&self) -> Result<Vec<String>> {
        let store = self.store.lock().unwrap();
        let path = store.path();
        if !path.is_file() {
            return Ok(vec![]);
        }
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if !db.table_exists(None, "task_events")? {
            return Ok(vec![]);
        }
        let mut candidates = HashMap::from([(String::new(), String::new())]);
        {
            let cfg = self.config.lock().unwrap();
            let seen = self.peers.lock().unwrap();
            if cfg.online {
                for c in cfg.contacts.values() {
                    if !c.member.is_empty()
                        && seen
                            .get(&c.id)
                            .is_some_and(|s| s.task_alerts && s.at.elapsed().as_secs() < TTL)
                    {
                        candidates.insert(c.id.clone(), c.member.clone());
                    }
                }
            }
        }
        let mut stmt = db.prepare(
            "SELECT d.key FROM json_each(?) d WHERE EXISTS(
          SELECT 1 FROM task_events e WHERE e.recipient=d.value AND NOT EXISTS(
            SELECT 1 FROM task_ack a WHERE a.event=e.id AND a.device=d.key))",
        )?;
        let result = stmt
            .query_map([serde_json::to_string(&candidates)?], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(result)
    }
    pub(super) fn schedule_alerts(self: &Arc<Self>) {
        if self.alert_worker.swap(true, SeqCst) {
            return;
        }
        let net = self.clone();
        if thread::Builder::new()
            .spawn(move || {
                if let Ok(targets) = net.destinations() {
                    for peer in targets {
                        if peer.is_empty() {
                            let _ = net.deliver_alerts("");
                            continue;
                        }
                        let key = format!("tasks:{peer}");
                        if !net.sending.lock().unwrap().insert(key.clone()) {
                            continue;
                        }
                        if net.hub.outbound.fetch_add(1, SeqCst) >= 6 {
                            net.hub.outbound.fetch_sub(1, SeqCst);
                            net.sending.lock().unwrap().remove(&key);
                            continue;
                        }
                        let server = net.clone();
                        let token = key.clone();
                        if thread::Builder::new()
                            .spawn(move || {
                                let _ = server.deliver_alerts(&peer);
                                server.hub.outbound.fetch_sub(1, SeqCst);
                                server.sending.lock().unwrap().remove(&token);
                            })
                            .is_err()
                        {
                            net.hub.outbound.fetch_sub(1, SeqCst);
                            net.sending.lock().unwrap().remove(&key);
                        }
                    }
                }
                net.alert_worker.store(false, SeqCst);
            })
            .is_err()
        {
            self.alert_worker.store(false, SeqCst);
        }
    }
    pub(super) fn alert_summary(&self) -> Value {
        let db = self.chat.lock().unwrap();
        db.query_row("SELECT seq,card,(SELECT count(*) FROM task_inbox WHERE unread=1),
            (SELECT max(seq) FROM task_inbox WHERE unread=1) FROM task_inbox ORDER BY seq DESC LIMIT 1",[],|row|{
            Ok(json!({"seq":row.get::<_,i64>(0)?,"last":serde_json::from_str::<Value>(row.get_ref(1)?.as_str()?).unwrap_or_default(),
                "unread":row.get::<_,i64>(2)?,"latest":row.get::<_,Option<i64>>(3)?}))
        }).optional().ok().flatten().unwrap_or_else(||json!({"seq":0,"unread":0}))
    }
    pub(super) fn task_inbox(&self, op: &str, v: &Value) -> Result<Value> {
        let db = self.chat.lock().unwrap();
        if op == "chat_task_read" {
            let seq = v["seq"].as_i64().filter(|s| *s > 0).context("无效的消息")?;
            if db.execute(
                "UPDATE task_inbox SET unread=0 WHERE unread=1 AND (seq=?1 OR (?2 AND seq<=?1))",
                params![seq, v["all"] == true],
            )? > 0
            {
                self.chat_revision.fetch_add(1, SeqCst);
            }
            return Ok(Value::Null);
        }
        let mut stmt=db.prepare("SELECT seq,card,unread FROM task_inbox WHERE seq<?1 AND (?2=0 OR unread=1)
        AND (?3='' OR instr(lower(card->>'title'||' '||(card->>'project')||' '||(card->>'studio')),lower(?3))>0)
        ORDER BY seq DESC LIMIT 51")?;
        let mut rows = stmt.query(params![
            v["before"].as_i64().unwrap_or(i64::MAX),
            v["unread"] == true,
            v["query"].as_str().unwrap_or_default()
        ])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let mut card: Value = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            card["seq"] = json!(row.get::<_, i64>(0)?);
            card["unread"] = json!(row.get::<_, bool>(2)?);
            result.push(card);
        }
        Ok(json!(result))
    }
}
