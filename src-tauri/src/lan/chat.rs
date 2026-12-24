use super::*;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use cap_std::fs::Dir;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;
mod delivery;
mod replicas;
mod replies;
mod uploads;
pub(super) use uploads::Upload;
#[derive(Clone, Serialize, Deserialize, Default)]
struct Proof {
    public: String,
    signature: String,
    time: i64,
    mentions: Vec<String>,
    ding: bool,
}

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
    #[serde(default)]
    proof: Option<Proof>,
}
pub(super) fn open(home: &Path) -> Result<Connection> {
    let db = Connection::open(home.join("conversations.sqlite3"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
 CREATE TABLE IF NOT EXISTS task_inbox(seq INTEGER PRIMARY KEY,host TEXT NOT NULL,event TEXT NOT NULL,card TEXT NOT NULL,unread INTEGER NOT NULL DEFAULT 1,UNIQUE(host,event));
 CREATE INDEX IF NOT EXISTS task_unread ON task_inbox(seq) WHERE unread=1;
 CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, info TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, room TEXT NOT NULL REFERENCES rooms(id),sender TEXT NOT NULL,body TEXT NOT NULL,card TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS history ON messages(room,seq);
 CREATE TABLE IF NOT EXISTS pending (id TEXT NOT NULL REFERENCES messages(id),peer TEXT NOT NULL,PRIMARY KEY(id,peer));
 CREATE INDEX IF NOT EXISTS queue_by_peer ON pending(peer);
 CREATE INDEX IF NOT EXISTS by_time ON messages(room,created,seq);
 CREATE INDEX IF NOT EXISTS only_files ON messages(seq) WHERE card!='null';
 CREATE TABLE IF NOT EXISTS signed(seq INTEGER PRIMARY KEY REFERENCES messages(seq),proof TEXT NOT NULL,via TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS feed(room TEXT PRIMARY KEY REFERENCES rooms(id),head INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS cursors(peer TEXT NOT NULL,room TEXT NOT NULL REFERENCES rooms(id),seen INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(peer,room));
 CREATE TABLE IF NOT EXISTS alerts(seq INTEGER PRIMARY KEY REFERENCES messages(seq),room TEXT NOT NULL,priority INTEGER NOT NULL,unread INTEGER NOT NULL,waiting INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS alert_room ON alerts(room,seq) WHERE unread=1 OR waiting=1;
 CREATE INDEX IF NOT EXISTS new_alerts ON alerts(priority,seq) WHERE unread=1;
 CREATE INDEX IF NOT EXISTS incoming_alerts ON alerts(seq) WHERE unread=1;
 CREATE TABLE IF NOT EXISTS receipts(id TEXT NOT NULL REFERENCES messages(id),peer TEXT NOT NULL,queued INTEGER NOT NULL,PRIMARY KEY(id,peer));
 CREATE TABLE IF NOT EXISTS replicas(id TEXT NOT NULL REFERENCES messages(id),path TEXT NOT NULL,seal TEXT NOT NULL,listing TEXT,blob TEXT,PRIMARY KEY(id,path));
 CREATE INDEX IF NOT EXISTS send_receipts ON receipts(peer) WHERE queued=1;")?;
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
    pub(super) fn chat_action(&self, op: &str, v: &Value, chosen: &[PathBuf]) -> Result<Value> {
        let me = &self.key.id;
        match op {
            "chat_task_inbox" | "chat_task_read" => self.task_inbox(op, v),
            "chat_confirm" => self.confirm(text(v, "id")?),
            "chat_paste" => self.paste(v, chosen),
            "chat_drop" => {
                ensure!(!chosen.is_empty(), "未读取到拖放文件");
                self.paste(v, chosen)
            }
            s if s.starts_with("chat_upload_") => self.upload_chat(s, v),
            "chat_flush" => {
                self.flush_chat()?;
                Ok(Value::Null)
            }
            "chat_rooms" => {
                let db = self.chat.lock().unwrap();
                let mut stmt=db.prepare("SELECT r.info,r.unread,substr(m.body,1,170),m.card,m.created,
                (SELECT max(priority) FROM alerts a WHERE a.room=r.id AND (unread=1 OR waiting=1)) FROM rooms r
                LEFT JOIN messages m ON m.seq=(SELECT seq FROM messages WHERE room=r.id ORDER BY created DESC,seq DESC LIMIT 1) ORDER BY m.created DESC,m.seq DESC")?;
                let mut rows = stmt.query([])?;
                let mut data = vec![];
                while let Some(row) = rows.next()? {
                    let mut item: Value = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
                    item["priority"] = json!(row.get::<_, Option<u8>>(5)?);
                    item["unread"] = json!(row.get::<_, i64>(1)?);
                    let card = row.get::<_, Option<String>>(3)?;
                    let body = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                    item["last"] = if replies::split(&body).0.is_empty() {
                        card.map(|s| serde_json::from_str::<Value>(&s))
                            .transpose()?
                            .unwrap_or_default()["name"]
                            .clone()
                    } else {
                        json!(replies::split(&body)
                            .0
                            .chars()
                            .take(170)
                            .collect::<String>())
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
                    self.originate(
                        v,
                        Message {
                            id: Uuid::new_v4().to_string(),
                            room: r,
                            body: "创建了群聊".into(),
                            card: None,
                            proof: None,
                        },
                    )?;
                }
                Ok(json!(id))
            }
            "chat_files" => {
                let db = self.chat.lock().unwrap();
                let mut stmt=db.prepare("SELECT m.id,m.sender,m.card,m.created,r.info,m.seq FROM messages m JOIN rooms r ON m.room=r.id WHERE m.card!='null' AND m.seq<?1 AND (?2='' OR instr(lower(json_extract(m.card,'$.name')||' '||r.info),lower(?2))>0) ORDER BY m.seq DESC LIMIT 60")?;
                let mut rows = stmt.query(params![
                    v["before"].as_i64().unwrap_or(i64::MAX),
                    v["query"].as_str().unwrap_or("")
                ])?;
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
                        "seq":row.get::<_,i64>(5)?, "title":title
                    }));
                }
                Ok(json!(data))
            }
            "chat_history" => {
                let rid = text(v, "room")?;
                let mut db = self.chat.lock().unwrap();
                let before = v["before"].as_i64().unwrap_or(i64::MAX);
                let time: i64 = db
                    .query_row(
                        "SELECT created FROM messages WHERE seq=? AND room=?",
                        params![before, rid],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(i64::MAX);
                let mut data = vec![];
                {
                    let target = v["target"].as_str();
                    let filter = if target.is_some() { "AND m.id=?7" } else { "" };
                    let sql=format!("SELECT m.seq,m.id,m.sender,m.body,m.card,m.created,
                     (SELECT count(*) FROM pending WHERE id=m.id),s.proof,a.waiting,
                     (SELECT count(*) FROM receipts WHERE id=m.id AND queued=0),s.via
                     FROM messages m LEFT JOIN signed s ON s.seq=m.seq LEFT JOIN alerts a ON a.seq=m.seq
                     WHERE m.room=?1 {filter} AND (m.created,m.seq)<(?2,?3) AND (?4=0 OR m.card!='null')
                     AND (?5='' OR instr(lower(m.body||' '||coalesce(json_extract(m.card,'$.name'),'')),lower(?5))>0)
                     AND (?6=0 OR a.waiting=1) ORDER BY m.created DESC,m.seq DESC LIMIT 100");
                    let mut stmt = db.prepare_cached(&sql)?;
                    let args = params![
                        rid,
                        time,
                        before,
                        v["files"] == true,
                        v["query"].as_str().unwrap_or(""),
                        v["waiting"] == true
                    ];
                    let mut bound = args.to_vec();
                    if let Some(ref id) = target {
                        bound.push(id);
                    }
                    let mut rows = stmt.query(bound.as_slice())?;
                    while let Some(r) = rows.next()? {
                        let p = r
                            .get::<_, Option<String>>(7)?
                            .map(|s| serde_json::from_str::<Proof>(&s))
                            .transpose()?
                            .unwrap_or_default();
                        let author = r.get::<_, String>(2)?;
                        let relay = r.get::<_, Option<String>>(10)?.filter(|s| s != &author);
                        let (body, reference) = replies::split(r.get_ref(3)?.as_str()?);
                        let quote = reference
                            .map(|id| replies::quote(&db, rid, id))
                            .transpose()?;
                        data.push(json!({"seq":r.get::<_,i64>(0)?,"id":r.get::<_,String>(1)?,"from":author,"text":body,"quote":quote,"file":serde_json::from_str::<Value>(r.get_ref(4)?.as_str()?)?,"time":r.get::<_,i64>(5)?,"pending":r.get::<_,i64>(6)?,"ding":p.ding,"mentions":p.mentions,"waiting":r.get::<_,Option<bool>>(8)?.unwrap_or(false),"confirmed":r.get::<_,i64>(9)?,"relay":relay}));
                    }
                }
                if v["target"].is_null()
                    && v["before"].is_null()
                    && v["hidden"] != true
                    && v["waiting"] != true
                {
                    let tx = db.transaction()?;
                    if tx.execute("UPDATE rooms SET unread=0 WHERE unread>0 AND id=?", [rid])? > 0 {
                        tx.execute(
                            "UPDATE alerts SET unread=0 WHERE room=? AND unread=1",
                            [rid],
                        )?;
                        self.chat_revision.fetch_add(1, SeqCst);
                    }
                    tx.commit()?;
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
                    proof: None,
                };
                if op == "chat_send" {
                    m.body = text(v, "text")?.trim().into();
                    self.originate(v, m)?;
                } else {
                    let _copy = self
                        .outgoing
                        .try_lock()
                        .map_err(|_| anyhow!("正在复制文件，请稍后再试"))?;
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
                    if let Err(err) = local_media::register(&self.home, &dest, None)
                        .and_then(|_| self.originate(v, m))
                    {
                        let _ = fs::remove_dir_all(dest);
                        return Err(err);
                    }
                }
                Ok(json!(id))
            }
            _ => bail!("未知会话操作"),
        }
    }
    fn file_room(&self, message: &str, sender: &str) -> Result<Room> {
        let raw:String=self.chat.lock().unwrap().query_row(
            "SELECT r.info FROM messages m JOIN rooms r ON r.id=m.room WHERE m.id=? AND m.sender=? AND m.card!='null'",
            params![message,sender],|r|r.get(0)).context("附件不存在")?;
        Ok(serde_json::from_str(&raw)?)
    }
    pub(super) fn cache_room(&self, message: &str, sender: &str) -> Result<local_media::Origin> {
        let r = self.file_room(message, sender)?;
        let (kind, title) = if r.title.is_empty() {
            ("私聊", r.people.get(sender).map_or("成员", String::as_str))
        } else {
            ("群聊", r.title.as_str())
        };
        Ok(local_media::Origin::new(&r.id, kind, title))
    }
    pub(super) fn chat_dir(&self, peer: &str, path: &[String]) -> Result<Dir> {
        let id = path.get(1).context("附件缺失")?;
        let r = self.file_room(id, &self.key.id)?;
        ensure!(r.people.contains_key(peer), "无权访问该会话文件");
        files::walk(files::base(&self.home, SHARES)?, &path[1..])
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
