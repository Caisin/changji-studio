mod permissions;
use super::*;
use clipboard_rs::{Clipboard, ClipboardContext};
use tauri::async_runtime::block_on;
use tauri_plugin_deep_link::DeepLinkExt;

const PREFIX: &str = "changji://join/";
const LIFETIME: i64 = 24 * 60 * 60;

#[derive(Debug, Clone, toasty::Model)]
struct Pass {
    #[key]
    id: String, // A domain-prefixed digest, never the invitation itself.
    project: String,
    member: String,
    expires: i64,
    device: String,
    name: String,
    revoked: bool,
}
// Preserve previously stored single-device passes. New links, redemptions
// and direct roster assignments have independent lifetimes and keys.
impl Pass {
    fn direct(&self) -> bool {
        self.id.starts_with("roster:")
    }
    fn link(&self) -> bool {
        self.id.starts_with("link:")
    }
    fn grants(&self, peer: &str, member: &str) -> bool {
        !self.revoked
            && if self.direct() {
                !member.is_empty() && self.member == member
            } else {
                !self.device.is_empty() && self.device == peer
            }
    }
}
#[derive(Debug, Clone, Serialize, toasty::Model)]
pub struct Host {
    #[key]
    pub id: String,
    pub name: String,
    pub ip: String,
}
pub struct Access {
    db: toasty::Db,
    rules: rusqlite::Connection,
    passes: HashMap<String, Pass>,
    pub hosts: HashMap<String, Host>,
    pub pending: Option<String>,
}
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn roster_key(pid: &str, mid: &str) -> String {
    format!("roster:{}", digest(&json!([pid, mid]).to_string()))
}
fn member<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    db["members"].as_array()?.iter().find(|m| m["id"] == id)
}
fn project<'a>(db: &'a Value, pid: &str) -> Result<&'a Value> {
    db["projects"]
        .as_array()
        .and_then(|a| {
            a.iter()
                .find(|p| p["id"] == pid && p["stage"] != "discard" && p["deletedAt"].is_null())
        })
        .context("项目不存在、已退回或已删除")
}
pub fn parse(link: &str) -> Result<(&str, Ipv4Addr, &str)> {
    let mut parts = link
        .trim()
        .strip_prefix(PREFIX)
        .context("请粘贴场记统筹项目邀请链接")?
        .split('/');
    let (Some(host), Some(ip), Some(token), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        bail!("邀请链接格式错误")
    };
    let ip = ip.parse::<Ipv4Addr>()?;
    ensure!(
        host.len() == 64
            && token.len() == 32
            && host
                .bytes()
                .chain(token.bytes())
                .all(|b| b.is_ascii_hexdigit())
            && local(ip),
        "无效的局域网邀请"
    );
    Ok((host, ip, token))
}
impl Access {
    pub fn open(home: &Path) -> Result<Self> {
        block_on(async {
            let path = home.join("project-access.sqlite3");
            let new = !path.try_exists()?;
            let mut db = toasty::Db::builder()
                .models(toasty::models!(Pass, Host))
                .build(toasty_driver_sqlite::Sqlite::open(&path))
                .await?;
            if new {
                db.push_schema().await?;
            }
            let passes: Vec<Pass> = Pass::all().exec(&mut db).await?;
            let hosts: Vec<Host> = Host::all().exec(&mut db).await?;
            Ok(Self {
                db,
                rules: permissions::open(&path)?,
                passes: passes.into_iter().map(|p| (p.id.clone(), p)).collect(),
                hosts: hosts.into_iter().map(|h| (h.id.clone(), h)).collect(),
                pending: None,
            })
        })
    }
    fn insert(
        &mut self,
        id: &str,
        pid: &str,
        mid: &str,
        device: &str,
        name: &str,
        expires: i64,
    ) -> Result<Pass> {
        let row = block_on(
            Pass::create()
                .id(id)
                .project(pid)
                .member(mid)
                .device(device)
                .name(name)
                .expires(expires)
                .revoked(false)
                .exec(&mut self.db),
        )?;
        self.passes.insert(id.to_owned(), row.clone());
        Ok(row)
    }
    fn issue(&mut self, pid: &str) -> Result<String> {
        let token = Uuid::new_v4().simple().to_string();
        let key = format!("link:{}", digest(&token));
        self.insert(&key, pid, "", "", "", now() + LIFETIME)?;
        Ok(token)
    }
    fn add_member(&mut self, pid: &str, mid: &str) -> Result<()> {
        let key = roster_key(pid, mid);
        if let Some(p) = self.passes.get_mut(&key) {
            if p.revoked {
                block_on(p.update().revoked(false).exec(&mut self.db))?;
            }
        } else {
            self.insert(&key, pid, mid, "", "", 0)?;
        }
        Ok(())
    }
    fn redeem(&mut self, db: &Value, token: &str, peer: &str, name: &str) -> Result<Pass> {
        let key = format!("link:{}", digest(token));
        let link = self
            .passes
            .get(&key)
            .context("链接无效，请使用新版多人邀请链接")?;
        ensure!(!link.revoked, "此邀请已被创建人停用");
        ensure!(link.expires > now(), "邀请已过期，请联系创建人");
        let pid = link.project.clone();
        project(db, &pid)?;
        let join_key = format!("joined:{}", digest(&json!([key, peer]).to_string()));
        if let Some(old) = self.passes.get(&join_key) {
            ensure!(!old.revoked, "已被移除，请向创建人索取新链接");
            return Ok(old.clone());
        }
        if let Some(old) = self
            .passes
            .values()
            .find(|r| r.device == peer && r.project == pid && !r.revoked)
        {
            return Ok(old.clone());
        }
        self.insert(&join_key, &pid, "", peer, name, 0)
    }
    pub fn has(&self, id: &str, member: &str) -> bool {
        self.passes.values().any(|p| p.grants(id, member))
    }
    fn revoke(&mut self, key: &str, pid: &str) -> Result<()> {
        let p = self.passes.get_mut(key).context("邀请不存在")?;
        ensure!(p.project == pid, "邀请与项目不符");
        block_on(p.update().revoked(true).exec(&mut self.db))?;
        Ok(())
    }
    pub fn revoke_device(&mut self, id: &str) -> Result<()> {
        for p in self
            .passes
            .values_mut()
            .filter(|p| p.device == id && !p.revoked)
        {
            block_on(p.update().revoked(true).exec(&mut self.db))?;
        }
        Ok(())
    }
    pub fn remember_host(&mut self, id: &str, ip: Ipv4Addr, name: &str) -> Result<()> {
        let ip = ip.to_string();
        if let Some(h) = self.hosts.get_mut(id) {
            if h.name == name && h.ip == ip {
                return Ok(());
            }
            block_on(h.update().name(name).ip(ip.as_str()).exec(&mut self.db))?;
        } else {
            let h = block_on(
                Host::create()
                    .id(id)
                    .name(name)
                    .ip(ip.as_str())
                    .exec(&mut self.db),
            )?;
            self.hosts.insert(id.to_owned(), h);
        }
        Ok(())
    }
}
enum BatchTarget<'a> {
    Member(&'a str),
    Project(&'a str),
}

impl Lan {
    pub fn invite_action(&self, op: &str, v: &Value) -> Result<Value> {
        if matches!(op, "member_rights" | "batch_rights" | "batch_members") {
            let store = self.store.lock().unwrap();
            let db = store.load()?.db;
            let target = if op == "batch_members" {
                let pid = text(v, "pid")?;
                project(&db, pid)?;
                BatchTarget::Project(pid)
            } else {
                let mid = text(v, "member")?;
                ensure!(
                    !mid.is_empty() && member(&db, mid).is_some(),
                    "成员已移除，请重新选择"
                );
                BatchTarget::Member(mid)
            };
            let mut access = self.access.lock().unwrap();
            let cfg = self.config.lock().unwrap();
            return access.batch_rights(&db, &cfg, target, (op != "member_rights").then_some(v));
        }
        let pid = text(v, "pid")?;
        let db = self.store.lock().unwrap().load()?.db;
        if op == "revoke" {
            let mut access = self.access.lock().unwrap();
            access.revoke(text(v, "key")?, pid)?;
            access.prune_rules(&self.config.lock().unwrap())?;
            return Ok(Value::Null);
        }
        if op == "set_rights" {
            project(&db, pid)?;
            let access = self.access.lock().unwrap();
            let cfg = self.config.lock().unwrap();
            access.set_rights(&db, &cfg, pid, v)?;
            return Ok(Value::Null);
        }
        if op == "invites" {
            let access = self.access.lock().unwrap();
            let cfg = self.config.lock().unwrap();
            let mut rows:Vec<_>=access.passes.values().filter(|p|p.project==pid&&!p.revoked&&
                (p.direct()||!p.device.is_empty()||(p.link()&&p.expires>now()))).map(|p|{
                let grant=cfg.contacts.get(&p.device);
                let mid=if p.member.is_empty(){grant.map(|c|c.member.as_str()).unwrap_or("")}else{&p.member};
                let kind=if p.direct(){"member"}else if p.link(){"link"}else{"device"};
                let name=grant.filter(|c|!c.alias.is_empty()).map(|c|&c.alias).unwrap_or(&p.name);
                let rights=access.rights(pid,&p.device,mid)?;
                Ok(json!({"key":p.id,"kind":kind,"member":mid,"name":name,"device":p.device,"expires":p.expires,"rights":rights}))
            }).collect::<Result<Vec<_>>>()?;
            rows.sort_by(|a, b| {
                b["expires"]
                    .as_i64()
                    .cmp(&a["expires"].as_i64())
                    .then(a["key"].as_str().cmp(&b["key"].as_str()))
            });
            return Ok(json!(rows));
        }
        project(&db, pid)?;
        if op == "add_members" {
            let ids: Vec<String> = serde_json::from_value(v["members"].clone())?;
            ensure!(
                !ids.is_empty() && ids.iter().all(|mid| member(&db, mid).is_some()),
                "请先选择有效成员"
            );
            let mut access = self.access.lock().unwrap();
            for mid in ids {
                access.add_member(pid, &mid)?;
            }
            return Ok(Value::Null);
        }
        ensure!(self.online(), "请先上线");
        let ip = text(v, "ip")?.parse::<Ipv4Addr>()?;
        ensure!(
            local(ip) && (cfg!(test) || interfaces().iter().any(|(addr, _)| *addr == ip)),
            "请选择本机局域网地址"
        );
        let token = self.access.lock().unwrap().issue(pid)?;
        let link = format!("{PREFIX}{}/{ip}/{token}", self.key.id);
        let copied = !cfg!(test)
            && ClipboardContext::new()
                .and_then(|ctx| ctx.set_text(link.clone()))
                .is_ok();
        Ok(json!({"link":link,"copied":copied}))
    }
    pub fn redeem(&self, peer: &str, ip: Ipv4Addr, req: &Value) -> Result<Value> {
        let name = short(text(req, "sender")?)?;
        let db = self.store.lock().unwrap().load()?.db;
        let invite = self
            .access
            .lock()
            .unwrap()
            .redeem(&db, text(req, "token")?, peer, &name)?;
        self.remember(ip, peer, &name)?;
        let mut cfg = self.config.lock().unwrap();
        if !cfg.contacts.contains_key(peer) {
            cfg.save(Contact {
                id: peer.into(),
                member: String::new(),
                alias: name.clone(),
                inbox: false,
                access: 0,
            })?;
        }
        let title = text(project(&db, &invite.project)?, "title")?;
        self.event(format!("{name} 加入了「{title}」"));
        Ok(json!({"studio":self.studio_label(&cfg.name),"name":cfg.name,"title":title}))
    }

    pub fn board(&self, peer: &str, req: &Value, epoch: usize) -> Result<Value> {
        let mut store = self.store.lock().unwrap();
        let mut db = store.load()?.db;
        // Lock membership through the commit so revocation cannot race a progress report.
        let access = self.access.lock().unwrap();
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online && self.epoch.load(SeqCst) == epoch, "设备已下线");
        let default_member = cfg
            .contacts
            .get(peer)
            .map(|c| c.member.as_str())
            .unwrap_or("");
        let mut grants: HashMap<&str, HashSet<&str>> = HashMap::new();
        for pass in access
            .passes
            .values()
            .filter(|p| p.grants(peer, default_member))
        {
            let mid = if pass.member.is_empty() {
                default_member
            } else {
                pass.member.as_str()
            };
            if !pass.member.is_empty() && member(&db, mid).is_none() {
                continue;
            }
            grants.entry(&pass.project).or_default().insert(mid);
        }
        let mut projects = vec![];
        let mut items = vec![];
        let mut positions = HashMap::new();
        let mut completed = 0;
        let mut episodes = 0u64;
        for p in db["projects"].as_array().context("工作室不可用")? {
            let pid = text(p, "id")?;
            let Some(mids) = grants.get(pid) else {
                continue;
            };
            if p["stage"] == "discard" || !p["deletedAt"].is_null() {
                continue;
            }
            let rights = access.rights(pid, peer, default_member)?;
            episodes += p["episodes"].as_u64().unwrap_or(0);
            projects.push(
                json!({"id":pid,"title":p["title"],"code":p["code"],"episodes":p["episodes"],
                "stage":p["stage"],"start":p["start"],"film":p["film"]}),
            );
            if p["stage"] != "active" {
                continue;
            }
            for (index, t) in db["tasks"]
                .as_array()
                .context("任务不可用")?
                .iter()
                .enumerate()
                .filter(|(_, t)| t["pid"] == pid)
            {
                let matches = |id: &str| {
                    !id.is_empty()
                        && mids.contains(id)
                        && member(&db, id).is_some_and(|m| m["group"] == t["group"])
                };
                let owner = t["assignee"].as_str().filter(|mid| matches(mid));
                let Some(mid) = owner.or_else(|| {
                    t["helpers"]
                        .as_array()?
                        .iter()
                        .filter_map(Value::as_str)
                        .find(|m| matches(m))
                }) else {
                    continue;
                };
                let who = text(member(&db, mid).context("成员已移除")?, "name")?.to_owned();
                if t["done"] == true {
                    completed += 1
                }
                positions.insert(
                    text(t, "id")?.to_owned(),
                    (index, who.clone(), text(p, "title")?.to_owned()),
                );
                items.push(json!({"id":t["id"],"pid":pid,"title":p["title"],"code":p["code"],"step":t["step"],
                    "day":t["day"],"end":t["end"],"notes":t["notes"],"done":t["done"],"report":rights.report,"helper":owner.is_none(),"name":who,"hours":t["hours"]}));
            }
        }
        ensure!(!projects.is_empty(), "暂无已授权的项目，邀请可能已撤销");
        let rev = digest(&json!([projects, items]).to_string());
        if req["op"] != "report" {
            return Ok(
                json!({"rev":rev,"projects":projects,"rows":items,"stats":{"projects":projects.len(),"episodes":episodes,"tasks":items.len(),"completed":completed}}),
            );
        }
        ensure!(req["rev"] == rev, "任务已变化，请刷新后重试");
        let (pos, who, title) = positions
            .get(text(req, "task")?)
            .context("只能修改已加入项目中分给本人的任务")?;
        ensure!(
            access
                .rights(text(&db["tasks"][*pos], "pid")?, peer, default_member)?
                .report,
            "管理员已关闭本人进度回报"
        );
        ensure!(
            req["done"].is_boolean() && text(req, "notes")?.chars().count() <= 2000,
            "请检查进度和备注"
        );
        let label = format!(
            "局域网 · {who} · {title} · {} · {}",
            text(&db["tasks"][*pos], "day")?,
            if req["done"] == true {
                "完成"
            } else {
                "进行中"
            }
        );
        db["tasks"][*pos]["done"] = req["done"].clone();
        db["tasks"][*pos]["notes"] = req["notes"].clone();
        let logs = db["logs"].as_array_mut().context("日志不可用")?;
        logs.insert(0,json!({"time":chrono::Local::now().format("%Y/%m/%d %H:%M:%S").to_string(),"text":label}));
        logs.truncate(1500);
        let pending = std::mem::take(&mut store.pending);
        let saved = store.commit(db, None, None);
        store.pending = pending;
        let saved = saved?;
        self.changes.fetch_add(1, SeqCst);
        self.event(label);
        Ok(json!({"ok":true,"warning":saved["warning"]}))
    }
}

pub fn listen(app: &tauri::AppHandle) {
    let accept = {
        let app = app.clone();
        move |urls: Vec<tauri::Url>| {
            for url in urls {
                if parse(url.as_str()).is_ok() {
                    if let Ok(net) = app.state::<App>().net() {
                        net.access.lock().unwrap().pending = Some(url.to_string());
                    }
                    tray::reveal(&app);
                }
            }
        }
    };
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        accept(urls);
    }
    app.deep_link().on_open_url(move |e| accept(e.urls()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn batch_rights_are_atomic_scoped_and_persistent() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut access = Access::open(dir.path())?;
        let mut cfg = block_on(Settings::open(dir.path()))?;
        let db = json!({"projects":[{"id":"p1","stage":"active"},{"id":"p2","stage":"pool"},{"id":"p3","stage":"done"},{"id":"p4","stage":"discard"},{"id":"p5","stage":"pool","deletedAt":"2026-01-01"}],"members":[{"id":"m1"},{"id":"m2"}]});
        access.add_member("p1", "m1")?;
        access.add_member("p3", "m1")?;
        access.add_member("p1", "m2")?;
        let token = access.issue("p3")?;
        access.redeem(&db, &token, "device", "成员设备")?;
        cfg.save(Contact {
            id: "device".into(),
            member: "m1".into(),
            alias: "成员设备".into(),
            access: 0,
            inbox: false,
        })?;
        access.revoke(&roster_key("p3", "m1"), "p3")?;
        let read =
            |a: &mut Access, mid: &str| a.batch_rights(&db, &cfg, BatchTarget::Member(mid), None);
        let before = read(&mut access, "m1")?;
        assert_eq!(before.as_object().unwrap().len(), 2);
        let other = read(&mut access, "m2")?;
        let ro = json!({"report":false,"details":false,"edit":false,"team":false,"deliver":false,"assign":false,"export":false});
        let payload = json!({"projects":[{"id":"p1","before":before["p1"]},{"id":"p2","before":null}],"rights":ro});
        let save = |a: &mut Access, v: &Value| {
            a.batch_rights(&db, &cfg, BatchTarget::Member("m1"), Some(v))
        };
        for pid in ["p1", "p4", "p5", "missing"] {
            let mut invalid = payload.clone();
            invalid["projects"][1]["id"] = json!(pid);
            assert!(save(&mut access, &invalid).is_err());
        }
        let mut invalid = payload.clone();
        invalid["rights"]["assign"] = json!(true);
        assert!(save(&mut access, &invalid).is_err());
        access.rules.execute_batch("CREATE TEMP TRIGGER reject_batch BEFORE INSERT ON project_permissions BEGIN SELECT RAISE(ABORT, 'test rollback'); END;")?;
        assert!(save(&mut access, &payload).is_err());
        let members =
            json!({"members":[{"id":"m1","before":null},{"id":"m2","before":null}],"rights":ro});
        assert!(access
            .batch_rights(&db, &cfg, BatchTarget::Project("p2"), Some(&members))
            .is_err());
        assert_eq!(read(&mut access, "m2")?, other);
        assert_eq!(read(&mut access, "m1")?, before);
        assert_eq!(
            access
                .rules
                .query_row("SELECT count(*) FROM passes WHERE project='p2'", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            0
        );
        access.rules.execute_batch("DROP TRIGGER reject_batch;")?;
        let result = save(&mut access, &payload)?;
        assert_eq!(result["p1"], ro);
        assert_eq!(result["p2"], ro);
        assert_eq!(result["p3"], before["p3"]);
        assert!(save(&mut access, &payload).is_err());
        assert_eq!(read(&mut access, "m2")?, other);
        save(
            &mut access,
            &json!({"projects":[{"id":"p3","before":before["p3"]}],"rights":ro}),
        )?;
        let members = json!({"members":[{"id":"m1","before":ro},{"id":"m2","before":null}],"rights":before["p3"]});
        access.batch_rights(&db, &cfg, BatchTarget::Project("p3"), Some(&members))?;
        assert!(access.passes[&roster_key("p3", "m1")].revoked);
        assert_eq!(read(&mut access, "m1")?["p3"], before["p3"]);
        assert_eq!(read(&mut access, "m2")?["p3"], before["p3"]);
        drop(access);
        let mut access = Access::open(dir.path())?;
        assert_eq!(
            read(&mut access, "m1")?,
            json!({"p1":ro,"p2":ro,"p3":before["p3"]})
        );
        assert_eq!(
            read(&mut access, "m2")?,
            json!({"p1":other["p1"],"p3":before["p3"]})
        );
        access.revoke(&roster_key("p2", "m1"), "p2")?;
        assert!(read(&mut access, "m1")?.get("p2").is_none());
        save(
            &mut access,
            &json!({"projects":[{"id":"p2","before":null}],"rights":ro}),
        )?;
        assert_eq!(read(&mut access, "m1")?["p2"], ro);
        Ok(())
    }
    #[test]
    fn batch_revoke_closes_all_member_paths_and_rolls_back_on_error() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut access = Access::open(dir.path())?;
        let mut cfg = block_on(Settings::open(dir.path()))?;
        let db = json!({"projects":[{"id":"p1","stage":"active"},{"id":"p2","stage":"pool"}],"members":[{"id":"m1"},{"id":"m2"},{"id":"m3"}]});
        let token = access.issue("p1")?;
        for (device, mid) in [
            ("a", "m1"),
            ("b", "m1"),
            ("c", "m2"),
            ("d", "m3"),
            ("e", ""),
        ] {
            access.redeem(&db, &token, device, device)?;
            if !mid.is_empty() {
                cfg.save(Contact {
                    id: device.into(),
                    member: mid.into(),
                    alias: device.into(),
                    access: 0,
                    inbox: false,
                })?;
            }
        }
        access.add_member("p1", "m1")?;
        access.add_member("p2", "m1")?;
        let ro = json!({"report":false,"details":false,"edit":false,"team":false,"deliver":false,"assign":false,"export":false});
        let apply = |a: &mut Access, v: &Value| {
            a.batch_rights(&db, &cfg, BatchTarget::Project("p1"), Some(v))
        };
        let before = access.batch_rights(&db, &cfg, BatchTarget::Project("p1"), None)?;
        let grant = json!({"members":[{"id":"m1","before":before["m1"]},{"id":"m2","before":before["m2"]}],"rights":ro});
        apply(&mut access, &grant)?;
        let remove =
            json!({"members":[{"id":"m1","before":ro},{"id":"m2","before":ro}],"revoke":true});
        let mut stale = remove.clone();
        stale["members"][1]["before"] = before["m2"].clone();
        assert!(apply(&mut access, &stale).is_err());
        let mut conflict = remove.clone();
        conflict["rights"] = ro.clone();
        assert!(apply(&mut access, &conflict).is_err());
        access.rules.execute_batch("CREATE TEMP TRIGGER reject_remove BEFORE DELETE ON project_permissions BEGIN SELECT RAISE(ABORT, 'test rollback'); END;")?;
        assert!(apply(&mut access, &remove).is_err());
        assert!(access.has("c", "m2"));
        assert_eq!(
            access
                .rules
                .query_row("SELECT count(*) FROM passes WHERE revoked=1", [], |r| r
                    .get::<_, i64>(0))?,
            0
        );
        access.rules.execute_batch("DROP TRIGGER reject_remove;")?;
        assert_eq!(apply(&mut access, &remove)?, json!({"m3":before["m3"]}));
        assert!(!access.has("c", "m2"));
        assert!(apply(&mut access, &remove).is_err());
        drop(access);
        let mut access = Access::open(dir.path())?;
        for device in ["a", "b", "c"] {
            assert!(!access.has(device, ""));
            assert!(access.redeem(&db, &token, device, device).is_err());
        }
        assert!(access.has("d", "m3") && access.has("e", ""));
        access.redeem(&db, &token, "new", "新设备")?;
        assert_eq!(
            access.batch_rights(&db, &cfg, BatchTarget::Member("m1"), None)?,
            json!({"p2":before["m1"]})
        );
        access.add_member("p1", "m1")?;
        assert_eq!(json!(access.rights("p1", "", "m1")?), before["m1"]);
        Ok(())
    }
    #[test]
    fn multi_use_link_and_roster_survive_reopen() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut access = Access::open(dir.path())?;
        let db = json!({"projects":[{"id":"p1","stage":"active"}],"members":[{"id":"m1"}]});
        let token = access.issue("p1")?;
        let host = "a".repeat(64);
        let url = format!("changji://join/{host}/192.168.0.20/{token}");
        assert_eq!(parse(&url)?.2, token);
        assert!(parse(&url.replace("192.168.0.20", "203.0.113.1")).is_err());
        assert!(parse(&format!("{url}/extra")).is_err());
        assert!(parse(&url.replace("changji://", "http://")).is_err());
        let expired = access.issue("p1")?;
        access
            .passes
            .get_mut(&format!("link:{}", digest(&expired)))
            .unwrap()
            .expires = now() - 1;
        assert!(access.redeem(&db, &expired, "first", "一").is_err());
        access.redeem(&db, &token, "first", "一")?;
        access.redeem(&db, &token, "first", "一")?;
        access.redeem(&db, &token, "second", "二")?;
        assert_eq!(
            access
                .passes
                .values()
                .filter(|p| !p.device.is_empty())
                .count(),
            2
        );
        access.add_member("p1", "m1")?;
        access.add_member("p1", "m1")?;
        access.remember_host(&host, "192.168.0.20".parse()?, "主机")?;
        drop(access);
        let mut access = Access::open(dir.path())?;
        assert_eq!(access.hosts[&host].name, "主机");
        assert!(access.has("first", "") && access.has("second", "") && access.has("third", "m1"));
        assert!(!access.has("third", "m2"));
        access.revoke_device("first")?;
        assert!(!access.has("first", ""));
        assert!(access.redeem(&db, &token, "first", "一").is_err());
        access.redeem(&db, &token, "fourth", "四")?;
        let key = format!("link:{}", digest(&token));
        assert!(access.revoke(&key, "p2").is_err());
        access.revoke(&key, "p1")?;
        drop(access);
        let mut access = Access::open(dir.path())?;
        assert!(access.redeem(&db, &token, "new", "五").is_err());
        assert!(access.has("second", "") && access.has("fourth", ""));
        assert_eq!(access.passes.values().filter(|p| p.direct()).count(), 1);
        Ok(())
    }
}
