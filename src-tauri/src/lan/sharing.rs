use super::*;
use tauri::async_runtime::block_on;

#[derive(Debug, toasty::Model)]
struct SharePreferences {
    #[key]
    id: i64,
    rules: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Rule {
    access: u8,
    members: HashMap<String, u8>,
}

type Rules = HashMap<String, Rule>;

pub struct Sharing {
    db: toasty::Db,
    rules: Arc<Rules>,
}
impl Sharing {
    pub fn open(home: &Path) -> Result<Self> {
        block_on(async {
            let path = home.join("sharing.sqlite3");
            let new = !path.try_exists()?;
            let mut db = toasty::Db::builder()
                .models(toasty::models!(SharePreferences))
                .build(toasty_driver_sqlite::Sqlite::open(&path))
                .await?;
            let pref = if new {
                db.push_schema().await?;
                SharePreferences::create()
                    .id(1i64)
                    .rules("{}")
                    .exec(&mut db)
                    .await?
            } else {
                SharePreferences::get_by_id(&mut db, 1i64).await?
            };
            Ok(Self {
                db,
                rules: Arc::new(serde_json::from_str(&pref.rules)?),
            })
        })
    }
    fn save(&mut self, name: String, rule: Option<Rule>) -> Result<()> {
        let mut next = (*self.rules).clone();
        if let Some(rule) = rule {
            next.insert(name, rule);
        } else {
            next.remove(&name);
        }
        let data = serde_json::to_string(&next)?;
        block_on(async {
            let mut p = SharePreferences::get_by_id(&mut self.db, 1i64).await?;
            p.update().rules(data.as_str()).exec(&mut self.db).await
        })?;
        self.rules = Arc::new(next);
        Ok(())
    }
}

// An explicit rule applies to verified, still-existing studio members only.
// Without a rule the original device grant remains authoritative.
pub(super) struct Viewer {
    pub contact: Contact,
    rules: Arc<Rules>,
    valid: bool,
}
impl Viewer {
    fn level(&self, key: &str) -> i64 {
        match self.rules.get(key).or_else(|| self.rules.get("")) {
            None => self.contact.access,
            Some(r) if self.valid => {
                i64::from(*r.members.get(&self.contact.member).unwrap_or(&r.access))
            }
            Some(_) => 0,
        }
    }
    pub fn root(&self) -> i64 {
        let root = self.level("");
        if root == 0 && self.rules.keys().any(|name| self.level(name) > 0) {
            1
        } else {
            root
        }
    }
    pub fn listing(&self, mut data: Value, path: &[String]) -> Value {
        if let Some(top) = path.first() {
            data["access"] = json!(self.level(top));
        } else {
            data["access"] = json!(self.root());
            if let Some(rows) = data["rows"].as_array_mut() {
                rows.retain_mut(|row| {
                    let name = row["name"].as_str().unwrap_or("");
                    let level = self.level(name);
                    let pinned = self.rules.contains_key(name);
                    row["access"] = json!(level);
                    row["pinned"] = json!(pinned);
                    level > 0
                });
            }
        }
        data
    }
    pub fn check(&self, op: &str, path: &[String], req: &Value) -> Result<()> {
        if op == "send" {
            ensure!(self.contact.inbox, "对方未开启收件");
            return Ok(());
        }
        let top = path.first().map(String::as_str);
        if op == "list" {
            let access = top.map_or_else(|| self.root(), |n| self.level(n));
            ensure!(access >= 1, "对方未开放共享目录");
            return Ok(());
        }
        let name = files::name(text(req, "name")?)?;
        let level = self.level(top.unwrap_or(name));
        match op {
            "get" => ensure!(level >= 1, "对方未开放此文件"),
            "put" | "mkdir" if top.is_none() => {
                ensure!(
                    self.level("") == 2 && !self.rules.contains_key(name),
                    "需要共享根目录读写权限"
                )
            }
            "put" | "mkdir" | "trash" | "rename" => {
                ensure!(level == 2, "需要共享读写权限");
                if top.is_none() && op == "rename" {
                    let dest = files::name(text(req, "to")?)?;
                    ensure!(
                        self.level("") == 2
                            && !self.rules.contains_key(name)
                            && !self.rules.contains_key(dest),
                        "单独授权的项目仅限共享人改名"
                    );
                }
            }
            _ => bail!("不支持此操作"),
        }
        Ok(())
    }
}
impl Lan {
    pub(super) fn check_live(&self, view: &Viewer, epoch: usize) -> Result<()> {
        let cfg = self.config.lock().unwrap();
        let c = &view.contact;
        ensure!(
            cfg.online
                && self.epoch.load(SeqCst) == epoch
                && cfg
                    .contacts
                    .get(&c.id)
                    .is_some_and(|row| row.member == c.member
                        && row.access == c.access
                        && row.inbox == c.inbox),
            "设备或授权已变动，传输中止"
        );
        drop(cfg);
        ensure!(
            Arc::ptr_eq(&view.rules, &self.sharing.lock().unwrap().rules),
            "共享权限已更新，请重试"
        );
        Ok(())
    }
    pub(super) fn sharing_action(&self, op: &str, v: &Value) -> Result<Value> {
        let _guard = self.file_lock.lock().unwrap();
        let root = files::base(&self.home, files::SHARE)?;
        let data = files::list(&root)?;
        if op == "my_shares" && v["summary"] == true {
            return Ok(summary(data, v));
        }
        if op == "share_rule" {
            let name = text(v, "name")?;
            let rule: Option<Rule> =
                serde_json::from_value(v.get("rule").context("缺少共享设置")?.clone())?;
            if !name.is_empty() {
                files::name(name)?;
                ensure!(
                    rule.is_none()
                        || data["rows"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|row| row["name"] == name),
                    "文件已变动，请刷新"
                );
            }
            if let Some(r) = &rule {
                ensure!(
                    r.access <= 2 && r.members.values().all(|v| *v <= 2),
                    "共享权限无效"
                );
                if !r.members.is_empty() {
                    let db = self.store.lock().unwrap().load()?.db;
                    let members = db["members"].as_array().context("请先添加工作室成员")?;
                    ensure!(
                        r.members
                            .keys()
                            .all(|mid| members.iter().any(|m| m["id"] == *mid)),
                        "成员不存在，请刷新后重试"
                    );
                }
            }
            self.sharing.lock().unwrap().save(name.into(), rule)?;
        }
        let rules = self.sharing.lock().unwrap().rules.clone();
        Ok(json!({"rows":data["rows"],"rules":&*rules}))
    }
    pub(super) fn viewer(&self, contact: Contact) -> Result<Viewer> {
        let rules = self.sharing.lock().unwrap().rules.clone();
        let valid = if !rules.is_empty() && !contact.member.is_empty() {
            let path = self.store.lock().unwrap().path();
            if path.try_exists()? {
                let conn = rusqlite::Connection::open_with_flags(
                    path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )?;
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM members WHERE id=?1)",
                    [&contact.member],
                    |r| r.get::<_, bool>(0),
                )?
            } else {
                false
            }
        } else {
            false
        };
        Ok(Viewer {
            contact,
            rules,
            valid,
        })
    }
    pub(super) fn authorize(
        &self,
        peer: &str,
        epoch: usize,
        op: &str,
        path: &[String],
        req: &Value,
    ) -> Result<Viewer> {
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online && self.epoch.load(SeqCst) == epoch, "设备已下线");
        let contact = cfg
            .contacts
            .get(peer)
            .context("请让对方先在设备列表中为本机授权")?
            .clone();
        drop(cfg);
        let view = self.viewer(contact)?;
        view.check(op, path, req)?;
        Ok(view)
    }
}

// Require the actual directory entry spelling before resolving a path. This
// prevents case-insensitive or normalized path aliases bypassing an item rule.
pub(super) fn exact_entry(root: &cap_std::fs::Dir, top: &str) -> Result<()> {
    files::name(top)?;
    for item in root.entries()? {
        if item?.file_name() == std::ffi::OsStr::new(top) {
            return Ok(());
        }
    }
    bail!("共享项目不可用，请刷新")
}

// Called after ACL filtering, so neither totals nor searches leak inaccessible names.
pub(super) fn summary(mut data: Value, req: &Value) -> Value {
    if req["summary"] != true {
        return data;
    }
    let query = req["query"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let Some(rows) = data["rows"].as_array_mut() else {
        return data;
    };
    if !query.is_empty() {
        rows.retain(|r| {
            r["name"]
                .as_str()
                .is_some_and(|s| s.to_lowercase().contains(&query))
        });
    }
    let total = rows.len();
    rows.sort_unstable_by(|a, b| {
        b["folder"]
            .as_bool()
            .cmp(&a["folder"].as_bool())
            .then_with(|| a["name"].as_str().cmp(&b["name"].as_str()))
    });
    let offset = (req["offset"].as_u64().unwrap_or(0).min(total as u64)) as usize;
    rows.drain(..offset);
    rows.truncate(48);
    data["total"] = json!(total);
    data
}
