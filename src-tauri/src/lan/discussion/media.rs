// One selected file or directory per comment. A host owns an immutable copy
// under a generated ID. The wire contains relative path components only.
use super::*;
use cap_std::{ambient_authority, fs::Dir};
pub(crate) const ROOT: &str = "任务讨论";
const MAX: u64 = 32 * 1024 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
struct Part {
    path: Vec<String>,
    size: Option<u64>,
}
fn check(parts: &[Part]) -> Result<Value> {
    ensure!(
        !parts.is_empty() && parts.len() <= 10000,
        "一次最多发送一万项"
    );
    let mut dirs = HashSet::new();
    let mut seen = HashSet::new();
    let mut size = 0u64;
    for (idx, p) in parts.iter().enumerate() {
        ensure!(!p.path.is_empty() && p.path.len() <= 60, "目录层级无效");
        for n in &p.path {
            files::name(n)?;
        }
        ensure!(
            seen.insert(&p.path[..])
                && if idx == 0 {
                    p.path.len() == 1
                } else {
                    dirs.contains(&p.path[..p.path.len() - 1])
                },
            "目录清单无效"
        );
        if let Some(len) = p.size {
            ensure!(len <= MAX - size, "单次评论附件总量上限为 32 GB");
            size += len;
        } else {
            dirs.insert(&p.path[..]);
        }
    }
    ensure!(
        serde_json::to_vec(parts)?.len() < 7 * 1024 * 1024,
        "目录清单过大，请分批发送"
    );
    Ok(
        json!({"name":parts[0].path[0],"folder":parts[0].size.is_none(),"size":size,"time":chrono::Utc::now().timestamp()}),
    )
}
fn scan(dir: &Dir, n: &str, path: &mut Vec<String>, parts: &mut Vec<Part>) -> Result<()> {
    files::name(n)?;
    ensure!(
        path.len() < 60 && parts.len() < 10000,
        "目录过深或超过一万项"
    );
    let meta = dir.symlink_metadata(n)?;
    ensure!(
        meta.is_dir() || meta.is_file(),
        "目录中有链接或特殊文件，无法发送"
    );
    path.push(n.into());
    parts.push(Part {
        path: path.clone(),
        size: meta.is_file().then_some(meta.len()),
    });
    if meta.is_dir() {
        let sub = dir.open_dir(n)?;
        for item in sub.entries()? {
            let name = item?
                .file_name()
                .into_string()
                .map_err(|_| anyhow!("文件名无效"))?;
            if !name.starts_with('.') {
                scan(&sub, &name, path, parts)?
            }
        }
    }
    path.pop();
    Ok(())
}
fn tree(dir: &Dir, name: &str) -> Result<Vec<Part>> {
    let mut parts = vec![];
    scan(dir, name, &mut vec![], &mut parts)?;
    check(&parts)?;
    Ok(parts)
}
fn source(dir: &Dir, p: &Part) -> Result<cap_std::fs::File> {
    let (name, parent) = p.path.split_last().context("附件路径无效")?;
    let (f, len) = files::get(&files::walk(dir.try_clone()?, parent)?, name)?;
    ensure!(Some(len) == p.size, "源文件已变化");
    Ok(f)
}
fn stream(
    dir: &Dir,
    parts: &[Part],
    ch: &mut Channel,
    mut check: impl FnMut() -> Result<()>,
) -> Result<()> {
    for p in parts {
        if let Some(size) = p.size {
            files::send(source(dir, p)?, ch, size, |_| check())?;
        }
    }
    Ok(())
}
fn materialize(
    dest: &Dir,
    parts: &[Part],
    mut ch: Option<&mut Channel>,
    local: Option<&Dir>,
    mut verify: impl FnMut() -> Result<()>,
) -> Result<()> {
    for p in parts {
        verify()?;
        let (name, parent) = p.path.split_last().context("附件路径无效")?;
        let dir = files::walk(dest.try_clone()?, parent)?;
        if let Some(size) = p.size {
            if let Some(wire) = ch.as_deref_mut() {
                files::receive(&dir, name, wire, size, |_| verify())?;
            } else {
                let mut src = source(local.context("缺少源目录")?, p)?;
                let mut f = dir.open_with(
                    name,
                    cap_std::fs::OpenOptions::new().write(true).create_new(true),
                )?;
                ensure!(io::copy(&mut src, &mut f)? == size, "源文件长度已变化");
                f.sync_all()?;
            }
        } else {
            dir.create_dir(name)?;
        }
    }
    Ok(())
}
fn open(path: &Path) -> Result<Dir> {
    Ok(Dir::open_ambient_dir(path, ambient_authority())?)
}
impl Lan {
    // The native drop has already been consumed. Send ordinary comments so
    // older discussion hosts work too. Local paths never travel on the wire.
    pub(super) fn drop_comments(
        &self,
        host: &str,
        v: &Value,
        epoch: usize,
        chosen: &[PathBuf],
    ) -> Result<Value> {
        let tokens = v["tokens"].as_array().context("缺少附件编号")?;
        ensure!(
            !chosen.is_empty() && chosen.len() == tokens.len(),
            "请重新拖放文件或目录"
        );
        let mut last = Value::Null;
        let mut seen = HashSet::new();
        for token in tokens {
            ensure!(
                seen.insert(Uuid::parse_str(token.as_str().context("无效的附件编号")?)?),
                "附件编号重复"
            );
        }
        for (i, path) in chosen.iter().enumerate() {
            let mut item = json!({
                "op":"task_comment_post","task":text(v,"task")?,"pid":text(v,"pid")?,
                "token":tokens[i],"attach":if path.is_dir(){"folder"}else{"file"},
                "text":"","mentions":[],"reply":""
            });
            if i == 0 {
                for field in ["text", "mentions", "reply"] {
                    item[field] = v[field].clone();
                }
            }
            match self.send_comment(host, item, epoch, Some(path)) {
                Ok(sent) => last = sent["id"].clone(),
                Err(err) if i == 0 => return Err(err),
                Err(err) => {
                    let name = path.file_name().unwrap_or_default().to_string_lossy();
                    return Ok(json!({"id":last,"count":i,
                        "error":format!("已发送 {i}/{} 项，从「{name}」起未发送。{err:#}",chosen.len())}));
                }
            }
        }
        Ok(json!({"id":last,"count":chosen.len()}))
    }
    pub(super) fn send_comment(
        &self,
        host: &str,
        mut v: Value,
        epoch: usize,
        chosen: Option<&PathBuf>,
    ) -> Result<Value> {
        v["parts"] = Value::Null;
        if !matches!(v["attach"].as_str(), Some("file" | "folder")) {
            return if host.is_empty() {
                self.receive_comment(None, &v, epoch, None, None)
            } else {
                Ok(self.remote(host, v)?.1)
            };
        }
        let _guard = self
            .outgoing
            .try_lock()
            .map_err(|_| anyhow!("已有文件传输，请稍后发送"))?;
        let path = chosen.context("未选择文件或目录")?;
        let parent = open(path.parent().context("不能发送磁盘根目录")?)?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("文件名无效")?;
        let parts = tree(&parent, name)?;
        ensure!(
            parts[0].size.is_none() == (v["attach"] == "folder"),
            "附件类型不匹配"
        );
        v["parts"] = serde_json::to_value(&parts)?;
        if host.is_empty() {
            return self.receive_comment(None, &v, epoch, None, Some(&parent));
        }
        let (mut ch, ack) = self.remote(host, v)?;
        if ack["duplicate"] == true {
            return Ok(ack);
        }
        ensure!(ack["ready"] == true, "对方无法接收附件");
        stream(&parent, &parts, &mut ch, || {
            ensure!(self.epoch.load(SeqCst) == epoch, "传输中断");
            Ok(())
        })?;
        ch.recv()
    }
    pub(super) fn receive_comment(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
        mut ch: Option<&mut Channel>,
        local: Option<&Dir>,
    ) -> Result<Value> {
        let id = Uuid::new_v4().to_string();
        if v["parts"].is_null() {
            return self.post(peer, v, epoch, true, &id, &Value::Null);
        }
        let parts: Vec<Part> = serde_json::from_value(v["parts"].clone())?;
        let file = check(&parts)?;
        let ready = self.post(peer, v, epoch, false, &id, &file)?;
        if ready["duplicate"] == true {
            return Ok(ready);
        }
        files::base(&self.home, ROOT)?;
        let root = self.home.join(ROOT);
        let temp = tempfile::tempdir_in(&root)?;
        if let Some(wire) = ch.as_deref_mut() {
            wire.send(ready)?;
        }
        materialize(&open(temp.path())?, &parts, ch, local, || {
            ensure!(peer.is_none() || self.epoch.load(SeqCst) == epoch, "已离线");
            Ok(())
        })?;
        let dest = root.join(&id);
        fs::rename(temp.path(), &dest)?;
        // Check membership/permission again after the transfer.
        let result = local_media::register(&self.home, &dest, None)
            .and_then(|_| self.post(peer, v, epoch, true, &id, &file));
        if result.as_ref().map_or(true, |r| r["duplicate"] == true) {
            let _ = fs::remove_dir_all(dest);
        }
        result
    }
    fn comment_dir(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
        listing: bool,
    ) -> Result<Dir> {
        let id = Uuid::parse_str(text(v, "comment")?)?.to_string();
        let file = self.discussion(peer, v, epoch, |tx, _| Ok(one(tx, v, &id)?["file"].clone()))?;
        let root = text(&file, "name")?;
        let path: Vec<String> = serde_json::from_value(v["path"].clone())?;
        ensure!(
            path.first().map_or_else(
                || !listing && v["name"] == root,
                |n| n == root && file["folder"] == true
            ),
            "附件路径不属于本条评论"
        );
        let dir = files::walk(files::base(&self.home, ROOT)?, &[id])?;
        files::walk(dir, &path)
    }
    pub(super) fn list_comment(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
    ) -> Result<Value> {
        files::list(&self.comment_dir(peer, v, epoch, true)?)
    }
    pub(super) fn send_comment_files(
        &self,
        peer: &str,
        v: &Value,
        ch: &mut Channel,
        epoch: usize,
    ) -> Result<()> {
        let dir = self.comment_dir(Some(peer), v, epoch, false)?;
        let parts = tree(&dir, text(v, "name")?)?;
        ch.send(json!({"parts":parts}))?;
        stream(&dir, &parts, ch, || {
            ensure!(self.epoch.load(SeqCst) == epoch, "传输中断");
            Ok(())
        })
    }
    pub(super) fn download_comment(
        &self,
        host: &str,
        mut v: Value,
        epoch: usize,
        dest: Option<&PathBuf>,
        preview: bool,
    ) -> Result<Value> {
        let _guard = self
            .outgoing
            .try_lock()
            .map_err(|_| anyhow!("已有文件传输，请稍后下载"))?;
        let name = files::name(text(&v, "name")?)?.to_owned();
        let root = if preview {
            chat::previewable(&name)?;
            ensure!(v["folder"] == false, "请先打开目录");
            files::base(&self.home, "打开缓存")?;
            let root = self.home.join("打开缓存").join(Uuid::new_v4().to_string());
            fs::create_dir(&root)?;
            root
        } else {
            dest.context("请先选择保存位置")?.clone()
        };
        let folder = open(&root)?;
        ensure!(
            folder
                .symlink_metadata(&name)
                .is_err_and(|e| e.kind() == io::ErrorKind::NotFound),
            "已有同名项目，请更换保存目录"
        );
        let caption = v["caption"].take();
        v["op"] = json!("task_comment_get");
        let (parts, ch, local) = if host.is_empty() {
            let dir = self.comment_dir(None, &v, epoch, false)?;
            (tree(&dir, &name)?, None, Some(dir))
        } else {
            let (wire, reply) = self.remote(host, v.clone())?;
            (
                serde_json::from_value(reply["parts"].clone())?,
                Some(wire),
                None,
            )
        };
        let file = check(&parts)?;
        ensure!(
            file["name"] == name && file["folder"] == v["folder"],
            "返回的附件与所选项目不一致"
        );
        let tmp = tempfile::tempdir_in(&root)?;
        let staging = open(tmp.path())?;
        let mut channel = ch;
        materialize(&staging, &parts, channel.as_mut(), local.as_ref(), || {
            ensure!(
                host.is_empty() || self.epoch.load(SeqCst) == epoch,
                "传输中断"
            );
            Ok(())
        })?;
        if file["folder"] == true {
            folder.create_dir(&name)?;
            let out = folder.open_dir(&name)?;
            let sub = staging.open_dir(&name)?;
            for item in sub.entries()? {
                let n = item?.file_name();
                sub.rename(&n, &out, &n)?;
            }
        } else {
            staging.hard_link(&name, &folder, &name)?;
        }
        if preview {
            drop(staging);
            drop(tmp);
            let scope = json!(["task", host, v["pid"], v["task"]]).to_string();
            let origin = local_media::Origin::new(
                &scope,
                "任务讨论",
                caption.as_str().unwrap_or("任务附件"),
            );
            local_media::register(&self.home, &root, Some(origin))?;
            open::that(root.join(name))?;
        }
        Ok(json!({"ok":true}))
    }
}

pub(crate) fn backup_paths(home: &Path, db: &Value) -> Result<Vec<(PathBuf, bool)>> {
    let mut entries = vec![];
    if db["backupProducts"] == true {
        for row in db["backupComments"].as_array().into_iter().flatten() {
            let item = &row["item"];
            let file = &item["file"];
            if file.is_null() {
                continue;
            }
            let id = Uuid::parse_str(text(item, "id")?)?.to_string();
            let base = Path::new(ROOT).join(id);
            let dir = open(&crate::resolve(home, &base)?)?;
            let parts = tree(&dir, text(file, "name")?)?;
            let found = check(&parts)?;
            ensure!(
                found["folder"] == file["folder"] && found["size"] == file["size"],
                "评论附件与记录不符"
            );
            for p in parts {
                entries.push((
                    base.join(p.path.iter().collect::<PathBuf>()),
                    p.size.is_none(),
                ));
            }
        }
    }
    Ok(entries)
}
