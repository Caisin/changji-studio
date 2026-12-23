use super::*;
use cap_std::fs::Dir;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;

const SHARES: &str = "会话共享";
pub(super) const MARKER: &str = ".chat";
#[derive(Serialize, Deserialize, Clone)]
struct Room {
    id: String,
    title: String,
    people: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
struct Card {
    name: String,
    folder: bool,
    size: u64,
}
#[derive(Serialize, Deserialize)]
struct Message {
    id: String,
    room: Room,
    body: String,
    card: Option<Card>,
}
pub(super) fn open(home: &Path) -> Result<Connection> {
    let db = Connection::open(home.join("conversations.sqlite3"))?;
    db.execute_batch("PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, info TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, room TEXT NOT NULL REFERENCES rooms(id),sender TEXT NOT NULL,body TEXT NOT NULL,card TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS history ON messages(room,seq);
 CREATE TABLE IF NOT EXISTS pending (id TEXT NOT NULL REFERENCES messages(id),peer TEXT NOT NULL,PRIMARY KEY(id,peer));")?;
    Ok(db)
}
fn room(db: &Connection, id: &str) -> Result<Option<Room>> {
    let data: Option<String> = db
        .query_row("SELECT info FROM rooms WHERE id=?", [id], |row| row.get(0))
        .optional()?;
    Ok(data.map(|s| serde_json::from_str(&s)).transpose()?)
}
fn direct(people: &BTreeMap<String, String>) -> String {
    format!(
        "dm:{}",
        people.keys().cloned().collect::<Vec<_>>().join(":")
    )
}
// Any participant can introduce the same group to a peer who missed its creation.
fn group_id(nonce: &str, title: &str, people: &BTreeMap<String, String>) -> Result<String> {
    let descriptor = serde_json::to_vec(&(nonce, title, people))?;
    Ok(format!("group:{nonce}:{:x}", Sha256::digest(descriptor)))
}
fn device(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
fn copy_entry(src: &Path, dest: &Path, depth: usize) -> Result<u64> {
    ensure!(depth <= 60, "目录层级过深");
    let meta = src.symlink_metadata()?;
    if meta.is_file() {
        ensure!(meta.len() <= 32 * 1024 * 1024 * 1024, "单文件上限为 32 GB");
        return Ok(fs::copy(src, dest)?);
    }
    ensure!(meta.is_dir(), "不能分享链接或特殊文件");
    fs::create_dir(dest)?;
    let mut bytes = 0;
    for item in fs::read_dir(src)? {
        let item = item?;
        let name = item.file_name();
        let name = name.to_str().context("文件名无效")?;
        if name.starts_with('.') {
            continue;
        }
        bytes += copy_entry(&item.path(), &dest.join(files::name(name)?), depth + 1)?;
    }
    Ok(bytes)
}
impl Lan {
    pub(super) fn chat_counts(&self) -> (i64, i64) {
        self.chat
            .lock()
            .unwrap()
            .query_row(
                "SELECT coalesce(sum(unread),0),(SELECT count(*) FROM pending) FROM rooms",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_default()
    }
    fn save_message(&self, sender: &str, m: &Message) -> Result<()> {
        let me = &self.key.id;
        let outgoing = me == sender;
        let r = &m.room;
        ensure!(
            Uuid::parse_str(&m.id).is_ok()
                && m.id.len() == 36
                && m.body.len() <= 16000
                && (!m.body.trim().is_empty() || m.card.is_some()),
            "消息无效或过长"
        );
        ensure!(
            r.people.contains_key(me)
                && r.people.contains_key(sender)
                && r.people.len() >= 2
                && r.people.iter().all(|(k, n)| device(k) && short(n).is_ok()),
            "会话成员无效"
        );
        if let Some(c) = &m.card {
            files::name(&c.name)?;
        }
        let mut db = self.chat.lock().unwrap();
        let tx = db.transaction()?;
        let old = room(&tx, &r.id)?;
        if let Some(old) = old {
            ensure!(
                r.title == old.title
                    && r.people.keys().eq(old.people.keys())
                    && (r.title.is_empty() || r.people == old.people),
                "会话信息不符"
            );
        } else {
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
            tx.execute(
                "INSERT INTO rooms(id,info) VALUES(?,?)",
                params![r.id, serde_json::to_string(r)?],
            )?;
        }
        let row = tx.execute(
            "INSERT OR IGNORE INTO messages(id,room,sender,body,card,created) VALUES(?,?,?,?,?,?)",
            params![
                m.id,
                r.id,
                sender,
                m.body,
                serde_json::to_string(&m.card)?,
                chrono::Utc::now().timestamp_millis()
            ],
        )?;
        if row == 0 {
            let same: bool = tx.query_row(
                "SELECT sender=? AND room=? FROM messages WHERE id=?",
                params![sender, r.id, m.id],
                |v| v.get(0),
            )?;
            ensure!(same && !outgoing, "消息标识冲突");
        } else if outgoing {
            for id in r.people.keys().filter(|id| *id != me) {
                tx.execute(
                    "INSERT INTO pending(id,peer) VALUES(?,?)",
                    params![m.id, id],
                )?;
            }
        } else {
            tx.execute("UPDATE rooms SET unread=unread+1 WHERE id=?", [&r.id])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub(super) fn receive_chat(&self, peer: &str, req: &Value) -> Result<Value> {
        let message: Message = serde_json::from_value(req["message"].clone())?;
        let seen = self
            .peers
            .lock()
            .unwrap()
            .get(peer)
            .is_some_and(|p| p.at.elapsed().as_secs() < TTL);
        let known = self.config.lock().unwrap().contacts.contains_key(peer);
        ensure!(
            peer != self.key.id
                && (seen || known || room(&self.chat.lock().unwrap(), &message.room.id)?.is_some()),
            "请先发现对方设备"
        );
        self.save_message(peer, &message)?;
        Ok(json!({"received":message.id}))
    }
    pub(super) fn flush_chat(&self) -> Result<()> {
        if !self.online() {
            return Ok(());
        }
        let queued = {
            let db = self.chat.lock().unwrap();
            let mut stmt=db.prepare("SELECT p.peer,m.id,r.info,m.body,m.card FROM pending p JOIN messages m ON m.id=p.id JOIN rooms r ON r.id=m.room WHERE m.seq=(SELECT min(m2.seq) FROM pending p2 JOIN messages m2 ON m2.id=p2.id WHERE p2.peer=p.peer AND m2.room=m.room)")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut batches = BTreeMap::<String, Vec<Message>>::new();
        for (peer, id, info, body, card) in queued {
            if self.address(&peer).is_err() {
                continue;
            }
            let m = Message {
                id,
                room: serde_json::from_str(&info)?,
                body,
                card: serde_json::from_str(&card)?,
            };
            batches.entry(peer).or_default().push(m);
        }
        // Only serialize sends to the same device. Never hold the database over I/O.
        thread::scope(|scope| {
            for (peer, messages) in batches {
                if !self.sending.lock().unwrap().insert(peer.clone()) {
                    continue;
                }
                scope.spawn(move || {
                    for m in messages {
                        if let Ok((_, ack)) = self.remote(&peer, json!({"op":"chat","message":m})) {
                            if ack["received"] == m.id {
                                let _ = self.chat.lock().unwrap().execute(
                                    "DELETE FROM pending WHERE id=? AND peer=?",
                                    params![m.id, peer],
                                );
                            }
                        }
                    }
                    self.sending.lock().unwrap().remove(&peer);
                });
            }
        });
        Ok(())
    }
    pub(super) fn chat_action(&self, op: &str, v: &Value, chosen: &[PathBuf]) -> Result<Value> {
        let me = &self.key.id;
        match op {
            "chat_flush" => {
                self.flush_chat()?;
                Ok(Value::Null)
            }
            "chat_rooms" => {
                let db = self.chat.lock().unwrap();
                let mut stmt=db.prepare("SELECT r.info,r.unread,m.body,m.card,m.created FROM rooms r LEFT JOIN messages m ON m.seq=(SELECT max(seq) FROM messages WHERE room=r.id) ORDER BY m.seq DESC")?;
                let mut rows = stmt.query([])?;
                let mut data = vec![];
                while let Some(row) = rows.next()? {
                    let mut item: Value = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
                    item["unread"] = json!(row.get::<_, i64>(1)?);
                    let card = row.get::<_, Option<String>>(3)?;
                    let body = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                    item["last"] = if body.is_empty() {
                        card.map(|s| serde_json::from_str::<Value>(&s))
                            .transpose()?
                            .unwrap_or_default()["name"]
                            .clone()
                    } else {
                        json!(body.chars().take(70).collect::<String>())
                    };
                    item["time"] = json!(row.get::<_, Option<i64>>(4)?);
                    data.push(item)
                }
                Ok(json!(data))
            }
            "chat_create" => {
                let ids: Vec<String> = serde_json::from_value(v["ids"].clone())?;
                let title = short(text(v, "title")?)?;
                let cfg = self.config.lock().unwrap();
                let seen = self.peers.lock().unwrap();
                let mut people = BTreeMap::from([(me.clone(), cfg.name.clone())]);
                for id in ids {
                    ensure!(device(&id) && id != *me, "请选择其他设备");
                    let known = cfg.contacts.get(&id);
                    // Local nicknames are private. Only broadcast the advertised device name.
                    let name = seen
                        .get(&id)
                        .map(|p| p.name.as_str())
                        .or_else(|| known.map(|_| "已保存设备"))
                        .context("请刷新成员后重试")?;
                    people.insert(id, name.into());
                }
                drop(seen);
                drop(cfg);
                ensure!(people.len() >= 2, "请选择成员");
                let dm = title.is_empty();
                ensure!(!dm || people.len() == 2, "请填写群名");
                let id = if dm {
                    direct(&people)
                } else {
                    group_id(&Uuid::new_v4().to_string(), &title, &people)?
                };
                let r = Room {
                    id: id.clone(),
                    title,
                    people,
                };
                if dm {
                    self.chat.lock().unwrap().execute(
                        "INSERT OR IGNORE INTO rooms(id,info) VALUES(?,?)",
                        params![id, serde_json::to_string(&r)?],
                    )?;
                } else {
                    self.save_message(
                        me,
                        &Message {
                            id: Uuid::new_v4().to_string(),
                            room: r,
                            body: "创建了群聊".into(),
                            card: None,
                        },
                    )?;
                }
                Ok(json!(id))
            }
            "chat_files" => {
                let db = self.chat.lock().unwrap();
                let mut stmt=db.prepare("SELECT m.id,m.sender,m.card,m.created,r.info FROM messages m JOIN rooms r ON m.room=r.id WHERE m.card!='null' ORDER BY m.seq DESC")?;
                let mut rows = stmt.query([])?;
                let mut data = Vec::new();
                while let Some(row) = rows.next()? {
                    let room: Room = serde_json::from_str(row.get_ref(4)?.as_str()?)?;
                    let title = if room.title.is_empty() {
                        room.people
                            .iter()
                            .find(|(k, _)| **k != self.key.id)
                            .map(|(_, n)| n.clone())
                            .unwrap_or_default()
                    } else {
                        room.title
                    };
                    data.push(json!({
                        "id":row.get::<_,String>(0)?,
                        "from":row.get::<_,String>(1)?,
                        "file":serde_json::from_str::<Value>(row.get_ref(2)?.as_str()?)?,
                        "time":row.get::<_,i64>(3)?,
                        "title":title
                    }));
                }
                Ok(json!(data))
            }
            "chat_history" => {
                let rid = text(v, "room")?;
                let db = self.chat.lock().unwrap();
                let mut stmt=db.prepare("SELECT seq,id,sender,body,card,created,(SELECT count(*) FROM pending WHERE id=m.id) FROM messages m WHERE room=? AND seq<? AND (?=0 OR card!='null')
                AND instr(lower(body || ' ' || coalesce(json_extract(card,'$.name'),'')),lower(?))>0 ORDER BY seq DESC LIMIT 100")?;
                let mut rows = stmt.query(params![
                    rid,
                    v["before"].as_i64().unwrap_or(i64::MAX),
                    v["files"] == true,
                    v["query"].as_str().unwrap_or("")
                ])?;
                let mut data = vec![];
                while let Some(r) = rows.next()? {
                    data.push(json!({"seq":r.get::<_,i64>(0)?,"id":r.get::<_,String>(1)?,"from":r.get::<_,String>(2)?,"text":r.get::<_,String>(3)?,"file":serde_json::from_str::<Value>(r.get_ref(4)?.as_str()?)?,"time":r.get::<_,i64>(5)?,"pending":r.get::<_,i64>(6)?}));
                }
                if v["before"].is_null() && v["hidden"] != true {
                    db.execute("UPDATE rooms SET unread=0 WHERE unread>0 AND id=?", [rid])?;
                }
                data.reverse();
                Ok(json!(data))
            }
            "chat_send" | "chat_file" | "chat_folder" => {
                let r =
                    room(&self.chat.lock().unwrap(), text(v, "room")?)?.context("请先选择会话")?;
                let id = Uuid::new_v4().to_string();
                let mut m = Message {
                    id: id.clone(),
                    room: r,
                    body: String::new(),
                    card: None,
                };
                if op == "chat_send" {
                    m.body = text(v, "text")?.trim().into();
                    self.save_message(me, &m)?;
                } else {
                    let src = chosen.first().context("请选择文件或目录")?;
                    let name = files::name(
                        src.file_name()
                            .and_then(|s| s.to_str())
                            .context("文件名无效")?,
                    )?;
                    ensure!(
                        !src.is_symlink() && src.is_dir() == (op == "chat_folder"),
                        "文件类型不匹配"
                    );
                    let base = self.home.join(SHARES);
                    files::base(&self.home, SHARES)?;
                    ensure!(
                        !base.canonicalize()?.starts_with(src.canonicalize()?),
                        "不能分享包含会话存储的目录"
                    );
                    let tmp = tempfile::tempdir_in(&base)?;
                    let size = copy_entry(src, &tmp.path().join(name), 0)?;
                    m.card = Some(Card {
                        name: name.into(),
                        folder: src.is_dir(),
                        size,
                    });
                    let dest = base.join(&id);
                    fs::rename(tmp.path(), &dest)?;
                    if let Err(err) = self.save_message(me, &m) {
                        let _ = fs::remove_dir_all(dest);
                        return Err(err);
                    }
                }
                Ok(json!(id))
            }
            _ => bail!("未知会话操作"),
        }
    }
    pub(super) fn chat_dir(&self, peer: &str, path: &[String]) -> Result<Dir> {
        let id = path.get(1).context("附件缺失")?;
        let db = self.chat.lock().unwrap();
        let info:String=db.query_row("SELECT r.info FROM messages m JOIN rooms r ON r.id=m.room WHERE m.id=? AND m.sender=? AND m.card!='null'",params![id,self.key.id],|r|r.get(0)).context("附件不存在")?;
        let r: Room = serde_json::from_str(&info)?;
        ensure!(r.people.contains_key(peer), "无权访问该会话文件");
        files::walk(files::base(&self.home, SHARES)?, &path[1..])
    }
    pub(super) fn serve_chat_file(
        &self,
        ch: &mut Channel,
        op: &str,
        path: &[String],
        req: &Value,
        epoch: usize,
    ) -> Result<()> {
        let dir = self.chat_dir(&ch.peer, path)?;
        if op == "list" {
            return ch.send(files::list(&dir)?);
        }
        ensure!(op == "get", "会话文件为只读");
        let (f, len) = files::get(&dir, text(req, "name")?)?;
        ch.send(json!({"size":len}))?;
        files::send(f, ch, len, |_| {
            ensure!(self.epoch.load(SeqCst) == epoch, "已离线");
            Ok(())
        })
    }
    pub(super) fn open_own(&self, path: &[String], n: &str, folder: bool) -> Result<()> {
        let (root, dir) = if path.first().is_some_and(|s| s == MARKER) {
            (
                self.home
                    .join(SHARES)
                    .join(path.get(1).context("附件缺失")?),
                self.chat_dir(&self.key.id, path)?,
            )
        } else {
            (
                self.home.join(files::SHARE),
                files::walk(files::base(&self.home, files::SHARE)?, path)?,
            )
        };
        if folder {
            files::walk(dir, &[n.into()])?;
        } else {
            files::get(&dir, n)?;
            previewable(n)?;
        }
        let sub = if path.starts_with(&[MARKER.to_string()]) {
            &path[2..]
        } else {
            path
        };
        open::that(sub.iter().fold(root, |p, s| p.join(s)).join(n))?;
        Ok(())
    }
}
pub(super) fn previewable(name: &str) -> Result<()> {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ensure!(
        matches!(
            ext.as_str(),
            "txt"
                | "md"
                | "csv"
                | "pdf"
                | "doc"
                | "docx"
                | "xlsx"
                | "pptx"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "gif"
                | "bmp"
                | "tif"
                | "tiff"
                | "psd"
                | "wav"
                | "mp3"
                | "m4a"
                | "flac"
                | "aac"
                | "mp4"
                | "mkv"
                | "mov"
                | "avi"
                | "webm"
                | "srt"
                | "ass"
        ),
        "此类型请下载后手动打开"
    );
    Ok(())
}
