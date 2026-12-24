use super::*;
use cap_std::{ambient_authority, fs::Dir};
use clipboard_rs::{Clipboard, ClipboardContext};
fn path(v: &Value) -> Result<Vec<String>> {
    Ok(serde_json::from_value(v["path"].clone())?)
}
impl Lan {
    pub(super) fn remember_route(&self, id: &str) {
        let mut known = self.routes.lock().unwrap();
        if known.len() >= 512 {
            known.clear();
        }
        known.insert(id.into());
    }
    fn connect(&self, ip: Ipv4Addr, expected: Option<&str>) -> Result<Channel> {
        ensure!(self.online() && local(ip), "请先上线并使用局域网 IPv4 地址");
        #[cfg(test)]
        let port = expected
            .and_then(|id| self.test_routes.lock().unwrap().get(id).copied())
            .unwrap_or_else(|| self.test_port.load(SeqCst) as u16);
        #[cfg(not(test))]
        let port = PORT;
        let addr = SocketAddr::from((ip, port));
        let dial = |route: Option<&str>| -> Result<Channel> {
            let mut tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(4))
                .context("连接失败，请确认对方在线并允许局域网访问")?;
            if let Some(target) = route {
                ensure!(target.len() == 64 && target.bytes().all(|b| b.is_ascii_hexdigit()));
                tcp.set_write_timeout(Some(Duration::from_secs(4)))?;
                tcp.write_all(&[hub::ROUTE])?;
                tcp.write_all(target.as_bytes())?;
            }
            Channel::start(tcp, &self.key, true)
        };
        let known = expected.filter(|id| self.routes.lock().unwrap().contains(*id));
        let mut ch = dial(known)?;
        // An invitation may arrive before discovery. Never send application
        // data until the selected endpoint authenticates as the expected ID.
        if let Some(target) = expected.filter(|id| known.is_none() && *id != ch.peer) {
            drop(ch);
            ch = dial(Some(target))?;
            if ch.peer == target {
                self.remember_route(target);
            }
        }
        ensure!(!self.hub.local_id(&ch.peer), "无法连接到自己");
        ensure!(
            expected.is_none_or(|s| s == ch.peer),
            "设备标识已变化，请重新核对"
        );
        Ok(ch)
    }
    pub(super) fn address(&self, id: &str) -> Result<Ipv4Addr> {
        self.peers
            .lock()
            .unwrap()
            .get(id)
            .filter(|s| s.at.elapsed().as_secs() < TTL)
            .map(|s| s.ip)
            .context("对方已离线，请重新连接")
    }
    pub(super) fn remote(&self, id: &str, req: Value) -> Result<(Channel, Value)> {
        let mut ch = self.connect(self.address(id)?, Some(id))?;
        ch.send(req)?;
        let result = ch.recv()?;
        Ok((ch, result))
    }
    pub(super) fn hello(&self, ip: Ipv4Addr, expected: Option<&str>) -> Result<Value> {
        let mut ch = self.connect(ip, expected)?;
        ch.send(
            json!({"op":"hello","chat":2,"taskAlerts":1,"comments":1,"sender":self.config.lock().unwrap().name}),
        )?;
        let mut response = ch.recv()?;
        self.remember(ip, &ch.peer, text(&response, "name")?)?;
        if let Some(s) = self.peers.lock().unwrap().get_mut(&ch.peer) {
            s.modern = response["chat"] == 2;
            s.task_alerts = response["taskAlerts"] == 1;
            s.comments = response["comments"] == 1;
        }
        if response["tasks"] == true {
            self.access.lock().unwrap().remember_host(
                &ch.peer,
                ip,
                &short(
                    response["studio"]
                        .as_str()
                        .unwrap_or(text(&response, "name")?),
                )?,
            )?;
        }
        response["id"] = json!(ch.peer);
        Ok(response)
    }
    pub(super) fn progress(&self, epoch: usize, n: &str, bytes: u64, size: u64) -> Result<()> {
        ensure!(self.epoch.load(SeqCst) == epoch, "已离线，传输中断");
        *self.progress.lock().unwrap() = json!({"name":n,"bytes":bytes,"size":size});
        Ok(())
    }
    fn upload(
        &self,
        id: &str,
        folder: &[String],
        local: &Path,
        direct: bool,
        epoch: usize,
    ) -> Result<usize> {
        ensure!(
            folder.len() < 64 && !local.is_symlink() && local.is_absolute(),
            "不支持链接或过深目录"
        );
        let n = files::name(
            local
                .file_name()
                .and_then(|s| s.to_str())
                .context("无法识别文件名")?,
        )?;
        self.progress(epoch, n, 0, 0)?;
        if local.is_dir() {
            ensure!(!direct, "直接发送请选择普通文件，目录请粘贴到共享空间");
            self.remote(id, json!({"op":"mkdir","path":folder,"name":n}))?;
            let mut sub = folder.to_vec();
            sub.push(n.into());
            let mut count = 1;
            for entry in fs::read_dir(local)? {
                let entry = entry?;
                if entry.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                count += self.upload(id, &sub, &entry.path(), false, epoch)?;
            }
            return Ok(count);
        }
        ensure!(local.is_file(), "不支持此文件");
        let file = File::open(local)?;
        let len = file.metadata()?.len();
        ensure!(len <= 32 * 1024 * 1024 * 1024, "单文件上限为 32 GB");
        let op = if direct { "send" } else { "put" };
        let (mut ch, reply) =
            self.remote(id, json!({"op":op,"path":folder,"name":n,"size":len}))?;
        ensure!(reply["ready"] == true, "对方无法接收");
        files::send(file, &mut ch, len, |bytes| {
            self.progress(epoch, n, bytes, len)
        })?;
        ensure!(ch.recv()?["ok"] == true, "对方未确认接收");
        Ok(1)
    }
    fn download(
        &self,
        id: &str,
        folder: &[String],
        dest: &Dir,
        n: &str,
        is_dir: bool,
        epoch: usize,
    ) -> Result<()> {
        files::name(n)?;
        self.progress(epoch, n, 0, 0)?;
        ensure!(folder.len() <= 64, "目录层级过深");
        if is_dir {
            let mut sub = folder.to_vec();
            sub.push(n.into());
            let (_, v) = self.remote(id, json!({"op":"list","path":sub}))?;
            dest.create_dir(n).context("无法创建目录，请检查是否重名")?;
            let target = dest.open_dir(n)?;
            for row in v["rows"].as_array().context("目录数据无效")? {
                self.download(
                    id,
                    &sub,
                    &target,
                    text(row, "name")?,
                    row["folder"] == true,
                    epoch,
                )?;
            }
            Ok(())
        } else {
            let (mut ch, reply) = self.remote(id, json!({"op":"get","path":folder,"name":n}))?;
            let len = reply["size"].as_u64().context("文件长度异常")?;
            files::receive(dest, n, &mut ch, len, |bytes| {
                self.progress(epoch, n, bytes, len)
            })
            .map(|_| ())
        }
    }
    pub fn action(self: &Arc<Self>, op: &str, v: Value, chosen: Vec<PathBuf>) -> Result<Value> {
        let id = v["id"].as_str().unwrap_or("");
        match op {
            "status" => return Ok(self.status()),
            "task_comments"
            | "task_comment_drop"
            | "task_comment_post"
            | "task_comment_files"
            | "task_comment_download"
            | "task_comment_preview" => return self.discussion_action(op, v, &chosen),
            "task_submit" => return self.send_delivery(&v, &chosen),
            "task_reveal" => return self.reveal_delivery(&v),
            op if op.starts_with("chat_") => return self.chat_action(op, &v, &chosen),
            "list_own" => {
                return files::list(&files::walk(
                    files::base(&self.home, files::SHARE)?,
                    &path(&v)?,
                )?)
            }
            "open_own" => self.open_own(
                &path(&v)?,
                files::name(text(&v, "name")?)?,
                v["folder"] == true,
            )?,

            "discover" => self.discover()?,
            "my_shares" | "share_rule" => return self.sharing_action(op, &v),
            "add_members" | "issue" | "invites" | "revoke" | "set_rights" | "member_rights"
            | "batch_rights" | "batch_members" | "member_projects" => {
                return self.invite_action(op, &v)
            }
            "dismiss" => self.access.lock().unwrap().pending = None,
            "join" => {
                let (host, ip, token) = invite::parse(text(&v, "link")?)?;
                ensure!(!self.hub.local_id(host), "不能加入自己创建的项目");
                let name = self.config.lock().unwrap().name.clone();
                if !self.online() {
                    self.profile(&name, true)?;
                }
                let ip = self.address(host).unwrap_or(ip);
                let mut ch = self.connect(ip, Some(host))?;
                ch.send(json!({"op":"join","sender":name,"token":token}))?;
                let mut result = ch.recv()?;
                let host_name = short(text(&result, "name")?)?;
                self.remember(ip, host, &host_name)?;
                let mut access = self.access.lock().unwrap();
                access.remember_host(
                    host,
                    ip,
                    &short(result["studio"].as_str().unwrap_or(&host_name))?,
                )?;
                access.pending = None;
                result["id"] = json!(host);
                return Ok(result);
            }
            "resume" => {
                let ip = self
                    .access
                    .lock()
                    .unwrap()
                    .hosts
                    .get(id)
                    .context("项目创建人不存在")?
                    .ip
                    .parse::<Ipv4Addr>()?;
                return self.hello(self.address(id).unwrap_or(ip), Some(id));
            }
            "profile" => self.profile(text(&v, "name")?, v["online"] == true)?,
            "probe" => return self.hello(text(&v, "ip")?.trim().parse()?, None),
            "hello" => return self.hello(self.address(id)?, Some(id)),
            "link_member" => {
                let mid = text(&v, "member")?;
                ensure!(
                    id.len() == 64
                        && id.bytes().all(|b| b.is_ascii_hexdigit())
                        && !self.hub.local_id(id),
                    "请选择其他设备"
                );
                // A previously verified contact can be selected while offline.
                // New discoveries must prove device identity before association.
                if !self.config.lock().unwrap().contacts.contains_key(id) {
                    self.hello(self.address(id)?, Some(id))?;
                }
                let store = self.store.lock().unwrap();
                let db = store.load()?.db;
                let mut access = self.access.lock().unwrap();
                let members = db["members"].as_array().context("成员列表不可用")?;
                ensure!(
                    members.iter().any(|m| m["id"] == mid),
                    "成员已变化，请刷新后重试"
                );
                let mut cfg = self.config.lock().unwrap();
                let mut row = cfg.contacts.get(id).cloned().unwrap_or_else(|| Contact {
                    id: id.into(),
                    alias: String::new(),
                    member: String::new(),
                    inbox: false,
                    access: 0,
                });
                ensure!(
                    row.member.is_empty()
                        || row.member == mid
                        || !members.iter().any(|m| m["id"] == row.member),
                    "该设备已关联其他成员，请刷新后重试"
                );
                access.reconcile_invites(id, mid)?;
                row.member = mid.into();
                cfg.save(row)?;
                access.prune_rules(&cfg)?;
            }
            "grant" => {
                let mut row: Contact = serde_json::from_value(v.clone())?;
                ensure!(
                    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()),
                    "设备标识无效"
                );
                row.alias = short(&row.alias)?;
                ensure!((0..=2).contains(&row.access), "共享权限无效");
                let known = self.config.lock().unwrap().contacts.get(id).cloned();
                if known.as_ref().is_none_or(|old| {
                    row.access > old.access
                        || (row.inbox && !old.inbox)
                        || (!row.member.is_empty() && row.member != old.member)
                }) {
                    self.hello(self.address(id)?, Some(id))?;
                }
                if !row.member.is_empty() {
                    let db = self.store.lock().unwrap().load()?.db;
                    ensure!(
                        db["members"]
                            .as_array()
                            .is_some_and(|m| m.iter().any(|x| x["id"] == row.member)),
                        "请关联正式工作室中存在的成员"
                    );
                }
                let mut access = self.access.lock().unwrap();
                if v["revokeAll"] == true {
                    access.revoke_device(id)?;
                }
                let mut cfg = self.config.lock().unwrap();
                if !row.member.is_empty()
                    && cfg.contacts.get(id).is_none_or(|c| c.member != row.member)
                {
                    access.reconcile_invites(id, &row.member)?;
                }
                cfg.save(row)?;
                access.prune_rules(&cfg)?;
            }
            "open" => {
                let folder = match v["folder"].as_str() {
                    Some("share") => files::SHARE,
                    Some("inbox") => files::INBOX,
                    Some("trash") => files::TRASH,
                    _ => bail!("位置无效"),
                };
                files::base(&self.home, folder)?;
                open::that(self.home.join(folder))?;
            }
            "list" if v["path"][0] == chat::MARKER => {
                return self.attachment_list(id, &path(&v)?);
            }
            "shared_view" | "shared_save" | "shared_export" | "tasks" | "report" | "list"
            | "mkdir" | "rename" | "trash" => {
                let mut req = v.clone();
                req["op"] = json!(op);
                return Ok(self.remote(id, req)?.1);
            }
            "send" | "put" | "paste" | "drop" | "download" | "copy" | "preview" => {
                let epoch = self.epoch.load(SeqCst);
                let folder = path(&v)?;
                let _transfer = self
                    .outgoing
                    .try_lock()
                    .map_err(|_| anyhow!("已有文件操作，稍后再试"))?;
                let result = (|| -> Result<Value> {
                    if matches!(op, "download" | "copy" | "preview") {
                        if op == "preview" {
                            ensure!(v["folder"] != true, "请选择普通文件");
                            chat::previewable(text(&v, "name")?)?;
                        }
                        let root = if op != "download" {
                            let root = self
                                .home
                                .join(if op == "preview" {
                                    "打开缓存"
                                } else {
                                    "局域网复制"
                                })
                                .join(Uuid::new_v4().to_string());
                            fs::create_dir_all(&root)?;
                            root
                        } else {
                            chosen.first().context("请选择目录")?.clone()
                        };
                        let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
                        let n = files::name(text(&v, "name")?)?;
                        let source = if folder.first().is_some_and(|part| part == chat::MARKER) {
                            let mut route = folder.clone();
                            route.push(n.to_owned());
                            self.attachment_save(
                                id,
                                &route,
                                &root,
                                v["folder"] == true,
                                epoch,
                                op == "download",
                            )?
                        } else {
                            self.download(id, &folder, &dir, n, v["folder"] == true, epoch)?;
                            Value::Null
                        };
                        if op != "download" {
                            let origin = if folder.first().is_some_and(|p| p == chat::MARKER) {
                                self.cache_room(folder.get(1).context("附件缺失")?, id)?
                            } else {
                                local_media::Origin::new(
                                    &format!("share:{id}"),
                                    "共享目录",
                                    &format!("设备 {}", id.chars().take(8).collect::<String>()),
                                )
                            };
                            local_media::register(&self.home, &root, Some(origin))?;
                        }
                        if op == "preview" {
                            open::that(root.join(n))?;
                        }
                        if op == "copy" {
                            ClipboardContext::new()
                                .and_then(|ctx| {
                                    ctx.set_files(vec![root.join(n).to_string_lossy().to_string()])
                                })
                                .map_err(|e| anyhow!("系统剪贴板不可用 · {e}"))?;
                        }
                        self.event(format!("已下载 · {n}"));
                        return Ok(json!({"count":1,"source":source}));
                    }
                    let paths: Vec<PathBuf> = match op {
                        "paste" => ClipboardContext::new()
                            .and_then(|ctx| ctx.get_files())
                            .map_err(|_| anyhow!("请先从访达或资源管理器复制文件"))?
                            .into_iter()
                            .map(PathBuf::from)
                            .collect(),
                        "drop" => serde_json::from_value(v["paths"].clone())?,
                        _ => chosen,
                    };
                    ensure!(!paths.is_empty(), "请先复制文件或目录");
                    let mut count = 0;
                    for local in paths {
                        count += self
                            .upload(id, &folder, &local, op == "send", epoch)
                            .with_context(|| {
                                format!(
                                    "{} 传输未完成，已传项目会保留",
                                    local.file_name().unwrap_or_default().to_string_lossy()
                                )
                            })?;
                    }
                    self.event(format!("已传输 {count} 项 · {}", &id[..12]));
                    Ok(json!({"count":count}))
                })();
                *self.progress.lock().unwrap() = Value::Null;
                return result;
            }
            _ => bail!("无效命令"),
        }
        Ok(Value::Null)
    }
}

// File paths supplied by web content alone are not authority to share them.
// Consume only the exact paths of a recent native OS drop, once.
#[derive(Default)]
pub(crate) struct ChatDrop(Mutex<Option<(Instant, Vec<PathBuf>)>>);
impl ChatDrop {
    pub(crate) fn record(&self, event: &tauri::DragDropEvent) {
        match event {
            tauri::DragDropEvent::Drop { paths, .. } => {
                *self.0.lock().unwrap() = Some((Instant::now(), paths.clone()))
            }
            tauri::DragDropEvent::Enter { .. } => *self.0.lock().unwrap() = None,
            _ => {}
        }
    }
    pub(super) fn take(&self, payload: &Value) -> Result<Vec<PathBuf>> {
        let expected: Vec<PathBuf> = serde_json::from_value(payload["paths"].clone())?;
        let (when, paths) = self.0.lock().unwrap().take().context("请重新拖放文件")?;
        ensure!(
            when.elapsed() < Duration::from_secs(10)
                && !paths.is_empty()
                && paths == expected
                && paths.iter().all(|p| p.is_absolute()),
            "拖放已失效，请重试"
        );
        Ok(paths)
    }
}

#[tauri::command]
pub async fn network(
    app: tauri::AppHandle,
    op: String,
    payload: Value,
    studio: String,
) -> Response<Value> {
    let chosen = match op.as_str() {
        "send" | "put" => {
            rfd::AsyncFileDialog::new()
                .set_title("选择传输文件")
                .pick_files()
                .await
        }
        "task_comment_post" if payload["attach"] == "file" => rfd::AsyncFileDialog::new()
            .set_title("选择文件并发送到任务讨论")
            .pick_file()
            .await
            .map(|p| vec![p]),
        "task_comment_post" if payload["attach"] == "folder" => rfd::AsyncFileDialog::new()
            .set_title("选择目录并发送到任务讨论")
            .pick_folder()
            .await
            .map(|p| vec![p]),
        "task_submit" if payload["attach"] == true => rfd::AsyncFileDialog::new()
            .set_title("选择一个成果文件并提交任务")
            .pick_file()
            .await
            .map(|v| vec![v]),
        "chat_file" => rfd::AsyncFileDialog::new()
            .set_title("分享文件到当前会话")
            .pick_file()
            .await
            .map(|v| vec![v]),
        "chat_folder" => rfd::AsyncFileDialog::new()
            .set_title("分享整个目录到当前会话")
            .pick_folder()
            .await
            .map(|v| vec![v]),
        "download" | "task_comment_download" => rfd::AsyncFileDialog::new()
            .set_title("选择保存目录")
            .pick_folder()
            .await
            .map(|v| vec![v]),
        _ => Some(vec![]),
    };
    let Some(chosen) = chosen else {
        return Ok(Value::Null);
    };
    let paths = if matches!(op.as_str(), "chat_drop" | "task_comment_drop") {
        app.state::<ChatDrop>().take(&payload).map_err(msg)?
    } else {
        chosen.iter().map(|f| f.path().to_owned()).collect()
    };
    let profile = matches!(op.as_str(), "profile" | "join");
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<App>();
        let current = state
            .current
            .read()
            .map_err(|_| "工作室锁异常".to_owned())?;
        current.verify(&studio).map_err(msg)?;
        let net = current.network.as_ref().map_err(|e| e.clone())?;
        if op.starts_with("chat_") {
            let original = net.clone();
            drop(current);
            return original.action(&op, payload, paths).map_err(msg);
        }
        net.action(&op, payload, paths).map_err(msg)
    })
    .await
    .map_err(|e| e.to_string())?;
    if profile {
        super::tray::refresh(&app);
    }
    result
}
