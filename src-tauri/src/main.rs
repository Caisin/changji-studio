#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
use uuid::Uuid;

mod client_data;
mod lan;
mod local_media;
mod recovery;
mod storage;
mod studios;
mod task_events;
use studios::App;
mod validation;
type Response<T> = std::result::Result<T, String>;
fn msg(e: anyhow::Error) -> String {
    format!("{e:#}")
}
const INBOX: &str = "00_剧本池_未分配";
const FOLDERS: [&str; 6] = [
    INBOX,
    "01_制作中_按导演",
    "02_提交成片",
    "03_完成结项",
    "04_弃用退回",
    "99_备份",
];
#[derive(Clone, Serialize, Deserialize)]
struct State {
    root: PathBuf,
    db: Value,
}
struct Store {
    home: PathBuf,
    pending: HashMap<String, PathBuf>,
}

fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().ok_or_else(|| anyhow!("数据字段无效 {key}"))
}
fn id(v: &Value) -> Result<&str> {
    let s = text(v, "id")?;
    ensure!(
        !s.is_empty() && s.len() < 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
        "无效编号"
    );
    Ok(s)
}
fn safe(s: &str) -> String {
    s.chars()
        .take(36)
        .map(|c| {
            if "/\\:.\0".contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect()
}
fn allowed(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase()
            .as_str(),
        "pdf"
            | "doc"
            | "docx"
            | "txt"
            | "rtf"
            | "md"
            | "pages"
            | "xls"
            | "xlsx"
            | "csv"
            | "fdx"
            | "fountain"
            | "ppt"
            | "pptx"
            | "zip"
            | "wps"
    )
}
fn fingerprint(p: &Path) -> Result<String> {
    let mut h = Sha256::new();
    io::copy(&mut File::open(p)?, &mut h)?;
    Ok(format!("{:x}", h.finalize()))
}
fn init(root: &Path) -> Result<()> {
    for name in FOLDERS {
        let p = root.join(name);
        ensure!(!p.is_symlink(), "管理目录不能是链接");
        fs::create_dir_all(p)?
    }
    Ok(())
}
fn index(db: &Value) -> Result<HashMap<String, PathBuf>> {
    let mut files = HashMap::new();
    if db.is_null() {
        return Ok(files);
    }
    ensure!(db["version"] == 1 && db["rev"].is_u64(), "不支持的数据版本");
    validation::check(db)?;
    let mut projects = HashSet::new();
    for p in db["projects"].as_array().context("项目列表损坏")? {
        let key = id(p)?;
        ensure!(projects.insert(key), "项目编号重复");
        let stage = match text(p, "stage")? {
            "pool" => 0,
            "active" => 1,
            "film" => 2,
            "done" => 3,
            "discard" => 4,
            _ => bail!("无效阶段"),
        };
        let mut dir = PathBuf::from(FOLDERS[stage]);
        if stage == 1 {
            let g = db["groups"]
                .as_array()
                .context("分组无效")?
                .iter()
                .find(|x| x["id"] == p["dir"])
                .context("导演不存在")?;
            dir.push(format!("{}_{}", id(g)?, safe(text(g, "name")?)))
        }
        dir.push(format!("{}_{}", safe(text(p, "title")?), key));
        for f in p["files"].as_array().context("文件列表损坏")? {
            let fid = id(f)?;
            let name = text(f, "name")?;
            ensure!(
                !name.contains(['/', '\\', '\0']) && allowed(Path::new(name)),
                "非法文件名或格式 {name}"
            );
            let path = dir.join(fid).join(name);
            ensure!(files.insert(fid.to_owned(), path).is_none(), "文件编号重复");
        }
    }
    Ok(files)
}
fn resolve(root: &Path, rel: &Path) -> Result<PathBuf> {
    let mut p = root.to_owned();
    for part in rel.components() {
        ensure!(matches!(part, std::path::Component::Normal(_)), "非法路径");
        p.push(part);
        ensure!(!p.is_symlink(), "拒绝访问符号链接")
    }
    Ok(p)
}
fn atomic(path: &Path, state: &State) -> Result<()> {
    let mut out = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    serde_json::to_writer(&mut out, state)?;
    out.flush()?;
    out.as_file().sync_all()?;
    out.persist(path)?;
    Ok(())
}
fn transfer(src: &Path, dest: &Path) -> Result<()> {
    ensure!(src.is_file(), "文件丢失，无法复制 {}", src.display());
    if dest.exists() {
        ensure!(
            fingerprint(src)? == fingerprint(dest)?,
            "目标已有同名但内容不同的文件 {}",
            dest.display()
        );
        return Ok(());
    }
    let dir = dest.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    io::copy(&mut File::open(src)?, &mut tmp)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(dest)?;
    Ok(())
}
fn snapshot(state: &State, dest: &Path) -> Result<()> {
    write_snapshot(state, dest, None)
}
fn write_snapshot(state: &State, dest: &Path, product_home: Option<&Path>) -> Result<()> {
    fs::create_dir_all(dest)?;
    for path in index(&state.db)?.values() {
        transfer(&resolve(&state.root, path)?, &resolve(dest, path)?)?
    }
    let mut copy = State {
        root: PathBuf::from("."),
        db: state.db.clone(),
    };
    // Manual transfers include current media. Automatic snapshots share the
    // host's immutable product files rather than copying large videos each time.
    if let Some(home) = product_home {
        lan::discussion::backup(home, &mut copy.db)?;
        copy.db["backupProducts"] = json!(true);
        recovery::copy_products(&copy.db, home, dest)?;
    }
    copy.db["backupChecks"] = json!(true);
    atomic(&dest.join("场记备份.json"), &copy)?;
    recovery::seal(dest, &copy)
}
fn inbox_token(dir: &Path) -> Result<String> {
    ensure!(!dir.is_symlink(), "无效的收件目录");
    let mut files = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() || !allowed(&entry.path()) {
            continue;
        }
        let meta = entry.metadata()?;
        files.push((entry.file_name(), meta.len(), meta.modified()?));
    }
    if files.is_empty() {
        return Ok(String::new());
    }
    files.sort();
    Ok(format!("{:x}", Sha256::digest(format!("{files:?}"))))
}
fn stamp() -> String {
    format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        &Uuid::new_v4().to_string()[..6]
    )
}
impl Store {
    fn path(&self) -> PathBuf {
        self.home.join("studio.sqlite3")
    }
    fn load(&self) -> Result<State> {
        let path = self.path();
        if path.try_exists()? {
            return storage::load(&path).context("无法读取 SQLite 数据库，已停止写入");
        }
        let legacy = self.home.join("state.json");
        if !legacy.try_exists()? {
            return Ok(State {
                root: self.home.join("剧本管理"),
                db: Value::Null,
            });
        }
        let old: State = serde_json::from_reader(File::open(&legacy)?)
            .context("旧版数据读取失败，已停止迁移")?;
        ensure!(old.db.is_object(), "旧版数据为空");
        index(&old.db)?;
        storage::save(&path, &old, 0).context("迁移失败，旧版 state.json 保持原样")?;
        storage::load(&path)
    }
    fn view(&self) -> Result<Value> {
        self.view_state(&self.load()?)
    }
    fn view_state(&self, s: &State) -> Result<Value> {
        let mut missing = Vec::new();
        for (key, p) in index(&s.db)? {
            if !resolve(&s.root, &p)?.is_file() {
                missing.push(key)
            }
        }
        Ok(json!({"db":s.db,"root":s.root,"missing":missing}))
    }
    fn prepare(&mut self, paths: Vec<PathBuf>) -> Result<Value> {
        self.pending.clear();
        let mut rows = vec![];
        let mut skipped = 0;
        for p in paths {
            if !allowed(&p)
                || !p.is_file()
                || p.is_symlink()
                || p.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with(['.', '~']))
            {
                skipped += 1;
                continue;
            }
            let key = Uuid::new_v4().to_string();
            rows.push(json!({"id":key,"name":p.file_name().and_then(|x|x.to_str()).context("文件名编码无效")?,"hash":fingerprint(&p)?}));
            self.pending.insert(key, p);
        }
        Ok(json!({"files":rows,"skipped":skipped}))
    }
    fn commit(
        &mut self,
        mut db: Value,
        new_root: Option<PathBuf>,
        restore: Option<PathBuf>,
    ) -> Result<Value> {
        if restore.is_some() {
            if let Some(obj) = db.as_object_mut() {
                obj.remove("backupChecks");
            }
        }
        let old = self.load()?;
        let rev = old.db["rev"].as_u64().unwrap_or(0);
        ensure!(db["rev"] == rev, "数据已更新，请刷新后重试");
        let root = new_root.unwrap_or_else(|| old.root.clone());
        if root == old.root && !old.db.is_null() {
            ensure!(root.is_dir(), "请重新连接管理目录或恢复备份")
        }
        let paths = index(&db)?;
        let prev = index(&old.db)?;
        init(&root)?;
        let mut clean = Vec::new();
        for (key, path) in &paths {
            let dest = resolve(&root, path)?;
            let src = if let Some(folder) = &restore {
                resolve(folder, path)?
            } else if let Some(was) = prev.get(key) {
                let src = resolve(&old.root, was)?;
                if src == dest || (dest.exists() && src.canonicalize()? == dest.canonicalize()?) {
                    continue;
                }
                if old.root == root {
                    clean.push(src.clone())
                }
                src
            } else {
                let src = self.pending.get(key).context("请重新选择剧本")?.clone();
                let hash = fingerprint(&src)?;
                ensure!(
                    db["projects"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .flat_map(|p| p["files"].as_array().unwrap())
                        .any(|f| f["id"] == *key && f["hash"] == hash),
                    "导入期间文件已变更"
                );
                src
            };
            transfer(&src, &dest)?
        }
        db["rev"] = json!(rev + 1);
        if restore.is_some() && !old.db.is_null() {
            atomic(&self.home.join(format!("恢复前-{}.json", stamp())), &old)?;
        }
        let state = State {
            root: root.clone(),
            db,
        };
        let risky = old.db.is_object()
            && ["members", "projects", "tasks", "groups"].iter().any(|k| {
                old.db[*k].as_array().map_or(0, Vec::len)
                    > state.db[*k].as_array().map_or(0, Vec::len)
            });
        let before = if risky {
            self.auto_backup(&old, true).err()
        } else {
            None
        };
        storage::save_changes(
            &self.path(),
            &state,
            rev,
            restore.is_none().then_some(&old.db),
        )
        .context("保存工作室失败，未清理原文件")?;
        for p in clean {
            if fs::remove_file(&p).is_ok() {
                for d in p.ancestors().skip(1).take(2) {
                    let _ = fs::remove_dir(d);
                }
            }
        }
        self.pending.clear();
        let mut view = self.view_state(&state)?;
        if let Some(e) = before.or_else(|| self.auto_backup(&state, false).err()) {
            view["warning"] = json!(format!("已保存，但自动备份未完成 · {e:#}"));
        }
        Ok(view)
    }
}
#[tauri::command]
async fn workspace(
    app: tauri::State<'_, App>,
    op: String,
    payload: Value,
    studio: String,
) -> Response<Value> {
    let s = app.inner();
    let (op, chosen) = match op.as_str() {
        "ledger" => {
            let v = rfd::AsyncFileDialog::new()
                .set_title("选择 Excel 清单或原版 state.json")
                .add_filter("清单", &["xlsx", "json"])
                .pick_file()
                .await;
            ("ledger", v.map(|f| vec![f.path().to_owned()]))
        }
        "pick" => {
            let v = rfd::AsyncFileDialog::new()
                .set_title("选择剧本文件")
                .pick_files()
                .await;
            (
                "prepare",
                v.map(|v| v.iter().map(|x| x.path().to_owned()).collect::<Vec<_>>()),
            )
        }
        "root" | "backup" => {
            let v = rfd::AsyncFileDialog::new()
                .set_title("选择保存位置，将新建独立子目录")
                .pick_folder()
                .await;
            (op.as_str(), v.map(|f| vec![f.path().to_owned()]))
        }
        "restore" => {
            let v = rfd::AsyncFileDialog::new()
                .set_title("选择备份目录中的「场记备份.json」")
                .add_filter("备份", &["json"])
                .pick_file()
                .await;
            ("restore", v.map(|f| vec![f.path().to_owned()]))
        }
        "csv" | "xlsx" => {
            let v = rfd::AsyncFileDialog::new()
                .set_file_name(format!(
                    "剧本统筹-{}.{}",
                    chrono::Local::now().format("%Y%m%d"),
                    op
                ))
                .add_filter("导出文件", &[op.as_str()])
                .save_file()
                .await;
            (op.as_str(), v.map(|f| vec![f.path().to_owned()]))
        }
        _ => (op.as_str(), Some(vec![])),
    };
    let Some(chosen) = chosen else {
        return Ok(Value::Null);
    };
    (|| -> Result<Value> {
        let session = s.current.read().map_err(|_| anyhow!("工作室锁异常"))?;
        session.verify(&studio)?;
        let mut store = session.store.lock().map_err(|_| anyhow!("数据锁错误"))?;
        match op {
            "ledger" => {
                let f = &chosen[0];
                ensure!(
                    f.is_file()
                        && f.extension()
                            .is_some_and(|e| e.eq_ignore_ascii_case("json")
                                || e.eq_ignore_ascii_case("xlsx")),
                    "请选择 .xlsx 或 .json"
                );
                return Ok(
                    json!({"name":f.file_name().unwrap().to_string_lossy(),"bytes":fs::read(f)?}),
                );
            }
            "snapshots" => return Ok(json!(store.snapshots()?)),
            "restore_auto" => {
                let name = payload.as_str().context("请选择快照")?;
                ensure!(store.snapshots()?.iter().any(|n| n == name), "快照不存在");
                let folder = store.home.join("自动备份").join(name);
                return store.restore_checked(&folder);
            }
            "restore" => {
                let f = &chosen[0];
                ensure!(
                    f.file_name().is_some_and(|v| v == "场记备份.json"),
                    "请选择场记备份.json"
                );
                return store.restore_checked(f.parent().context("备份目录无效")?);
            }
            "startup" => {
                let state = store.load()?;
                let mut view = store.view_state(&state)?;
                if let Err(e) = store.auto_backup(&state, false) {
                    view["warning"] = json!(format!("自动备份未完成 · {e:#}"));
                }
                return Ok(view);
            }
            "load" => return store.view(),
            "save" => return store.commit(payload, None, None),
            _ => {}
        }
        let current = store.load()?;
        match op {
            "prepare" => store.prepare(chosen),
            "drop" => store.prepare(serde_json::from_value(payload)?),
            "inbox_token" => {
                let folder = current.root.join(INBOX);
                if current.db.is_null() && !folder.exists() {
                    return Ok(json!(""));
                }
                Ok(json!(inbox_token(&folder)?))
            }
            "scan" => {
                if !current.root.exists() && current.db.is_null() {
                    init(&current.root)?
                }
                let dir = current.root.join(INBOX);
                ensure!(!dir.is_symlink(), "剧本池目录异常");
                let paths = fs::read_dir(dir)?
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| p.is_file())
                    .collect();
                store.prepare(paths)
            }
            "open" => {
                if current.db.is_null() {
                    init(&current.root)?
                }
                let p = match payload.as_str() {
                    Some("inbox") => current.root.join(INBOX),
                    Some("root") => current.root.clone(),
                    Some(key) => resolve(
                        &current.root,
                        index(&current.db)?.get(key).context("文件不存在")?,
                    )?,
                    None => bail!("路径无效"),
                };
                ensure!(p.exists(), "找不到文件或目录");
                open::that(p)?;
                Ok(Value::Null)
            }
            "csv" | "xlsx" => {
                let path = &chosen[0];
                ensure!(
                    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(op)),
                    "请使用 .{op} 扩展名"
                );
                let bytes = if op == "csv" {
                    payload.as_str().context("导出失败")?.as_bytes().to_vec()
                } else {
                    let data: Vec<u8> = serde_json::from_value(payload)?;
                    ensure!(data.starts_with(b"PK\x03\x04"), "工作簿内容无效");
                    data
                };
                let mut tmp =
                    tempfile::NamedTempFile::new_in(path.parent().context("缺少导出目录")?)?;
                tmp.write_all(&bytes)?;
                tmp.as_file().sync_all()?;
                tmp.persist(path)?;
                Ok(json!(path))
            }
            "backup" => {
                ensure!(!current.db.is_null(), "暂无本地数据");
                let dest = chosen[0].join(format!("场记备份-{}", stamp()));
                write_snapshot(&current, &dest, Some(&store.home))?;
                Ok(json!(dest))
            }
            "root" => store.commit(
                payload,
                Some(chosen[0].join(format!("剧本管理-{}", stamp()))),
                None,
            ),
            _ => bail!("未知操作"),
        }
    })()
    .map_err(msg)
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            lan::reveal(app)
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let home = app.path().app_data_dir()?;
            fs::create_dir_all(&home)?;
            let lock = File::options()
                .create(true)
                .read(true)
                .write(true)
                .truncate(false)
                .open(home.join("workspace.lock"))?;
            if lock.try_lock().is_err() {
                return Err("场记统筹已在运行".into());
            }
            let data = match client_data::Location::start(home) {
                Ok(data) => data,
                Err(err) => {
                    rfd::MessageDialog::new()
                        .set_level(rfd::MessageLevel::Error)
                        .set_title("无法加载场记数据目录")
                        .set_description(format!(
                            "{err:#}\n请接好原数据盘并检查目录权限，再重新启动。"
                        ))
                        .show();
                    return Err(err.into());
                }
            };
            app.manage(App::open(data.root.clone(), lock)?);
            if let Some(note) = &data.notice {
                rfd::MessageDialog::new()
                    .set_title("场记统筹 · 数据目录")
                    .set_description(note)
                    .show();
            }
            app.manage(Mutex::new(data));
            lan::setup(app)?;
            Ok(())
        })
        .manage(lan::client::ChatDrop::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(drop) = event {
                window.state::<lan::client::ChatDrop>().record(drop);
            }
            lan::close(window, event)
        })
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(drop) = event {
                webview.state::<lan::client::ChatDrop>().record(drop);
            }
        })
        .invoke_handler(tauri::generate_handler![
            workspace,
            lan::client::network,
            studios::studios,
            client_data::client_data
        ])
        .run(tauri::generate_context!())
        .expect("场记统筹启动失败");
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn fixture() -> Result<(tempfile::TempDir, Store, Value, PathBuf)> {
        let temp = tempfile::tempdir()?;
        let mut store = Store {
            home: temp.path().to_owned(),
            pending: HashMap::new(),
        };
        let src = store.home.join("AIGC-888《长河》.txt");
        fs::write(&src, "原稿")?;
        let mut file = store.prepare(vec![src.clone()])?["files"][0].clone();
        file["date"] = json!("");
        file["translation"] = json!(false);
        let groups: Vec<_> = ["d0", "d1", "d2", "d3", "d4", "a0", "a1", "e0", "e1"]
            .iter()
            .map(|id| json!({"id":id,"name":id,"aliases":[]}))
            .collect();
        let data = json!({"version":1,"rev":0,"groups":groups,"projects":[{"id":"p1","code":"AIGC-888","title":"长河","stage":"pool","dir":"","episodes":8,"chief":"","writer":"","start":"2026-02-01","original":"2026-02-01","schedule":"2026-02-01","locked":false,"film":"","notes":"","files":[file],"art":1}],"tasks":[],"logs":[],"marks":{},"seen":[],"actual":{}});
        Ok((temp, store, data, src))
    }
    #[test]
    fn english_versions_survive_sqlite_and_restore() -> Result<()> {
        let (home, mut store, db, _) = fixture()?;
        store.commit(db, None, None)?;
        let mut db = store.load()?.db;
        let en = home.path().join("Echo.txt");
        fs::write(&en, "English script")?;
        let mut file = store.prepare(vec![en])?["files"][0].clone();
        file["date"] = json!("");
        file["translation"] = json!(false);
        file["english"] = json!(true);
        db["projects"][0]["files"]
            .as_array_mut()
            .unwrap()
            .push(file.clone());
        store.commit(db, None, None)?;
        let saved = store.load()?;
        assert_eq!(saved.db["projects"][0]["files"][1], file);
        let backup = tempfile::tempdir()?;
        write_snapshot(&saved, backup.path(), Some(home.path()))?;
        let tmp = tempfile::tempdir()?;
        let mut fresh = Store {
            home: tmp.path().to_owned(),
            pending: HashMap::new(),
        };
        fresh.restore_checked(backup.path())?;
        let restored = fresh.load()?;
        assert_eq!(
            restored.db["projects"][0]["files"],
            saved.db["projects"][0]["files"]
        );
        let paths = index(&restored.db)?;
        assert_eq!(paths.len(), 2);
        assert_eq!(
            fs::read_to_string(restored.root.join(&paths[file["id"].as_str().unwrap()]))?,
            "English script"
        );
        Ok(())
    }
    #[test]
    fn rotating_snapshots_and_offline_recovery() -> Result<()> {
        let (_tmp, mut store, data, _) = fixture()?;
        store.commit(data, None, None)?;
        let saved = store.load()?;
        for _ in 0..8 {
            store.auto_backup(&saved, true)?;
        }
        let names = store.snapshots()?;
        assert_eq!(names.len(), 7);
        let auto = store.home.join("自动备份");
        let bad = auto.join(&names[0]);
        fs::write(bad.join(index(&saved.db)?.values().next().unwrap()), "损坏")?;
        fs::write(store.path(), b"broken")?;
        assert!(store.load().is_err());
        assert!(store.restore_checked(&bad).is_err());
        assert_eq!(fs::read(store.path())?, b"broken");
        store.restore_checked(&auto.join(&names[1]))?;
        let recovered = store.load()?;
        assert_ne!(saved.root, recovered.root);
        assert_eq!(fs::read_to_string(path(&recovered))?, "原稿");
        assert!(path(&saved).exists());
        Ok(())
    }
    #[test]
    fn incremental_write_uses_stable_keys() -> Result<()> {
        let (_tmp, store, mut b, _) = fixture()?;
        b["projects"][0]["files"] = json!([]);
        let project = b["projects"][0].clone();
        b["projects"] = Value::Array(
            (0..1000)
                .map(|i| {
                    let mut p = project.clone();
                    p["id"] = json!(format!("p{i}"));
                    p
                })
                .collect(),
        );
        b["tasks"]=Value::Array((0..10000).map(|i|json!({"id":format!("t{i}"),"pid":format!("p{}",i%1000),"group":"a0","day":"2026-02-03","notes":"","done":false})).collect());
        let mut state = State {
            root: store.home.join("test"),
            db: b,
        };
        let start = std::time::Instant::now();
        storage::save(&store.path(), &state, 0)?;
        let first = start.elapsed();
        let c = rusqlite::Connection::open(store.path())?;
        c.execute_batch("CREATE TABLE touches(id TEXT); CREATE TRIGGER trace BEFORE DELETE ON tasks BEGIN INSERT INTO touches VALUES(old.id); END; CREATE TRIGGER unchanged BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT,'changed'); END;")?;
        state.db["rev"] = json!(1);
        state.db["tasks"][100]["notes"] = json!("修改一条");
        state.db["logs"] = json!([{"time":"now","text":"x"},{"time":"now","text":"x"}]);
        let start = std::time::Instant::now();
        storage::save(&store.path(), &state, 0)?;
        eprintln!(
            "1000 projects + 10000 tasks · initial {:?} · delta {:?}",
            first,
            start.elapsed()
        );
        let edits: i64 = c.query_row("SELECT COUNT(*) FROM touches", [], |row| row.get(0))?;
        assert_eq!(edits, 1);
        assert_eq!(store.load()?.db["tasks"], state.db["tasks"]);
        let mut more = project;
        more["id"] = json!("new");
        state.db["projects"].as_array_mut().unwrap().insert(0, more);
        state.db["rev"] = json!(2);
        storage::save(&store.path(), &state, 1)?;
        let loaded = store.load()?;
        assert_eq!(loaded.db["projects"], state.db["projects"]);
        assert_eq!(loaded.db["logs"], state.db["logs"]);
        Ok(())
    }
    fn path(s: &State) -> PathBuf {
        s.root.join(index(&s.db).unwrap().values().next().unwrap())
    }
    #[test]
    fn recycled_pool_project_survives_reopen_and_keeps_both_files() -> Result<()> {
        let (_home, mut store, mut db, src) = fixture()?;
        db["seen"] = json!([db["projects"][0]["files"][0]["hash"]]);
        db["tasks"] = json!([{"id":"t1","pid":"p1","day":"2026-02-09","group":"a0","done":false,"notes":"保留美术任务"}]);
        store.commit(db, None, None)?;
        let saved = store.load()?;
        let managed = path(&saved);
        let mut changed = saved.db.clone();
        changed["projects"][0]["deletedAt"] = json!("2026-01-02T01:02:03.000Z");
        let mut invalid = changed.clone();
        invalid["projects"][0]["stage"] = json!("active");
        invalid["projects"][0]["dir"] = json!("d0");
        assert!(store.commit(invalid, None, None).is_err());
        store.commit(changed, None, None)?;
        let mut reopened = Store {
            home: store.home.clone(),
            pending: HashMap::new(),
        };
        let mut removed = reopened.load()?.db;
        assert_eq!(
            removed["projects"][0]["deletedAt"],
            "2026-01-02T01:02:03.000Z"
        );
        assert!(managed.is_file());
        removed["projects"][0]
            .as_object_mut()
            .unwrap()
            .remove("deletedAt");
        reopened.commit(removed, None, None)?;
        let restored = reopened.load()?;
        for key in ["projects", "tasks", "seen"] {
            assert_eq!(restored.db[key], saved.db[key]);
        }
        assert_eq!(managed, path(&restored));
        assert_eq!(fs::read_to_string(managed)?, "原稿");
        assert_eq!(fs::read_to_string(src)?, "原稿");
        Ok(())
    }
    #[test]
    fn import_move_reassign_migrate_backup_and_restore() -> Result<()> {
        let (tmp, mut store, data, src) = fixture()?;
        store.commit(data.clone(), None, None)?;
        assert!(store.commit(data, None, None).is_err());
        let a = store.load()?;
        let mut b = a.db.clone();
        b["projects"][0]["stage"] = json!("active");
        b["projects"][0]["dir"] = json!("d1");
        store.commit(b, None, None)?;
        let active = store.load()?;
        assert!(!path(&a).exists());
        assert!(path(&active).exists());
        let mut reassigned = active.db.clone();
        reassigned["projects"][0]["dir"] = json!("d2");
        store.commit(reassigned, None, None)?;
        let changed = store.load()?;
        assert!(path(&changed).is_file());
        let backup = tmp.path().join("备份");
        snapshot(&changed, &backup)?;
        store.commit(changed.db.clone(), Some(tmp.path().join("迁移")), None)?;
        let moved = store.load()?;
        assert!(path(&changed).is_file());
        assert!(path(&moved).is_file());
        fs::remove_file(path(&moved))?;
        assert_eq!(store.view()?["missing"].as_array().unwrap().len(), 1);
        let mut restored: State =
            serde_json::from_reader(File::open(backup.join("场记备份.json"))?)?;
        restored.db["rev"] = moved.db["rev"].clone();
        store.commit(restored.db, Some(tmp.path().join("恢复")), Some(backup))?;
        assert_eq!(fs::read_to_string(path(&store.load()?))?, "原稿");
        assert_eq!(fs::read_to_string(src)?, "原稿");
        Ok(())
    }
    #[test]
    fn invalid_backup_or_changed_source_cannot_replace_state() -> Result<()> {
        let (_tmp, mut store, data, src) = fixture()?;
        let mut bad = data.clone();
        bad["projects"][0]["files"][0]["name"] = json!("../其他.txt");
        assert!(store.commit(bad, None, None).is_err());
        let mut bad = data.clone();
        bad["tasks"] = Value::Null;
        assert!(store.commit(bad, None, None).is_err());
        fs::write(&src, "内容已变化")?;
        assert!(store.commit(data, None, None).is_err());
        assert!(!store.path().exists());
        Ok(())
    }
    #[test]
    fn watch_ignores_managed_folders_and_tracks_documents() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::create_dir(root.join("管理目录"))?;
        fs::write(root.join("其他.log"), "x")?;
        assert_eq!(inbox_token(root)?, "");
        let f = root.join("新剧本.txt");
        fs::write(&f, "第一版")?;
        let v = inbox_token(root)?;
        assert_ne!(v, "");
        assert_eq!(v, inbox_token(root)?);
        fs::write(f, "第一版加备注")?;
        assert_ne!(v, inbox_token(root)?);
        Ok(())
    }
    #[test]
    fn dynamic_groups_can_be_empty_or_reassigned_and_backed_up() -> Result<()> {
        let (tmp, mut store, mut data, _) = fixture()?;
        data["groups"] = json!([]);
        store.commit(data, None, None)?;
        let mut db = store.load()?.db;
        for k in ['d', 'a', 'e'] {
            for i in 0..40 {
                let id = format!("{k}-{i}");
                db["groups"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"id":id,"name":id,"aliases":[]}));
            }
        }
        db["projects"][0]["stage"] = json!("active");
        db["projects"][0]["dir"] = json!("d-39");
        db["tasks"] = json!([{"id":"task","group":"a-39","pid":"p1","day":"2026-03-01","notes":"保留","done":true}]);
        store.commit(db, None, None)?;
        let before = store.load()?;
        let mut db = before.db.clone();
        db["groups"] = json!([]);
        assert!(store.commit(db.clone(), None, None).is_err());
        db["projects"][0]["dir"] = json!("");
        db["projects"][0]["stage"] = json!("pool");
        assert!(store.commit(db.clone(), None, None).is_err());
        db["tasks"][0]["group"] = json!("a-pending");
        store.commit(db, None, None)?;
        let after = store.load()?;
        assert!(!path(&before).exists());
        assert_eq!(fs::read_to_string(path(&after))?, "原稿");
        let backup = tmp.path().join("备份");
        snapshot(&after, &backup)?;
        let mut restored: State =
            serde_json::from_reader(File::open(backup.join("场记备份.json"))?)?;
        restored.db["rev"] = after.db["rev"].clone();
        let view = store.commit(restored.db, Some(tmp.path().join("恢复")), Some(backup))?;
        assert_eq!(view["db"]["tasks"][0]["notes"], "保留");
        Ok(())
    }
    #[test]
    fn invalid_group_ids_cannot_be_used_as_paths() -> Result<()> {
        let (_tmp, _store, mut db, _) = fixture()?;
        for id in ["../d", "a-pending", "a0", "d/../bad", "x90"] {
            db["groups"][0]["id"] = json!(id);
            assert!(index(&db).is_err());
        }
        Ok(())
    }
    #[test]
    fn preexisting_file_is_preserved() -> Result<()> {
        let (_tmp, mut store, data, _) = fixture()?;
        let dst = path(&State {
            root: store.load()?.root,
            db: data.clone(),
        });
        fs::create_dir_all(dst.parent().unwrap())?;
        fs::write(&dst, "另一个版本")?;
        assert!(store.commit(data, None, None).is_err());
        assert_eq!(fs::read_to_string(&dst)?, "另一个版本");
        assert!(!store.path().exists());
        Ok(())
    }
}

#[cfg(test)]
mod database_tests {
    use super::*;
    #[test]
    fn migrate_old_json_transaction_rollback_and_roster_roundtrip() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let mut s = Store {
            home: temp.path().to_owned(),
            pending: HashMap::new(),
        };
        let root = temp.path().join("剧本管理");
        init(&root)?;
        let old = json!({"version":1,"rev":11,"groups":[{"id":"a0","name":"美术","aliases":[]}],"projects":[{"id":"p","code":"A","title":"归途","stage":"pool","dir":"","episodes":5,"chief":"","writer":"","start":"2026-02-01","original":"2026-02-01","schedule":"","locked":false,"film":"","notes":"","files":[],"art":1}],"tasks":[{"id":"t","group":"a0","pid":"p","day":"2026-02-03","done":false,"notes":"校对"}],"seen":["x"],"marks":{"a0:2026-02-03":{"text":"验收","color":"#000"}},"logs":[{"text":"旧版","time":"2026"}],"actual":{"2026-02-01":0}});
        let legacy = s.home.join("state.json");
        atomic(
            &legacy,
            &State {
                root,
                db: old.clone(),
            },
        )?;
        let before = fs::read(&legacy)?;
        let mut b = s.load()?.db;
        assert_eq!(b["members"], json!([]));
        assert_eq!(b["actual"], old["actual"]);
        assert_eq!(b["tasks"], old["tasks"]);
        b["members"] = json!([{"id":"m","group":"a0","name":"张三"}]);
        b["tasks"][0]["assignee"] = json!("m");
        s.commit(b, None, None)?;
        assert_eq!(before, fs::read(legacy)?);
        let conn = rusqlite::Connection::open(s.path())?;
        let name: String = conn.query_row(
            "SELECT members.name FROM tasks JOIN members ON tasks.assignee=members.id",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(name, "张三");
        let saved = s.load()?;
        let mut bad = saved.clone();
        bad.db["tasks"][0]["assignee"] = json!("missing");
        assert!(index(&bad.db).is_err());
        assert!(storage::save(&s.path(), &bad, 12).is_err());
        assert_eq!(saved.db, s.load()?.db);
        assert!(storage::save(&s.path(), &saved, 11).is_err());
        let backup = s.home.join("backup");
        snapshot(&saved, &backup)?;
        let mut portable: State =
            serde_json::from_reader(File::open(backup.join("场记备份.json"))?)?;
        let restored_home = tempfile::tempdir()?;
        let mut restored = Store {
            home: restored_home.path().to_owned(),
            pending: HashMap::new(),
        };
        portable.db["rev"] = json!(0);
        restored.commit(portable.db, None, Some(backup))?;
        let copy = restored.load()?;
        assert_eq!(copy.db["tasks"], saved.db["tasks"]);
        assert_eq!(copy.db["members"], saved.db["members"]);
        Ok(())
    }
    #[test]
    fn unreadable_state_never_overwrites_or_revives_legacy_records() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let s = Store {
            home: dir.path().to_owned(),
            pending: HashMap::new(),
        };
        let legacy = s.home.join("state.json");
        fs::write(&legacy, b"broken")?;
        assert!(s.load().is_err());
        assert!(!s.path().exists());
        assert_eq!(fs::read(&legacy)?, b"broken");
        fs::remove_file(&legacy)?;
        fs::write(s.path(), b"broken")?;
        assert!(s.load().is_err());
        assert_eq!(fs::read(s.path())?, b"broken");
        Ok(())
    }
}
