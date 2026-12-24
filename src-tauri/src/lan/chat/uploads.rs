use super::*;
use clipboard_rs::{Clipboard, ClipboardContext};

pub(crate) struct Upload {
    token: String,
    room: String,
    file: fs::File,
    tmp: tempfile::TempDir,
    name: String,
    size: u64,
    written: u64,
    at: Instant,
}
impl Lan {
    // Path-based paste reads the system file list here. Web content cannot pass a local path.
    pub(super) fn paste(&self, v: &Value, chosen: &[PathBuf]) -> Result<Value> {
        let paths = if chosen.is_empty() {
            ClipboardContext::new()
                .and_then(|ctx| ctx.get_files())
                .unwrap_or_default()
                .into_iter()
                .map(PathBuf::from)
                .collect::<Vec<_>>()
        } else {
            chosen.to_vec()
        };
        if paths.is_empty() {
            return Ok(json!({"count":0}));
        }
        let mut sent = 0;
        for path in paths {
            let op = if path.is_dir() {
                "chat_folder"
            } else {
                "chat_file"
            };
            self.chat_action(op, v, &[path])
                .with_context(|| format!("已分享 {sent} 项，后续文件复制失败"))?;
            sent += 1;
        }
        Ok(json!({"count":sent}))
    }
    // Browsers also expose virtual files (screenshots, blobs) without a filesystem path.
    // Stage one bounded chunk at a time; incomplete files never become messages.
    pub(super) fn upload_chat(&self, op: &str, v: &Value) -> Result<Value> {
        let rid = text(v, "room")?;
        let mut state = self.chat_upload.lock().unwrap();
        if op == "chat_upload_begin" {
            ensure!(
                state
                    .as_ref()
                    .is_none_or(|u| u.at.elapsed().as_secs() > 120),
                "已有文件正在粘贴"
            );
            ensure!(
                room(&self.chat.lock().unwrap(), rid)?.is_some(),
                "会话不存在"
            );
            let size = v["size"].as_u64().context("大小无效")?;
            ensure!(size <= 32 * 1024 * 1024 * 1024, "单文件上限为 32 GB");
            let name = files::name(text(v, "name")?)?.to_owned();
            files::base(&self.home, SHARES)?;
            let tmp = tempfile::tempdir_in(self.home.join(SHARES))?;
            let file = fs::File::create_new(tmp.path().join(&name))?;
            let token = Uuid::new_v4().to_string();
            *state = Some(Upload {
                token: token.clone(),
                room: rid.into(),
                file,
                tmp,
                name,
                size,
                written: 0,
                at: Instant::now(),
            });
            return Ok(json!(token));
        }
        let u = state.as_mut().context("没有待粘贴文件")?;
        ensure!(
            u.room == rid && text(v, "token")? == u.token,
            "粘贴任务已变化"
        );
        if op == "chat_upload_cancel" {
            state.take();
            return Ok(Value::Null);
        }
        if op == "chat_upload_chunk" {
            let part = text(v, "data")?;
            ensure!(
                part.len() <= 512 * 1024 && v["offset"] == u.written,
                "文件分片不连续"
            );
            let data = B64.decode(part)?;
            ensure!(
                u.written + data.len() as u64 <= u.size,
                "粘贴文件超过声明长度"
            );
            u.file.write_all(&data)?;
            u.written += data.len() as u64;
            u.at = Instant::now();
            return Ok(json!(u.written));
        }
        ensure!(
            op == "chat_upload_finish" && u.size == u.written,
            "文件未完整接收"
        );
        let u = state.take().unwrap();
        drop(state);
        drop(u.file);
        let r = room(&self.chat.lock().unwrap(), rid)?.context("会话不存在")?;
        let dest = self.home.join(SHARES).join(&u.token);
        fs::rename(u.tmp.path(), &dest)?;
        let m = Message {
            id: u.token.clone(),
            room: r,
            body: String::new(),
            card: Some(Card {
                name: u.name,
                folder: false,
                size: u.size,
            }),
            proof: None,
        };
        if let Err(e) =
            local_media::register(&self.home, &dest, None).and_then(|_| self.originate(v, m))
        {
            let _ = fs::remove_dir_all(dest);
            return Err(e);
        }
        Ok(json!(u.token))
    }
}
