// Only the sender stores a snapshot on post. The host authorizes reads,
// and may keep a copy of a specific subtree after an explicit download.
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
fn binding(host: &str, v: &Value) -> Result<String> {
    let scope = json!([host, text(v, "pid")?, text(v, "task")?]);
    Ok(format!("{:x}", Sha256::digest(scope.to_string())))
}
fn uuid(v: &Value, key: &str) -> Result<String> {
    Ok(Uuid::parse_str(text(v, key)?)?.to_string())
}
fn components(v: &Value, listing: bool) -> Result<Vec<String>> {
    let mut path: Vec<String> = serde_json::from_value(v["path"].clone())?;
    if !listing {
        path.push(text(v, "name")?.to_owned())
    }
    ensure!(!path.is_empty() && path.len() <= 60, "附件路径无效");
    for name in &path {
        files::name(name)?;
    }
    Ok(path)
}
fn parent_path(path: &[String], listing: bool) -> &[String] {
    &path[..path.len() - usize::from(!listing)]
}
enum Route {
    Local(Dir),
    Redirect(Value),
}
enum Fetch {
    Local(Dir),
    Network(Box<Channel>, Value),
    Partial(Value),
}
impl Lan {
    // The native drop has already been consumed. Never send local paths.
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
                self.receive_comment(None, &v, epoch, None)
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
        if host.is_empty() {
            v["parts"] = serde_json::to_value(&parts)?;
            return self.receive_comment(None, &v, epoch, Some(&parent));
        }
        // A distinct operation prevents fallback to an upload on older hosts.
        let offer = Uuid::new_v4().to_string();
        v["op"] = json!("task_comment_share");
        v["offer"] = json!(offer);
        v["file"] = check(&parts)?;
        v["commit"] = json!(false);
        let ack = self
            .remote(host, v.clone())
            .context("请确认主机在线且已升级至支持按需下载的版本")?
            .1;
        if ack["duplicate"] == true {
            return Ok(ack);
        }
        ensure!(ack["ready"] == true, "主机不支持按需下载");
        files::base(&self.home, ROOT)?;
        let root = self.home.join(ROOT);
        let tmp = tempfile::tempdir_in(&root)?;
        let stage = tmp.path().join(binding(host, &v)?);
        fs::create_dir(&stage)?;
        materialize(&open(&stage)?, &parts, None, Some(&parent), || {
            ensure!(self.epoch.load(SeqCst) == epoch, "已离线");
            Ok(())
        })?;
        let dest = root.join(offer);
        fs::rename(tmp.path(), &dest)?;
        if let Err(err) = local_media::register(&self.home, &dest, None) {
            let _ = fs::remove_dir_all(&dest);
            return Err(err);
        }
        v["commit"] = json!(true);
        // If the final acknowledgement is lost the host may already have the card.
        let ack = self.remote(host, v)?.1;
        if ack["duplicate"] == true {
            let _ = fs::remove_dir_all(&dest);
        }
        Ok(ack)
    }
    pub(super) fn share_comment(&self, peer: &str, v: &Value, epoch: usize) -> Result<Value> {
        let f = &v["file"];
        let name = files::name(text(f, "name")?)?;
        let size = f["size"].as_u64().context("附件大小无效")?;
        ensure!(size <= MAX && f["folder"].is_boolean(), "附件信息无效");
        let file = json!({"name":name,"folder":f["folder"],"size":size,"sender":peer,"offer":uuid(v,"offer")?,"time":chrono::Utc::now().timestamp()});
        self.post(
            Some(peer),
            v,
            epoch,
            v["commit"] == true,
            &Uuid::new_v4().to_string(),
            &file,
        )
    }
    pub(super) fn receive_comment(
        &self,
        peer: Option<&str>,
        v: &Value,
        epoch: usize,
        local: Option<&Dir>,
    ) -> Result<Value> {
        let id = Uuid::new_v4().to_string();
        if v["parts"].is_null() {
            return self.post(peer, v, epoch, true, &id, &Value::Null);
        }
        ensure!(peer.is_none(), "请先升级客户端，任务附件不再自动上传");
        let parts: Vec<Part> = serde_json::from_value(v["parts"].clone())?;
        let file = check(&parts)?;
        let ready = self.post(peer, v, epoch, false, &id, &file)?;
        if ready["duplicate"] == true {
            return Ok(ready);
        }
        files::base(&self.home, ROOT)?;
        let root = self.home.join(ROOT);
        let temp = tempfile::tempdir_in(&root)?;
        materialize(&open(temp.path())?, &parts, None, local, || Ok(()))?;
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
    fn route(&self, peer: Option<&str>, v: &Value, epoch: usize, listing: bool) -> Result<Route> {
        let id = uuid(v, "comment")?;
        let file = self.discussion(peer, v, epoch, |tx, _| Ok(one(tx, v, &id)?["file"].clone()))?;
        let path = components(v, listing)?;
        ensure!(
            path[0] == text(&file, "name")?
                && ((!listing && path.len() == 1) || file["folder"] == true),
            "附件路径不属于本条评论"
        );
        if file["sender"].is_null() {
            let root = files::walk(files::base(&self.home, ROOT)?, &[id])?;
            return Ok(Route::Local(files::walk(
                root,
                parent_path(&path, listing),
            )?));
        }
        let mut rows = BTreeMap::new();
        for kept in file["kept"].as_array().into_iter().flatten() {
            let prefix: Vec<String> = serde_json::from_value(kept["path"].clone())?;
            ensure!(
                prefix.last().is_some_and(|n| kept["name"] == *n),
                "保留路径无效"
            );
            if path.starts_with(&prefix) {
                let root = files::walk(files::base(&self.home, ROOT)?, &[uuid(kept, "id")?])?;
                return Ok(Route::Local(files::walk(
                    root,
                    parent_path(&path[prefix.len() - 1..], listing),
                )?));
            }
            if listing && prefix.starts_with(&path) {
                let name = &prefix[path.len()];
                let dir = prefix.len() > path.len() + 1;
                rows.insert(name.clone(),json!({"name":name,"folder":dir||kept["folder"]==true,"size":if dir{0}else{kept["size"].as_u64().unwrap_or(0)},"time":kept["time"]}));
            }
        }
        Ok(Route::Redirect(
            json!({"sender":file["sender"],"offer":file["offer"],"partial":rows.into_values().collect::<Vec<_>>()}),
        ))
    }
    fn keep_media(
        &self,
        v: &Value,
        epoch: usize,
        mut meta: Value,
        temp: tempfile::TempDir,
    ) -> Result<()> {
        let path = components(v, false)?;
        let id = uuid(v, "comment")?;
        let key = if path.len() == 1 {
            id.clone()
        } else {
            Uuid::new_v4().to_string()
        };
        let dest = self.home.join(ROOT).join(&key);
        meta["path"] = json!(path);
        meta["id"] = json!(key);
        fs::rename(temp.path(), &dest)?;
        let result = local_media::register(&self.home, &dest, None).and_then(|_| {
            self.discussion(None, v, epoch, |tx, _| {
                let mut item = one(tx, v, &id)?;
                let file = &mut item["file"];
                ensure!(
                    file["sender"].is_string() && file["name"] == path[0],
                    "附件已变更"
                );
                if path.len() == 1 {
                    ensure!(
                        file["size"] == meta["size"] && file["folder"] == meta["folder"],
                        "附件信息不一致"
                    );
                }
                if file["kept"].is_null() {
                    file["kept"] = json!([])
                }
                let list = file["kept"].as_array_mut().context("副本信息异常")?;
                let mut removed = vec![];
                list.retain(|prev| {
                    if prev["path"]
                        .as_array()
                        .is_some_and(|p| p.starts_with(meta["path"].as_array().unwrap()))
                    {
                        if let Ok(old) = uuid(prev, "id") {
                            removed.push(old)
                        }
                        false
                    } else {
                        true
                    }
                });
                list.push(meta);
                tx.execute(
                    "UPDATE task_comments SET data=? WHERE id=?",
                    params![item.to_string(), id],
                )?;
                Ok(removed)
            })
        });
        match result {
            Ok(old) => {
                for key in old {
                    let _ = fs::remove_dir_all(self.home.join(ROOT).join(key));
                }
                Ok(())
            }
            Err(e) => {
                let _ = fs::remove_dir_all(dest);
                Err(e)
            }
        }
    }
    // The sender asks the authenticated workspace for a fresh authorization
    // for this exact device, task and offer. A forwarded card is insufficient.
    pub(super) fn check_viewer(&self, sender: &str, v: &Value, epoch: usize) -> Result<Value> {
        self.discussion(Some(text(v, "requester")?), v, epoch, |tx, _| {
            let file = &one(tx, v, &uuid(v, "comment")?)?["file"];
            ensure!(
                file["sender"] == sender && file["offer"] == uuid(v, "offer")?,
                "附件不匹配"
            );
            Ok(json!({"allowed":true}))
        })
    }
    fn source_dir(&self, host: &str, v: &Value, listing: bool) -> Result<Dir> {
        let base = files::walk(
            files::base(&self.home, ROOT)?,
            &[uuid(v, "offer")?, binding(host, v)?],
        )?;
        files::walk(base, parent_path(&components(v, listing)?, listing))
    }
    pub(super) fn serve_media(
        &self,
        peer: &str,
        v: &Value,
        ch: &mut Channel,
        epoch: usize,
    ) -> Result<()> {
        let op = text(v, "op")?;
        let listing = matches!(op, "task_comment_files" | "task_source_list");
        let dir = if op.starts_with("task_source_") {
            let host = text(v, "host")?;
            let dir = self.source_dir(host, v, listing)?;
            if host != peer {
                let request = json!({"op":"task_source_check","pid":text(v,"pid")?,"task":text(v,"task")?,"comment":uuid(v,"comment")?,"offer":uuid(v,"offer")?,"requester":peer});
                ensure!(
                    self.remote(host, request)?.1["allowed"] == true,
                    "没有附件访问权限"
                );
            }
            dir
        } else {
            match self.route(Some(peer), v, epoch, listing)? {
                Route::Local(dir) => dir,
                Route::Redirect(card) => return ch.send(card),
            }
        };
        if listing {
            return ch.send(files::list(&dir)?);
        }
        let parts = tree(&dir, text(v, "name")?)?;
        ch.send(json!({"parts":parts}))?;
        stream(&dir, &parts, ch, || {
            ensure!(self.epoch.load(SeqCst) == epoch, "传输中断");
            Ok(())
        })
    }
    fn fetch_media(&self, host: &str, v: &Value, epoch: usize, listing: bool) -> Result<Fetch> {
        let card = if host.is_empty() {
            match self.route(None, v, epoch, listing)? {
                Route::Local(dir) => return Ok(Fetch::Local(dir)),
                Route::Redirect(card) => card,
            }
        } else {
            let (wire, reply) = self.remote(host, v.clone())?;
            if reply["sender"].is_null() {
                return Ok(Fetch::Network(Box::new(wire), reply));
            }
            reply
        };
        let host = if host.is_empty() { &self.key.id } else { host };
        let sender = text(&card, "sender")?;
        let req = json!({"op":if listing{"task_source_list"}else{"task_source_get"},"host":host,"offer":uuid(&card,"offer")?,"pid":text(v,"pid")?,"task":text(v,"task")?,"comment":uuid(v,"comment")?,"name":v["name"],"path":v["path"]});
        if sender == self.key.id {
            return Ok(Fetch::Local(self.source_dir(host, &req, listing)?));
        }
        match self.remote(sender, req) {
            Ok((wire, reply)) => Ok(Fetch::Network(Box::new(wire), reply)),
            Err(_) if listing && card["partial"].as_array().is_some_and(|a| !a.is_empty()) => Ok(
                Fetch::Partial(json!({"rows":card["partial"],"source":"主机已下载部分"})),
            ),
            Err(e) => Err(e.context("无法直连分享者，主机尚未下载此项，请确认双方在线及附件权限")),
        }
    }
    pub(super) fn list_comment(&self, host: &str, v: &Value, epoch: usize) -> Result<Value> {
        match self.fetch_media(host, v, epoch, true)? {
            Fetch::Local(dir) => files::list(&dir),
            Fetch::Network(_, rows) | Fetch::Partial(rows) => Ok(rows),
        }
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
        let (parts, ch, local) = match self.fetch_media(host, &v, epoch, false)? {
            Fetch::Local(dir) => (tree(&dir, &name)?, None, Some(dir)),
            Fetch::Network(wire, reply) => (
                serde_json::from_value(reply["parts"].clone())?,
                Some(wire),
                None,
            ),
            Fetch::Partial(_) => bail!("分享者离线，无法下载完整目录"),
        };
        let keep = host.is_empty() && !preview && ch.is_some();
        let file = check(&parts)?;
        ensure!(
            file["name"] == name && file["folder"] == v["folder"],
            "返回的附件与所选项目不一致"
        );
        let tmp = tempfile::tempdir_in(&root)?;
        let staging = open(tmp.path())?;
        let mut channel = ch;
        materialize(
            &staging,
            &parts,
            channel.as_deref_mut(),
            local.as_ref(),
            || {
                ensure!(
                    local.is_some() || self.epoch.load(SeqCst) == epoch,
                    "传输中断"
                );
                Ok(())
            },
        )?;
        // Stage an independent managed copy. Never relay the user's editable export.
        let pending = if keep {
            files::base(&self.home, ROOT)?;
            let temp = tempfile::tempdir_in(self.home.join(ROOT))?;
            materialize(&open(temp.path())?, &parts, None, Some(&staging), || Ok(()))?;
            Some(temp)
        } else {
            None
        };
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
        if let Some(temp) = pending {
            self.keep_media(&v, epoch, file, temp)
                .context("已下载，主机保留副本失败")?;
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
            let owned = if file["sender"].is_null() {
                vec![(uuid(item, "id")?, file)]
            } else {
                file["kept"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|f| Ok((uuid(f, "id")?, f)))
                    .collect::<Result<Vec<_>>>()?
            };
            for (id, file) in owned {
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
    }
    Ok(entries)
}
