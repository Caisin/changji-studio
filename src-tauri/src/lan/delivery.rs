// Work products are received into a private directory on the project host.
// Re-read the grant and the revision after streaming, without holding the store
// or grant locks across the network. Only the host generates attachment IDs.
use super::*;
use cap_std::{ambient_authority, fs::Dir};
pub(crate) const PRODUCTS: &str = "任务交付";

pub(super) fn submitted(t: &Value) -> bool {
    t["done"] == true
        || (!t["submission"].is_null()
            && t["submission"]["feedback"]
                .as_str()
                .unwrap_or("")
                .is_empty())
}
pub(super) fn record(db: &mut Value, req: &Value, by: &str) -> Result<String> {
    let pid = text(req, "pid")?;
    let tid = text(req, "task")?;
    let project = db["projects"]
        .as_array()
        .context("项目不存在")?
        .iter()
        .find(|p| p["id"] == pid && p["stage"] == "active" && p["deletedAt"].is_null())
        .context("仅制作中的项目可提交任务")?;
    let title = text(project, "title")?.to_string();
    let task = db["tasks"]
        .as_array_mut()
        .context("任务不存在")?
        .iter_mut()
        .find(|t| t["id"] == tid && t["pid"] == pid && t["group"] != "s")
        .context("任务不属于此项目")?;
    ensure!(!submitted(task), "任务已提交或完成，请刷新");
    let note = text(req, "text")?.trim();
    let link = text(req, "location")?.trim();
    ensure!(
        note.chars().count() <= 2000
            && link.chars().count() <= 2048
            && (!note.is_empty() || !link.is_empty() || req["file"].is_object()),
        "请填写提交说明、成果位置或附上文件"
    );
    let mut submission =
        json!({"text":note,"location":link,"at":chrono::Utc::now().to_rfc3339(),"by":by});
    if req["file"].is_object() {
        submission["file"] = req["file"].clone();
    }
    task["submission"] = submission;
    Ok(title)
}

impl Lan {
    fn check_delivery(
        &self,
        peer: Option<&str>,
        mut req: Value,
        epoch: usize,
        save: bool,
    ) -> Result<Value> {
        if let Some(peer) = peer {
            req["op"] = json!(if save {
                "delivery_commit"
            } else {
                "delivery_check"
            });
            return self.shared(peer, &req, epoch);
        }
        let mut store = self.store.lock().unwrap();
        let mut db = store.load()?.db;
        ensure!(db["rev"] == req["rev"], "记录已变化，请刷新后提交");
        let title = record(&mut db, &req, "管理员")?;
        if save {
            let logs = db["logs"].as_array_mut().context("日志不可用")?;
            logs.insert(0,json!({"time":chrono::Local::now().format("%Y/%m/%d %H:%M:%S").to_string(),"text":format!("提交任务 · {title}")}));
            logs.truncate(1500);
            let pending = std::mem::take(&mut store.pending);
            let saved = store.commit(db, None, None);
            store.pending = pending;
            saved?;
            self.changes.fetch_add(1, SeqCst);
        }
        Ok(json!({"ok":true}))
    }
    fn receive_delivery(
        &self,
        peer: Option<&str>,
        mut req: Value,
        epoch: usize,
        write: impl FnOnce(&Dir, &str, u64) -> Result<()>,
    ) -> Result<Value> {
        // Never accept user-supplied paths, file IDs or submission identities.
        req["file"] = Value::Null;
        if req["attach"] != true {
            return self.check_delivery(peer, req, epoch, true);
        }
        let name = files::name(text(&req, "name")?)?.to_owned();
        let size = req["size"]
            .as_u64()
            .filter(|s| *s <= 32 * 1024 * 1024 * 1024)
            .context("单文件上限为 32 GB")?;
        let id = Uuid::new_v4().to_string();
        req["file"] = json!({"id":id,"name":name,"size":size});
        self.check_delivery(peer, req.clone(), epoch, false)?;
        files::base(&self.home, PRODUCTS)?;
        let root = self.home.join(PRODUCTS);
        let tmp = tempfile::tempdir_in(&root)?;
        let dir = Dir::open_ambient_dir(tmp.path(), ambient_authority())?;
        write(&dir, &name, size)?;
        drop(dir);
        let dest = root.join(&id);
        fs::rename(tmp.path(), &dest)?;
        let result = self.check_delivery(peer, req, epoch, true);
        if result.is_err() {
            let _ = fs::remove_dir_all(dest);
        }
        result
    }
    pub(super) fn serve_delivery(&self, ch: &mut Channel, req: Value, epoch: usize) -> Result<()> {
        let peer = ch.peer.clone();
        let result = self.receive_delivery(Some(&peer), req, epoch, |dir, n, len| {
            ch.send(json!({"ready":true}))?;
            files::receive(dir, n, ch, len, |_| {
                ensure!(self.epoch.load(SeqCst) == epoch, "已离线，中止提交");
                Ok(())
            })?;
            Ok(())
        })?;
        ch.send(result)
    }
    pub(super) fn send_delivery(&self, req: &Value, chosen: &[PathBuf]) -> Result<Value> {
        let id = req["id"].as_str().unwrap_or("");
        let epoch = self.epoch.load(SeqCst);
        let mut v = json!({"pid":req["pid"],"task":req["task"],"text":req["text"],"location":req["location"],"rev":req["rev"],"op":"task_submit","attach":req["attach"]==true});
        let Some(src) = chosen.first() else {
            ensure!(req["attach"] != true, "请选择文件");
            return if id.is_empty() {
                self.check_delivery(None, v, epoch, true)
            } else {
                Ok(self.remote(id, v)?.1)
            };
        };
        ensure!(
            req["attach"] == true && src.symlink_metadata()?.is_file(),
            "请提交普通文件"
        );
        let n = files::name(
            src.file_name()
                .and_then(|s| s.to_str())
                .context("文件名无效")?,
        )?;
        let mut f = File::open(src)?;
        let len = f.metadata()?.len();
        v["size"] = json!(len);
        v["name"] = json!(n);
        let _guard = self
            .outgoing
            .try_lock()
            .map_err(|_| anyhow!("已有文件操作，请稍后提交"))?;
        if id.is_empty() {
            return self.receive_delivery(None, v, epoch, |dir, name, size| {
                let mut dest = dir.create(name)?;
                ensure!(io::copy(&mut f, &mut dest)? == size, "源文件已变化");
                dest.sync_all()?;
                Ok(())
            });
        }
        let (mut ch, reply) = self.remote(id, v)?;
        ensure!(reply["ready"] == true, "工作室无法接收附件");
        let res = files::send(f, &mut ch, len, |bytes| self.progress(epoch, n, bytes, len));
        *self.progress.lock().unwrap() = Value::Null;
        res?;
        ch.recv()
    }
    pub(super) fn reveal_delivery(&self, v: &Value) -> Result<Value> {
        let db = self.store.lock().unwrap().load()?.db;
        let t = db["tasks"]
            .as_array()
            .context("任务不可用")?
            .iter()
            .find(|t| t["id"] == v["task"])
            .context("任务不存在")?;
        let file = &t["submission"]["file"];
        let id = Uuid::parse_str(text(file, "id")?)?.to_string();
        let dir = files::walk(
            files::base(&self.home, PRODUCTS)?,
            std::slice::from_ref(&id),
        )?;
        files::get(&dir, text(file, "name")?).context("交付附件不在本机")?;
        open::that(self.home.join(PRODUCTS).join(id))?;
        Ok(Value::Null)
    }
}
