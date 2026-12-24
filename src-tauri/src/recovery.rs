use super::*;
const MANIFEST: &str = "场记备份.json";
const SUMS: &str = "文件校验.json";
const AUTO: &str = "自动备份";
const KEEP: usize = 7;

fn products(db: &Value) -> Result<HashMap<String, PathBuf>> {
    let mut result = HashMap::new();
    if db["backupProducts"] == true {
        for task in db["tasks"].as_array().context("任务列表损坏")? {
            let file = &task["submission"]["file"];
            if file.is_null() {
                continue;
            }
            let id = Uuid::parse_str(text(file, "id")?)?.to_string();
            let name = lan::file_name(text(file, "name")?)?;
            let path = Path::new(lan::delivery::PRODUCTS).join(&id).join(name);
            ensure!(
                result.insert(format!("@product-{id}"), path).is_none(),
                "交付附件编号重复"
            );
        }
    }
    Ok(result)
}
pub fn copy_products(db: &Value, from: &Path, to: &Path) -> Result<()> {
    for (path, dir) in lan::discussion::backup_paths(from, db)? {
        let dst = resolve(to, &path)?;
        if dir {
            fs::create_dir_all(&dst)?;
        } else {
            let src = resolve(from, &path)?;
            transfer(&src, &dst)?;
            ensure!(fingerprint(&src)? == fingerprint(&dst)?, "评论附件校验失败");
        }
    }
    for path in products(db)?.values() {
        let src = resolve(from, path)?;
        let dst = resolve(to, path)?;
        transfer(&src, &dst)?;
        ensure!(fingerprint(&src)? == fingerprint(&dst)?, "交付文件校验失败");
    }
    Ok(())
}
fn checks(folder: &Path, state: &State) -> Result<HashMap<String, String>> {
    let mut sums = HashMap::new();
    for (id, path) in index(&state.db)? {
        sums.insert(id, fingerprint(&resolve(folder, &path)?)?);
    }
    for (id, path) in products(&state.db)? {
        sums.insert(id, fingerprint(&resolve(folder, &path)?)?);
    }
    for (path, dir) in lan::discussion::backup_paths(folder, &state.db)? {
        let key = format!("@comment-{}", path.to_string_lossy().replace('\\', "/"));
        sums.insert(
            key,
            if dir {
                "dir".to_string()
            } else {
                fingerprint(&resolve(folder, &path)?)?
            },
        );
    }
    sums.insert("@manifest".into(), fingerprint(&folder.join(MANIFEST))?);
    Ok(sums)
}
pub fn seal(dest: &Path, state: &State) -> Result<()> {
    let sums = checks(dest, state)?;
    let mut out = tempfile::NamedTempFile::new_in(dest)?;
    serde_json::to_writer(&mut out, &sums)?;
    out.as_file().sync_all()?;
    out.persist_noclobber(dest.join(SUMS))?;
    Ok(())
}
fn read_backup(folder: &Path) -> Result<State> {
    let manifest = resolve(folder, Path::new(MANIFEST))?;
    let backup: State = serde_json::from_reader(File::open(manifest)?)?;
    ensure!(backup.db.is_object(), "备份为空");
    let sums = checks(folder, &backup)?;
    let path = resolve(folder, Path::new(SUMS))?;
    if path.try_exists()? {
        let expected: HashMap<String, String> = serde_json::from_reader(File::open(path)?)?;
        ensure!(sums == expected, "备份校验未通过，文件或清单已改变");
    } else {
        ensure!(backup.db["backupChecks"] != true, "缺少备份校验文件");
        for p in backup.db["projects"].as_array().unwrap() {
            for f in p["files"].as_array().unwrap() {
                ensure!(sums[id(f)?] == text(f, "hash")?, "旧版备份文件校验未通过");
            }
        }
    }
    Ok(backup)
}
impl Store {
    pub fn snapshots(&self) -> Result<Vec<String>> {
        let base = self.home.join(AUTO);
        ensure!(!base.is_symlink(), "自动备份目录异常");
        if !base.try_exists()? {
            return Ok(vec![]);
        }
        let mut names = Vec::new();
        for dir in fs::read_dir(base)? {
            let dir = dir?;
            let name = dir.file_name().to_string_lossy().to_string();
            if dir.file_type()?.is_dir()
                && name.starts_with("快照-")
                && dir.path().join(MANIFEST).is_file()
                && dir.path().join(SUMS).is_file()
            {
                names.push(name)
            }
        }
        names.sort_by(|a, b| b.cmp(a));
        Ok(names)
    }
    pub fn auto_backup(&self, state: &State, force: bool) -> Result<()> {
        if state.db.is_null() {
            return Ok(());
        }
        let base = self.home.join(AUTO);
        let names = self.snapshots()?;
        if !force {
            if let Some(last) = names.first() {
                let age = fs::metadata(base.join(last))?
                    .modified()?
                    .elapsed()
                    .unwrap_or_default();
                if age.as_secs() < 600 {
                    return Ok(());
                }
            }
        }
        fs::create_dir_all(&base)?;
        let staged = tempfile::tempdir_in(&base)?;
        let mut copy = State {
            root: state.root.clone(),
            db: state.db.clone(),
        };
        lan::discussion::backup(&self.home, &mut copy.db)?;
        snapshot(&copy, staged.path())?;
        let name = format!(
            "快照-{}-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%f"),
            Uuid::new_v4()
        );
        fs::rename(staged.path(), base.join(name))?;
        for old in names.iter().skip(KEEP - 1) {
            // Rotate only snapshots created by this application.
            if old.len() == "快照-20261223-000000-000000000-".len() + 36
                && old.rsplit_once('-').is_some()
                && old
                    .get(old.len() - 36..)
                    .is_some_and(|v| Uuid::parse_str(v).is_ok())
            {
                fs::remove_dir_all(base.join(old))?;
            }
        }
        Ok(())
    }
    pub fn restore_checked(&mut self, folder: &Path) -> Result<Value> {
        // Never depend on being able to open the live database to recover it.
        let mut state = read_backup(folder).context("备份未通过完整性检查，原工作室未更改")?;
        copy_products(&state.db, folder, &self.home)?;
        state.db.as_object_mut().unwrap().remove("backupProducts");
        state.db.as_object_mut().unwrap().remove("backupChecks");
        let comments = state.db.as_object_mut().unwrap().remove("backupComments");
        let previous = self.load().ok();
        state.db["rev"] = json!(
            previous
                .as_ref()
                .and_then(|v| v.db["rev"].as_u64())
                .unwrap_or_default()
                + 1
        );
        let temp = tempfile::tempdir_in(&self.home)?;
        let copies = temp.path().join("files");
        init(&copies)?;
        for rel in index(&state.db)?.values() {
            let src = resolve(folder, rel)?;
            let dst = resolve(&copies, rel)?;
            transfer(&src, &dst)?;
            ensure!(fingerprint(&dst)? == fingerprint(&src)?, "恢复文件校验失败");
        }
        state.root = self.home.join(format!("恢复-{}", stamp()));
        let staged = temp.path().join("restored.sqlite3");
        storage::save(&staged, &state, 0)?;
        if let Some(rows) = comments {
            lan::discussion::restore(&staged, &rows)?;
        }
        let live = self.path();
        let isolated = self.home.join(format!("恢复前-{}", stamp()));
        fs::create_dir(&isolated)?;
        if let Some(old) = previous.filter(|p| !p.db.is_null()) {
            atomic(&isolated.join("原工作室.json"), &old)?;
        }
        if live.try_exists()? {
            fs::copy(&live, isolated.join("studio.sqlite3"))?;
        }
        fs::rename(&copies, &state.root)?;
        let mut moved = Vec::new();
        let swap = (|| -> Result<()> {
            for suffix in ["-wal", "-shm", "-journal"] {
                let name = format!("studio.sqlite3{suffix}");
                let from = self.home.join(&name);
                if from.try_exists()? {
                    let to = isolated.join(name);
                    fs::rename(&from, &to)?;
                    moved.push((from, to));
                }
            }
            fs::rename(staged, &live)?;
            Ok(())
        })();
        if let Err(err) = swap {
            for (from, to) in moved {
                fs::rename(to, from)?;
            }
            return Err(err);
        }
        self.pending.clear();
        self.view()
    }
}
