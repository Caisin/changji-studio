// The bootstrap location and single-instance lock stay in app_data_dir.
// Migrations run before any workspace or LAN service opens its databases.
use super::*;
use rusqlite::{Connection, OpenFlags};
use std::{
    collections::BTreeMap,
    time::{Duration, SystemTime},
};

const SETTINGS: &str = "data-location.json";
const CATALOG: &str = "studios.sqlite3";
const PREVIEW: &str = "打开缓存";
const CLIPBOARD: &str = "局域网复制";
#[derive(Default, Serialize, Deserialize, Clone)]
struct Settings {
    active: Option<PathBuf>,
    pending: Option<PathBuf>,
    #[serde(default)]
    note: String,
}
pub(crate) struct Location {
    base: PathBuf,
    pub(crate) root: PathBuf,
    settings: Settings,
    pub(crate) notice: Option<String>,
    proposed: Option<PathBuf>,
    scan: Option<Scan>,
}
fn save(base: &Path, settings: &Settings) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(base)?;
    serde_json::to_writer(&mut file, settings)?;
    file.as_file().sync_all()?;
    file.persist(base.join(SETTINGS))?;
    Ok(())
}
fn read_db(path: &Path) -> Result<Connection> {
    ensure!(
        !path.is_symlink() && path.is_file(),
        "无法读取 {}",
        path.display()
    );
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}
fn homes(root: &Path) -> Result<Vec<PathBuf>> {
    let con = read_db(&root.join(CATALOG))?;
    let mut stmt = con.prepare("SELECT id FROM studios ORDER BY rowid")?;
    let mut dirs = vec![];
    for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let id = row?;
        let dir = if id == "main" {
            PathBuf::new()
        } else {
            Path::new("workspaces").join(Uuid::parse_str(&id)?.to_string())
        };
        ensure!(resolve(root, &dir)?.is_dir(), "工作室目录缺失");
        dirs.push(dir);
    }
    ensure!(
        dirs.iter().any(|d| d.as_os_str().is_empty()),
        "工作室清单损坏"
    );
    Ok(dirs)
}
fn check_parent(base: &Path, root: &Path, parent: &Path) -> Result<()> {
    ensure!(
        parent.is_absolute() && parent.is_dir(),
        "目标磁盘或目录不可用"
    );
    let real = parent.canonicalize()?;
    ensure!(
        !real.starts_with(root.canonicalize()?) && !real.starts_with(base.canonicalize()?),
        "请选择当前数据目录之外的位置"
    );
    tempfile::NamedTempFile::new_in(parent).context("目标目录无法写入")?;
    Ok(())
}
fn database_file(name: &str) -> bool {
    let name = name
        .strip_suffix("-wal")
        .or_else(|| name.strip_suffix("-shm"))
        .or_else(|| name.strip_suffix("-journal"))
        .unwrap_or(name);
    matches!(
        name,
        CATALOG
            | "studio.sqlite3"
            | "lan.sqlite3"
            | "project-access.sqlite3"
            | "conversations.sqlite3"
            | "sharing.sqlite3"
    )
}
// Exclude WebView files, bootstrap settings, locks and unrelated files.
fn category(name: &str) -> Option<&'static str> {
    match name {
        PREVIEW => Some("预览缓存"),
        CLIPBOARD => Some("剪贴板临时文件"),
        "任务讨论" | "任务交付" => Some("任务附件"),
        "会话共享" | "群文件副本" => Some("聊天附件与群副本"),
        "局域网共享" | "局域网收件" | "共享回收站" => Some("局域网文件"),
        "剧本管理" => Some("剧本文件"),
        n if n.starts_with("剧本管理-") => Some("剧本文件"),
        "自动备份" => Some("备份与恢复"),
        n if n.starts_with("恢复前-") || n.starts_with("恢复-") => Some("备份与恢复"),
        "lan-device.key" | "state.json" => Some("数据库与配置"),
        n if database_file(n) => Some("数据库与配置"),
        _ => None,
    }
}
fn copy_tree(src: &Path, dst: &Path) -> Result<()> {
    let m = fs::symlink_metadata(src)?;
    ensure!(!m.is_symlink(), "发现链接，未迁移 {}", src.display());
    if m.is_dir() {
        fs::create_dir(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_tree(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        ensure!(m.is_file(), "发现特殊文件，未迁移 {}", src.display());
        // A private temporary file also protects the device key.
        transfer(src, dst)?;
        ensure!(
            fingerprint(src)? == fingerprint(dst)?,
            "文件校验失败 {}",
            src.display()
        );
    }
    Ok(())
}
fn copy_db(src: &Path, dst: &Path, old: &Path, new: &Path) -> Result<()> {
    let db = read_db(src)?;
    db.backup(
        rusqlite::MAIN_DB,
        dst,
        None::<fn(rusqlite::backup::Progress)>,
    )?;
    let copy = Connection::open(dst)?;
    if src.ends_with("studio.sqlite3") {
        let root: String =
            copy.query_row("SELECT root FROM workspace WHERE singleton=1", [], |r| {
                r.get(0)
            })?;
        // A custom script directory outside the managed tree stays in place.
        if let Some(rel) = Path::new(&root).strip_prefix(old).ok().filter(|p| {
            p.iter()
                .next()
                .and_then(|n| n.to_str())
                .and_then(category)
                .is_some()
        }) {
            let updated = resolve(new, rel)?;
            copy.execute(
                "UPDATE workspace SET root=? WHERE singleton=1",
                [updated.to_str().context("数据路径无效")?],
            )?;
        }
    }
    let ok: String = copy.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    ensure!(ok == "ok", "数据库校验失败 {}", src.display());
    Ok(())
}
fn migrate(base: &Path, root: &Path, dest: &Path) -> Result<()> {
    let parent = dest.parent().context("目标目录无效")?;
    check_parent(base, root, parent)?;
    ensure!(
        dest.file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("场记数据-")),
        "目标目录无效"
    );
    let dirs = homes(root)?;
    // Exclusive creation never overwrites existing data. A failed migration
    // leaves the old location active. Verify the entire staging tree first.
    let stage = tempfile::Builder::new()
        .prefix(".changji-")
        .tempdir_in(parent)?;
    for rel in &dirs {
        let from = root.join(rel);
        let to = stage.path().join(rel);
        fs::create_dir_all(&to)?;
        for entry in fs::read_dir(&from)? {
            let entry = entry?;
            let name = entry.file_name();
            let n = name.to_str().context("文件名无效")?;
            if category(n).is_none() || (database_file(n) && !n.ends_with(".sqlite3")) {
                continue;
            }
            let src = entry.path();
            let dst = to.join(n);
            if n.ends_with(".sqlite3") {
                copy_db(&src, &dst, &from, &dest.join(rel))?;
            } else {
                copy_tree(&src, &dst)?;
            }
        }
    }
    ensure!(homes(stage.path())? == dirs, "迁移后的工作室清单不一致");
    let mut create = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        create.mode(0o700);
    }
    create
        .recursive(false)
        .create(dest)
        .context("目标目录已存在或无法创建")?;
    for entry in fs::read_dir(stage.path())? {
        let entry = entry?;
        fs::rename(entry.path(), dest.join(entry.file_name()))?;
    }
    Ok(())
}
impl Location {
    pub(crate) fn start(base: PathBuf) -> Result<Self> {
        let path = resolve(&base, Path::new(SETTINGS))?;
        let mut settings: Settings = if path.try_exists()? {
            serde_json::from_reader(File::open(path)?)?
        } else {
            Settings::default()
        };
        let mut root = settings.active.clone().unwrap_or_else(|| base.clone());
        if settings.active.is_some() {
            ensure!(
                root.is_absolute() && !root.is_symlink() && root.join(CATALOG).is_file(),
                "找不到数据目录 {}",
                root.display()
            );
            homes(&root)?;
        }
        let mut notice = None;
        if let Some(dest) = settings.pending.take() {
            match migrate(&base, &root, &dest) {
                Ok(()) => {
                    settings.note = format!("迁移完成，旧数据保留在 {}", root.display());
                    settings.active = Some(dest.clone());
                    root = dest;
                }
                Err(e) => {
                    settings.note = format!("迁移失败，继续使用原目录。{e:#}");
                }
            }
            save(&base, &settings)?;
            notice = Some(settings.note.clone());
        }
        Ok(Self {
            base,
            root,
            settings,
            notice,
            proposed: None,
            scan: None,
        })
    }
    fn info(&self) -> Value {
        json!({"root":self.root,"pending":self.settings.pending,"note":self.settings.note})
    }
    fn plan(&mut self, parent: &Path) -> Result<Value> {
        check_parent(&self.base, &self.root, parent)?;
        self.proposed = Some(parent.join(format!("场记数据-{}", stamp())));
        Ok(json!(self.proposed))
    }
    fn schedule(&mut self, confirm: bool) -> Result<Value> {
        let mut next = self.settings.clone();
        next.pending = if confirm {
            let dest = self.proposed.as_ref().context("请先选择目录")?;
            check_parent(&self.base, &self.root, dest.parent().context("目录无效")?)?;
            Some(dest.clone())
        } else {
            None
        };
        next.note.clear();
        save(&self.base, &next)?;
        self.settings = next;
        self.proposed = None;
        Ok(self.info())
    }
}

#[derive(Default, Serialize, Clone, PartialEq)]
struct Usage {
    files: u64,
    bytes: u64,
    #[serde(skip)]
    newest: Option<SystemTime>,
    #[serde(skip)]
    unsafe_entry: bool,
}
impl Usage {
    fn merge(&mut self, other: &Usage) {
        self.bytes += other.bytes;
        self.files += other.files;
        self.newest = self.newest.max(other.newest);
        self.unsafe_entry |= other.unsafe_entry;
    }
}
fn measure(path: &Path, depth: usize) -> Result<Usage> {
    ensure!(depth < 128, "目录层级过深");
    let m = fs::symlink_metadata(path)?;
    let mut size = Usage {
        newest: m.modified().ok(),
        ..Default::default()
    };
    if m.is_file() {
        size.files = 1;
        size.bytes = m.len();
    } else if m.is_dir() {
        for entry in fs::read_dir(path)? {
            size.merge(&measure(&entry?.path(), depth + 1)?);
        }
    } else {
        size.unsafe_entry = true;
    }
    Ok(size)
}
#[derive(Serialize)]
struct Scan {
    ticket: String,
    total: Usage,
    groups: BTreeMap<String, Usage>,
    eligible: Usage,
    #[serde(skip)]
    candidates: Vec<(PathBuf, Usage)>,
}
impl Location {
    fn inspect(&mut self, days: u64) -> Result<Value> {
        ensure!(matches!(days, 0 | 7 | 30), "清理范围无效");
        let cutoff = SystemTime::now() - Duration::from_secs(days * 86400);
        let mut scan = Scan {
            ticket: Uuid::new_v4().to_string(),
            total: Usage::default(),
            groups: BTreeMap::new(),
            eligible: Usage::default(),
            candidates: vec![],
        };
        for rel in homes(&self.root)? {
            for entry in fs::read_dir(self.root.join(&rel))? {
                let entry = entry?;
                let name = entry.file_name();
                let Some(n) = name.to_str() else { continue };
                let Some(label) = category(n) else { continue };
                let path = entry.path();
                let mut usage = Usage::default();
                if matches!(n, PREVIEW | CLIPBOARD) && entry.file_type()?.is_dir() {
                    for child in fs::read_dir(&path)? {
                        let child = child?;
                        let size = measure(&child.path(), 0)?;
                        usage.merge(&size);
                        let uuid = child.file_name().into_string().unwrap_or_default();
                        // No user-chosen folders, shared/relay files or links.
                        if child.file_type()?.is_dir()
                            && Uuid::parse_str(&uuid).is_ok_and(|id| id.to_string() == uuid)
                            && !size.unsafe_entry
                            && size.newest.is_some_and(|t| t <= cutoff)
                        {
                            scan.eligible.merge(&size);
                            scan.candidates.push((rel.join(n).join(uuid), size));
                        }
                    }
                } else {
                    usage = match measure(&path, 0) {
                        Err(e)
                            if database_file(n)
                                && !path.try_exists()?
                                && !n.ends_with(".sqlite3") =>
                        {
                            drop(e);
                            continue;
                        }
                        other => other?,
                    };
                }
                scan.total.merge(&usage);
                scan.groups.entry(label.into()).or_default().merge(&usage);
            }
        }
        let result = serde_json::to_value(&scan)?;
        self.scan = Some(scan);
        Ok(result)
    }
    fn clean(&mut self, ticket: &str) -> Result<Value> {
        let scan = self
            .scan
            .take()
            .filter(|s| s.ticket == ticket)
            .context("统计已过期，请重新统计")?;
        let mut removed = Usage::default();
        let mut skipped = 0;
        for (relative, before) in scan.candidates {
            let result = (|| -> Result<()> {
                let dir = resolve(&self.root, &relative)?;
                ensure!(dir.is_dir() && measure(&dir, 0)? == before, "缓存已变化");
                fs::remove_dir_all(&dir)?;
                Ok(())
            })();
            if result.is_ok() {
                removed.merge(&before)
            } else {
                skipped += 1
            }
        }
        Ok(json!({"removed":removed,"skipped":skipped}))
    }
}
#[tauri::command]
pub async fn client_data(app: tauri::AppHandle, op: String, payload: Value) -> Response<Value> {
    let chosen = if op == "choose" {
        let Some(p) = rfd::AsyncFileDialog::new()
            .set_title("选择数据存储位置，应用将新建独立目录")
            .pick_folder()
            .await
        else {
            return Ok(Value::Null);
        };
        Some(p.path().to_owned())
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<Value> {
        let location = app.state::<Mutex<Location>>();
        let mut data = location
            .try_lock()
            .map_err(|_| anyhow!("正在处理存储操作，请稍后重试"))?;
        match op.as_str() {
            "info" => Ok(data.info()),
            "open" => {
                open::that(&data.root)?;
                Ok(Value::Null)
            }
            "choose" => data.plan(&chosen.context("请选择位置")?),
            "schedule" => {
                ensure!(
                    data.proposed.is_some() && json!(data.proposed) == payload,
                    "选择已更改，请重新选择目录"
                );
                data.schedule(true)
            }
            "cancel" => data.schedule(false),
            "stats" => data.inspect(payload.as_u64().context("请选择统计范围")?),
            "clean" => {
                let state = app.state::<App>();
                let sessions = state.sessions.lock().map_err(|_| anyhow!("工作室锁异常"))?;
                let mut guards = vec![];
                for net in sessions.values().filter_map(|s| s.network.as_ref().ok()) {
                    guards.push(
                        net.outgoing
                            .try_lock()
                            .map_err(|_| anyhow!("文件传输中，请稍后清理"))?,
                    );
                }
                data.clean(payload.as_str().context("请先统计")?)
            }
            _ => bail!("未知存储操作"),
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(msg)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_all_studios_before_startup_and_retain_source() -> Result<()> {
        let (home, mut store, db, _) = crate::tests::fixture()?;
        let root = home.path();
        store.commit(db, None, None)?;
        let app = App::open(root.into(), File::create(root.join("test.lock"))?)?;
        let identity = app.net().unwrap().status()["id"].clone();
        let name = app.manage("create", "main", "测试剪辑室")?;
        let sub = Path::new("workspaces").join(name.as_str().unwrap());
        let second = app.net().unwrap().status()["id"].clone();
        let ext = tempfile::tempdir()?;
        let mut other = crate::tests::fixture()?.2;
        other["projects"][0]["files"] = json!([]);
        app.current.read().unwrap().store.lock().unwrap().commit(
            other,
            Some(ext.path().join("外部剧本")),
            None,
        )?;
        let mut location = Location::start(root.into())?;
        let target = tempfile::tempdir()?;
        assert!(location.plan(root).is_err());
        location.plan(target.path())?;
        location.schedule(true)?;
        location.schedule(false)?;
        assert!(Location::start(root.into())?.settings.pending.is_none());
        let choice = location.plan(target.path())?;
        location.schedule(true)?;
        assert_eq!(location.root, root);
        assert!(!Path::new(choice.as_str().unwrap()).exists());
        // Changes between scheduling and exit must also arrive at the destination.
        fs::create_dir_all(root.join(&sub).join("任务讨论/新附件"))?;
        fs::write(root.join(&sub).join("任务讨论/新附件/文本.txt"), "附件")?;
        let wal = Connection::open(root.join("conversations.sqlite3"))?;
        wal.execute_batch(
            "CREATE TABLE storage_probe(id TEXT); INSERT INTO storage_probe VALUES('latest')",
        )?;
        drop(app);
        let moved = Location::start(root.into())?;
        assert_eq!(json!(moved.root), choice, "{}", moved.settings.note);
        let active = &moved.root;
        assert_eq!(
            read_db(&active.join("conversations.sqlite3"))?.query_row(
                "SELECT id FROM storage_probe",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "latest"
        );
        drop(wal);
        assert_eq!(
            fs::read_to_string(active.join(&sub).join("任务讨论/新附件/文本.txt"))?,
            "附件"
        );
        let state = storage::load(&active.join("studio.sqlite3"))?;
        assert_eq!(state.root, active.join("剧本管理"));
        assert_eq!(state.db, store.load()?.db);
        assert!(state
            .root
            .join(index(&state.db)?.values().next().unwrap())
            .is_file());
        assert_eq!(
            storage::load(&active.join(&sub).join("studio.sqlite3"))?.root,
            ext.path().join("外部剧本")
        );
        let app = App::open(active.to_owned(), File::create(root.join("test.lock"))?)?;
        assert_eq!(app.net().unwrap().status()["id"], second);
        assert_eq!(app.primary().unwrap().status()["id"], identity);
        drop(app);
        assert_eq!(Location::start(root.into())?.root, *active);
        fs::rename(active, target.path().join("临时断开"))?;
        assert!(Location::start(root.into()).is_err());
        assert!(!active.exists());
        Ok(())
    }

    #[test]
    fn failed_migration_preserves_original_and_occupied_target() -> Result<()> {
        let home = tempfile::tempdir()?;
        let target = tempfile::tempdir()?;
        let root = home.path();
        drop(App::open(
            root.into(),
            File::create(root.join("test.lock"))?,
        )?);
        let mut location = Location::start(root.into())?;
        location.plan(target.path())?;
        location.schedule(true)?;
        let dest = location.settings.pending.unwrap();
        fs::create_dir(&dest)?;
        fs::write(dest.join("不可覆盖"), "保留")?;
        let next = Location::start(root.into())?;
        assert!(next.settings.note.contains("迁移失败"));
        assert_eq!(next.root, root);
        assert_eq!(fs::read_to_string(dest.join("不可覆盖"))?, "保留");
        assert!(next.settings.pending.is_none());
        Ok(())
    }

    #[test]
    fn clean_only_reviewed_unchanged_temporary_copies() -> Result<()> {
        let home = tempfile::tempdir()?;
        let root = home.path();
        let app = App::open(root.into(), File::create(root.join("test.lock"))?)?;
        let id = app.manage("create", "main", "测试")?;
        let sub = root.join("workspaces").join(id.as_str().unwrap());
        let mut data = Location::start(root.into())?;
        let mut keep = vec![];
        for category in [
            "任务讨论",
            "任务交付",
            "会话共享",
            "群文件副本",
            "局域网共享",
            "自动备份",
            "剧本管理",
        ] {
            let dir = root.join(category).join(Uuid::new_v4().to_string());
            fs::create_dir_all(&dir)?;
            fs::write(dir.join("保留"), "不可删除")?;
            keep.push(dir.join("保留"));
        }
        let unrelated = root.join(PREVIEW).join("另存目录");
        fs::create_dir_all(&unrelated)?;
        fs::write(unrelated.join("保留"), "内容")?;
        keep.push(unrelated.join("保留"));
        let cache = root.join(PREVIEW).join(Uuid::new_v4().to_string());
        fs::create_dir_all(&cache)?;
        fs::write(cache.join("test.txt"), "123")?;
        let clip = sub.join(CLIPBOARD).join(Uuid::new_v4().to_string());
        fs::create_dir_all(clip.join("素材"))?;
        fs::write(clip.join("素材/示例"), "1234")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            &unrelated,
            root.join(PREVIEW).join(Uuid::new_v4().to_string()),
        )?;
        assert_eq!(data.inspect(7)?["eligible"]["files"], 0);
        let stats = data.inspect(0)?;
        assert_eq!(stats["eligible"], json!({"files":2,"bytes":7}));
        assert!(data.clean("invalid").is_err());
        let stats = data.inspect(0)?;
        fs::write(cache.join("test.txt"), "1234")?;
        let out = data.clean(text(&stats, "ticket")?)?;
        assert_eq!(out["removed"], json!({"files":1,"bytes":4}));
        assert_eq!(out["skipped"], 1);
        assert!(!clip.exists());
        assert!(cache.is_dir());
        assert!(data.clean(text(&stats, "ticket")?).is_err());
        let stats = data.inspect(0)?;
        data.clean(text(&stats, "ticket")?)?;
        assert!(!cache.exists());
        assert!(keep.iter().all(|p| p.exists()));
        Ok(())
    }
}
