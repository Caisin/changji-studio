use super::*;
use rusqlite::Connection;
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct Session {
    pub id: String,
    pub store: Arc<Mutex<Store>>,
    pub network: Response<Arc<lan::Lan>>,
}
pub struct App {
    root: PathBuf,
    pub current: RwLock<Session>,
    pub(crate) sessions: Mutex<HashMap<String, Session>>,
    _lock: File,
}
const DEFAULT: &str = "main";
fn catalog(root: &Path) -> Result<Connection> {
    let db = Connection::open(root.join("studios.sqlite3"))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS studios(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE,active INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO studios(id,name,active) VALUES('main','我的工作室',1);")?;
    Ok(db)
}
impl Session {
    fn open(root: &Path, id: &str, name: &str, hub: &Arc<lan::Hub>) -> Result<Self> {
        let home = if id == DEFAULT {
            root.to_owned()
        } else {
            let key = Uuid::parse_str(id)?;
            let home = root.join("workspaces").join(key.to_string());
            ensure!(
                !root.join("workspaces").is_symlink() && !home.is_symlink(),
                "工作室目录异常"
            );
            fs::create_dir_all(&home)?;
            home
        };
        let store = Arc::new(Mutex::new(Store {
            home: home.clone(),
            pending: HashMap::new(),
        }));
        let network =
            lan::Lan::for_studio(home, store.clone(), name.to_owned(), hub.clone()).map_err(msg);
        Ok(Self {
            id: id.into(),
            store,
            network,
        })
    }
    pub fn verify(&self, studio: &str) -> Result<()> {
        ensure!(self.id == studio, "工作室已切换，请重新打开页面");
        Ok(())
    }
}
impl App {
    pub fn open(root: PathBuf, lock: File) -> Result<Self> {
        let db = catalog(&root)?;
        let hub = Arc::new(lan::Hub::default());
        let mut sessions = HashMap::new();
        let mut active = None;
        // The original workspace owns the legacy endpoint. Load the other
        // identities before the tray restores the device's online state.
        let mut stmt =
            db.prepare("SELECT id,name,active FROM studios ORDER BY (id='main') DESC,rowid")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let session = Session::open(&root, &id, &name, &hub)?;
            if row.get::<_, bool>(2)? {
                active = Some(session.clone());
            }
            sessions.insert(id, session);
        }
        Ok(Self {
            root,
            current: RwLock::new(active.context("找不到当前工作室")?),
            sessions: Mutex::new(sessions),
            _lock: lock,
        })
    }
    pub fn primary(&self) -> Response<Arc<lan::Lan>> {
        self.sessions.lock().unwrap()[DEFAULT].network.clone()
    }
    pub fn net(&self) -> Response<Arc<lan::Lan>> {
        self.current
            .read()
            .map_err(|_| "工作室锁异常".to_string())?
            .network
            .clone()
    }
    pub(crate) fn manage(&self, op: &str, expected: &str, target: &str) -> Result<Value> {
        if op == "list" {
            let current = self.current.read().unwrap();
            let db = catalog(&self.root)?;
            let mut stmt = db.prepare("SELECT id,name FROM studios ORDER BY rowid")?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?}))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(json!({"active":current.id,"rows":rows}));
        }
        let mut current = self
            .current
            .try_write()
            .map_err(|_| anyhow!("工作室正在处理操作，请稍后重试"))?;
        current.verify(expected)?;
        let mut db = catalog(&self.root)?;
        let tx = db.transaction()?;
        let id = match op {
            "create" => {
                let name = target.trim();
                ensure!(
                    !name.is_empty()
                        && name.chars().count() <= 32
                        && !name.chars().any(char::is_control)
                        && name != "示例工作室",
                    "工作室名称需为 1 至 32 个字符，不能使用示例工作室"
                );
                let id = Uuid::new_v4().to_string();
                ensure!(
                    tx.execute(
                        "INSERT OR IGNORE INTO studios(id,name) VALUES(?1,?2)",
                        [&id, name]
                    )? == 1,
                    "工作室名称已存在"
                );
                id
            }
            "open" => target.to_owned(),
            _ => bail!("未知工作室操作"),
        };
        if id == current.id {
            return Ok(json!(id));
        }
        let name: String = tx
            .query_row("SELECT name FROM studios WHERE id=?1", [&id], |r| r.get(0))
            .context("工作室不存在")?;
        let mut sessions = self.sessions.lock().unwrap();
        let next = if let Some(existing) = sessions.get(&id) {
            existing.clone()
        } else {
            let primary = sessions[DEFAULT]
                .network
                .as_ref()
                .map_err(|e| anyhow!(e.clone()))?;
            Session::open(&self.root, &id, &name, &primary.hub)?
        };
        next.store.lock().unwrap().load()?;
        next.network.as_ref().map_err(|e| anyhow!(e.clone()))?;
        tx.execute("UPDATE studios SET active=(id=?1)", [&id])?;
        tx.commit()?;
        sessions.insert(id.clone(), next.clone());
        *current = next;
        Ok(json!(id))
    }
}
#[tauri::command]
pub async fn studios(
    app: tauri::AppHandle,
    op: String,
    studio: String,
    target: String,
) -> Response<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = app
            .state::<App>()
            .manage(&op, &studio, &target)
            .map_err(msg);
        if result.is_ok() && op != "list" {
            lan::refresh(&app);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_studios_persist_selection_and_reject_stale_operations() -> Result<()> {
        let (home, mut store, db, _) = crate::tests::fixture()?;
        store.commit(db, None, None)?;
        let root = home.path();
        let lock = || File::create(root.join("test.lock"));
        let app = App::open(root.into(), lock()?)?;
        let first = app.net().unwrap().status();
        let second = app.manage("create", "main", "海岸工作室")?;
        let key = second.as_str().unwrap();
        assert_ne!(app.net().unwrap().status()["id"], first["id"]);
        assert!(app.manage("create", key, " 海岸工作室 ").is_err());
        assert!(app.manage("open", key, "../").is_err());
        assert!(app.manage("open", "main", "main").is_err());
        let state = app.current.read().unwrap();
        assert!(state.verify("main").is_err());
        let mut store = state.store.lock().unwrap();
        assert!(store.load()?.db.is_null());
        let mut blank = crate::tests::fixture()?.2;
        blank["projects"][0]["files"] = json!([]);
        blank["projects"][0]["title"] = json!("独立项目");
        store.commit(blank, None, None)?;
        drop(store);
        drop(state);
        drop(app);
        let app = App::open(root.into(), lock()?)?;
        assert_eq!(app.manage("list", "", "")?["active"], key);
        assert_eq!(
            app.current.read().unwrap().store.lock().unwrap().load()?.db["projects"][0]["title"],
            "独立项目"
        );
        app.manage("open", key, "main")?;
        assert_eq!(app.net().unwrap().status()["id"], first["id"]);
        assert_eq!(
            app.current.read().unwrap().store.lock().unwrap().load()?.db["projects"][0]["title"],
            "长河"
        );
        Ok(())
    }
}
