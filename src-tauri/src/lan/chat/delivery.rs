use super::*;

const BATCH: usize = 32;
const WORKERS: usize = 6;

impl Message {
    fn signed_bytes(&self, p: &Proof) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            "changji.chat.v2",
            &self.room.id,
            &self.id,
            &self.body,
            &self.card,
            p.time,
            &p.mentions,
            p.ding,
        ))?)
    }
    fn check(&self, me: &str, via: &str) -> Result<String> {
        let r = &self.room;
        ensure!(
            self.id.len() == 36
                && Uuid::parse_str(&self.id).is_ok()
                && self.body.len() <= 128 * 1024
                && (!self.body.trim().is_empty() || self.card.is_some()),
            "消息无效或过长"
        );
        if let Some(c) = &self.card {
            files::name(&c.name)?;
        }
        ensure!(
            r.people.len() >= 2
                && r.people.contains_key(me)
                && r.people.contains_key(via)
                && r.people.iter().all(|(k, n)| device(k) && short(n).is_ok()),
            "会话成员无效"
        );
        if r.title.is_empty() {
            ensure!(
                r.people.len() == 2 && r.id == direct(&r.people),
                "私聊信息无效"
            );
        } else {
            let nonce = r.id.split(':').nth(1).unwrap_or_default();
            ensure!(
                !short(&r.title)?.is_empty()
                    && Uuid::parse_str(nonce).is_ok()
                    && r.id == group_id(nonce, &r.title, &r.people)?,
                "群聊信息无效"
            );
        }
        let Some(p) = &self.proof else {
            return Ok(via.to_owned());
        }; // legacy direct delivery only
        ensure!(
            p.time > 0
                && p.time <= chrono::Utc::now().timestamp_millis() + 86_400_000
                && p.mentions.len() <= r.people.len()
                && p.mentions.iter().all(|id| r.people.contains_key(id)),
            "消息时间或提醒对象无效"
        );
        let author = Identity::verify_chat(
            B64.decode(&p.public)?.as_slice().try_into()?,
            &self.signed_bytes(p)?,
            &B64.decode(&p.signature)?.as_slice().try_into()?,
        )?;
        ensure!(
            r.people.contains_key(&author)
                && (via == author || !r.title.is_empty())
                && (via == me) == (author == me),
            "消息来源不属于该会话"
        );
        Ok(author)
    }
}

impl Lan {
    pub(super) fn originate(&self, args: &Value, mut m: Message) -> Result<()> {
        if let Some(id) = args["replyTo"].as_str() {
            replies::attach(&self.chat.lock().unwrap(), &mut m, id)?;
        }
        let mut proof = Proof {
            time: chrono::Utc::now().timestamp_millis(),
            mentions: if args["mentions"].is_null() {
                vec![]
            } else {
                serde_json::from_value(args["mentions"].clone())?
            },
            ding: args["ding"] == true,
            ..Default::default()
        };
        proof.mentions.sort();
        proof.mentions.dedup();
        ensure!(!proof.mentions.contains(&self.key.id), "不能提醒自己");
        let (public, sig) = self.key.sign_chat(&m.signed_bytes(&proof)?)?;
        proof.public = B64.encode(public);
        proof.signature = B64.encode(sig);
        m.proof = Some(proof);
        self.persist(&self.key.id, vec![m])?;
        Ok(())
    }
    // Verify outside the database lock. Commit acknowledgements only after a complete batch.
    fn persist(&self, via: &str, messages: Vec<Message>) -> Result<Vec<String>> {
        let me = &self.key.id;
        let outgoing = via == me;
        let checked = messages
            .iter()
            .map(|m| m.check(me, via))
            .collect::<Result<Vec<_>>>()?;
        let mut db = self.chat.lock().unwrap();
        let tx = db.transaction()?;
        let mut changed = false;
        let mut received = Vec::new();
        for (m, sender) in messages.into_iter().zip(checked) {
            let r = &m.room;
            if let Some(old) = room(&tx, &r.id)? {
                ensure!(
                    old.title == r.title
                        && old.people.keys().eq(r.people.keys())
                        && (r.title.is_empty() || old.people == r.people),
                    "会话信息不符"
                );
            } else {
                tx.execute(
                    "INSERT INTO rooms(id,info) VALUES(?,?)",
                    params![r.id, serde_json::to_string(r)?],
                )?;
            }
            let time = m
                .proof
                .as_ref()
                .map_or_else(|| chrono::Utc::now().timestamp_millis(), |p| p.time);
            let existing: Option<(String, String)> = tx
                .query_row(
                    "SELECT sender,room FROM messages WHERE id=?",
                    [&m.id],
                    |v| Ok((v.get(0)?, v.get(1)?)),
                )
                .optional()?;
            if let Some((author, rid)) = existing {
                ensure!(!outgoing && sender == author && rid == r.id, "消息标识冲突");
                received.push(m.id);
                continue;
            }
            tx.execute(
                "INSERT INTO messages(id,room,sender,body,card,created) VALUES(?,?,?,?,?,?)",
                params![
                    m.id,
                    r.id,
                    sender,
                    m.body,
                    serde_json::to_string(&m.card)?,
                    time
                ],
            )?;
            let seq = tx.last_insert_rowid();
            changed = true;
            if let Some(p) = &m.proof {
                tx.execute(
                    "INSERT INTO signed VALUES(?,?,?)",
                    params![seq, serde_json::to_string(p)?, via],
                )?;
                if !outgoing && !r.title.is_empty() {
                    if tx.execute("INSERT OR IGNORE INTO feed(room) VALUES(?)", [&r.id])? != 0 {
                        let mut cursor =
                            tx.prepare("INSERT OR IGNORE INTO cursors(peer,room) VALUES(?,?)")?;
                        for peer in r.people.keys().filter(|id| *id != me) {
                            cursor.execute(params![peer, r.id])?;
                        }
                    }
                    tx.execute("UPDATE feed SET head=? WHERE room=?", params![seq, r.id])?;
                }
            }
            if outgoing {
                let mut insert = tx.prepare("INSERT INTO pending(id,peer) VALUES(?,?)")?;
                for peer in r.people.keys().filter(|id| *id != me) {
                    insert.execute(params![m.id, peer])?;
                }
            } else {
                let mentioned = m.proof.as_ref().is_some_and(|p| p.mentions.contains(me));
                let ding = m
                    .proof
                    .as_ref()
                    .is_some_and(|p| p.ding && (p.mentions.is_empty() || mentioned));
                let priority = if ding {
                    2
                } else if mentioned {
                    1
                } else {
                    0
                };
                tx.execute("UPDATE rooms SET unread=unread+1 WHERE id=?", [&r.id])?;
                tx.execute(
                    "INSERT INTO alerts VALUES(?,?,?,1,?)",
                    params![seq, r.id, priority, ding],
                )?;
            }
            received.push(m.id);
        }
        tx.commit()?;
        if changed {
            self.chat_revision.fetch_add(1, SeqCst);
        }
        Ok(received)
    }
    pub(in crate::lan) fn receive_chat(&self, peer: &str, req: &Value) -> Result<Value> {
        ensure!(peer != self.key.id, "无效设备");
        if req["op"] == "chat_receipt" {
            let id = text(req, "id")?;
            let db = self.chat.lock().unwrap();
            let (info,p): (String,String)=db.query_row("SELECT r.info,s.proof FROM messages m JOIN rooms r ON r.id=m.room JOIN signed s ON s.seq=m.seq WHERE m.id=? AND m.sender=?",params![id,self.key.id],|v|Ok((v.get(0)?,v.get(1)?)))?;
            let r: Room = serde_json::from_str(&info)?;
            let proof: Proof = serde_json::from_str(&p)?;
            ensure!(
                r.people.contains_key(peer)
                    && proof.ding
                    && (proof.mentions.is_empty() || proof.mentions.iter().any(|id| id == peer)),
                "不在提醒范围内"
            );
            db.execute(
                "INSERT OR IGNORE INTO receipts VALUES(?,?,0)",
                params![id, peer],
            )?;
            self.chat_revision.fetch_add(1, SeqCst);
            return Ok(json!({"received":id}));
        }
        if req["op"] == "chat_offer" {
            let ids: Vec<String> = serde_json::from_value(req["ids"].clone())?;
            ensure!(
                ids.len() <= BATCH && ids.iter().all(|id| id.len() == 36),
                "同步数量无效"
            );
            let db = self.chat.lock().unwrap();
            let mut q = db.prepare("SELECT 1 FROM messages WHERE id=? AND room=?")?;
            let mut missing = vec![];
            for id in ids {
                if !q.exists(params![id, text(req, "room")?])? {
                    missing.push(id);
                }
            }
            return Ok(json!({"missing":missing}));
        }
        let batch = req["op"] == "chat_batch";
        let messages: Vec<Message> = if batch {
            let items = req["items"].as_array().context("缺少消息")?;
            ensure!(!items.is_empty() && items.len() <= BATCH, "同步数量无效");
            items
                .iter()
                .map(|v| serde_json::from_value(v.clone()))
                .collect::<serde_json::Result<_>>()?
        } else {
            vec![serde_json::from_value(req["message"].clone())?]
        };
        let seen =
            self.address(peer).is_ok() || self.config.lock().unwrap().contacts.contains_key(peer);
        for m in &messages {
            ensure!(!batch || m.proof.is_some(), "转发缺少原始签名");
            ensure!(
                seen || room(&self.chat.lock().unwrap(), &m.room.id)?.is_some(),
                "请先发现对方设备"
            );
        }
        let ids = self.persist(peer, messages)?;
        Ok(if batch {
            json!({"received":ids})
        } else {
            json!({"received":ids[0]})
        })
    }
    pub(super) fn confirm(&self, id: &str) -> Result<Value> {
        let mut db = self.chat.lock().unwrap();
        let tx = db.transaction()?;
        let sender:String=tx.query_row("SELECT m.sender FROM alerts a JOIN messages m ON a.seq=m.seq WHERE m.id=? AND a.waiting=1",[id],|r|r.get(0))?;
        tx.execute(
            "UPDATE alerts SET waiting=0 WHERE seq=(SELECT seq FROM messages WHERE id=?)",
            [id],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO receipts VALUES(?,?,1)",
            params![id, sender],
        )?;
        tx.commit()?;
        self.chat_revision.fetch_add(1, SeqCst);
        Ok(json!(true))
    }
    pub(in crate::lan) fn chat_notice(&self) -> Value {
        let db = self.chat.lock().unwrap();
        db.query_row("SELECT seq,room,priority,(SELECT max(seq) FROM alerts WHERE unread=1) FROM alerts WHERE unread=1 ORDER BY priority DESC,seq DESC LIMIT 1",[],|r| Ok(json!({"latest":r.get::<_,i64>(3)?,"seq":r.get::<_,i64>(0)?,"room":r.get::<_,String>(1)?,"priority":r.get::<_,u8>(2)?}))).unwrap_or_default()
    }
    pub(in crate::lan) fn has_chat_work(&self) -> bool {
        let Ok(db) = self.chat.try_lock() else {
            return false;
        };
        db.query_row("SELECT EXISTS(SELECT 1 FROM pending) OR EXISTS(SELECT 1 FROM receipts WHERE queued=1) OR EXISTS(SELECT 1 FROM cursors c JOIN feed f ON c.room=f.room WHERE c.seen<f.head)",[],|v|v.get(0)).unwrap_or(false)
    }
    pub(in crate::lan) fn load_message(&self, id: &str) -> Result<Value> {
        let db = self.chat.lock().unwrap();
        let (room,body,card,proof)=db.query_row(
           "SELECT r.info,m.body,m.card,s.proof FROM messages m JOIN rooms r ON m.room=r.id LEFT JOIN signed s ON s.seq=m.seq WHERE m.id=?",
           [id],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?)))?;
        drop(db);
        Ok(
            json!({"id":id,"room":serde_json::from_str::<Value>(&room)?,"body":body,"card":serde_json::from_str::<Value>(&card)?,"proof":serde_json::from_str::<Value>(proof.as_deref().unwrap_or("null"))?}),
        )
    }
    fn push(&self, peer: &str, ids: &[String], batch: bool) -> Result<usize> {
        let mut data = Vec::new();
        let mut bytes = 0;
        for id in ids {
            let item = self.load_message(id)?;
            if !batch || item["proof"].is_null() {
                if !data.is_empty() {
                    break;
                }
                let (_, ack) = self.remote(peer, json!({"op":"chat","message":item}))?;
                ensure!(ack["received"] == *id, "未收到确认");
                return Ok(1);
            }
            bytes += serde_json::to_vec(&item)?.len();
            if bytes > 1024 * 1024 && !data.is_empty() {
                break;
            }
            data.push(item);
        }
        let count = data.len();
        let (_, ack) = self.remote(peer, json!({"op":"chat_batch","items":data}))?;
        ensure!(ack["received"] == json!(ids[..count]), "消息尚未送达");
        Ok(count)
    }
    fn relay(&self, peer: &str) -> Result<()> {
        // The cursor is per authenticated recipient and room. Never advance on lost ACKs.
        let (rid, end, ids) = {
            let db = self.chat.lock().unwrap();
            let Some((rid,seen,head))=db.query_row("SELECT c.room,c.seen,f.head FROM cursors c JOIN feed f ON f.room=c.room WHERE c.peer=? AND c.seen<f.head ORDER BY c.seen LIMIT 1",[peer],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))).optional()? else{return Ok(())};
            let mut stmt=db.prepare("SELECT m.seq,m.id FROM messages m JOIN signed s ON s.seq=m.seq WHERE m.room=? AND m.seq>? AND m.seq<=? AND m.sender!=? AND s.via!=? AND m.sender!=? ORDER BY m.seq LIMIT ?")?;
            let rows = stmt
                .query_map(
                    params![rid, seen, head, peer, peer, self.key.id, BATCH as i64],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let end = if rows.len() == BATCH {
                rows[BATCH - 1].0
            } else {
                head
            };
            (
                rid,
                end,
                rows.into_iter().map(|(_, id)| id).collect::<Vec<_>>(),
            )
        };
        if !ids.is_empty() {
            let (_, response) =
                self.remote(peer, json!({"op":"chat_offer","room":rid,"ids":ids}))?;
            let needed: HashSet<String> = serde_json::from_value(response["missing"].clone())?;
            // Only send IDs selected from this authorized room, never arbitrary requested IDs.
            let missing = ids
                .into_iter()
                .filter(|id| needed.contains(id))
                .collect::<Vec<_>>();
            if !missing.is_empty() && self.push(peer, &missing, true)? != missing.len() {
                return Ok(());
            }
        }
        self.chat.lock().unwrap().execute(
            "UPDATE cursors SET seen=max(seen,?) WHERE peer=? AND room=?",
            params![end, peer, rid],
        )?;
        Ok(())
    }
    fn deliver(&self, peer: &str, modern: bool) -> Result<()> {
        let pending = |sql: &str| -> Result<Vec<String>> {
            let db = self.chat.lock().unwrap();
            let mut stmt = db.prepare(sql)?;
            let rows = stmt.query_map([peer], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        let ids = pending("SELECT id FROM pending WHERE peer=? ORDER BY rowid LIMIT 32")?;
        if !ids.is_empty() {
            let n = self.push(peer, &ids, modern && ids.len() > 1)?;
            let mut db = self.chat.lock().unwrap();
            let tx = db.transaction()?;
            for id in &ids[..n] {
                tx.execute(
                    "DELETE FROM pending WHERE id=? AND peer=?",
                    params![id, peer],
                )?;
            }
            tx.commit()?;
            self.chat_revision.fetch_add(1, SeqCst);
        }
        if modern {
            self.relay(peer)?;
            for id in pending("SELECT id FROM receipts WHERE peer=? AND queued=1 LIMIT 4")? {
                let (_, ack) = self.remote(peer, json!({"op":"chat_receipt","id":id}))?;
                ensure!(ack["received"] == id, "确认未送达");
                self.chat.lock().unwrap().execute(
                    "UPDATE receipts SET queued=0 WHERE id=? AND peer=?",
                    params![id, peer],
                )?;
            }
        }
        Ok(())
    }
    pub(in crate::lan) fn flush_chat(&self) -> Result<()> {
        if !self.online() {
            return Ok(());
        }
        let mut targets: Vec<_> = self
            .peers
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, seen)| seen.at.elapsed().as_secs() < TTL)
            .map(|(id, seen)| (id.clone(), seen.modern))
            .collect();
        if targets.is_empty() {
            return Ok(());
        }
        targets.sort();
        let n = targets.len();
        targets.rotate_left(self.turn.fetch_add(WORKERS, SeqCst) % n);
        {
            let db = self.chat.lock().unwrap();
            let mut ready=db.prepare("SELECT EXISTS(SELECT 1 FROM pending WHERE peer=?1) OR (?2 AND (EXISTS(SELECT 1 FROM receipts WHERE peer=?1 AND queued=1) OR EXISTS(SELECT 1 FROM cursors c JOIN feed f ON c.room=f.room WHERE c.peer=?1 AND c.seen<f.head)))")?;
            targets.retain(|(id, modern)| {
                ready
                    .query_row(params![id, modern], |r| r.get::<_, bool>(0))
                    .unwrap_or(false)
            });
        }
        // Bound simultaneous connections across all studios, even when UI and heartbeat overlap.
        let count = targets.len().min(WORKERS);
        let queue = Mutex::new(targets.into_iter());
        thread::scope(|scope| {
            for _ in 0..count {
                if self.hub.outbound.fetch_add(1, SeqCst) >= WORKERS {
                    self.hub.outbound.fetch_sub(1, SeqCst);
                    break;
                }
                if thread::Builder::new()
                    .spawn_scoped(scope, || {
                        let end = Instant::now() + Duration::from_millis(1600);
                        while Instant::now() < end && self.online() {
                            let Some((peer, modern)) = queue.lock().unwrap().next() else {
                                break;
                            };
                            let mut sending = self.sending.lock().unwrap();
                            if !sending.insert(peer.clone()) {
                                continue;
                            }
                            drop(sending);
                            let _ = self.deliver(&peer, modern);
                            self.sending.lock().unwrap().remove(&peer);
                        }
                        self.hub.outbound.fetch_sub(1, SeqCst);
                    })
                    .is_err()
                {
                    self.hub.outbound.fetch_sub(1, SeqCst);
                    break;
                }
            }
        });
        Ok(())
    }
}
