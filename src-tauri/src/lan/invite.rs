use super::*;
use clipboard_rs::{Clipboard, ClipboardContext};
use tauri::async_runtime::block_on;
use tauri_plugin_deep_link::DeepLinkExt;

const PREFIX: &str = "changji://join/";
const LIFETIME: i64 = 24 * 60 * 60;

#[derive(Debug, Clone, toasty::Model)]
struct Pass {
    #[key]
    id: String, // A digest, never the invitation itself.
    project: String,
    member: String,
    expires: i64,
    device: String,
    name: String,
    revoked: bool,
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
fn member<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    db["members"].as_array()?.iter().find(|m| m["id"] == id)
}
fn project<'a>(db: &'a Value, pid: &str) -> Result<&'a Value> {
    db["projects"]
        .as_array()
        .and_then(|a| a.iter().find(|p| p["id"] == pid && p["stage"] != "discard"))
        .context("项目不存在或已退回")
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
                passes: passes.into_iter().map(|p| (p.id.clone(), p)).collect(),
                hosts: hosts.into_iter().map(|h| (h.id.clone(), h)).collect(),
                pending: None,
            })
        })
    }
    fn issue(&mut self, pid: &str, mid: &str) -> Result<String> {
        let token = Uuid::new_v4().simple().to_string();
        let hash = digest(&token);
        let pass = block_on(
            Pass::create()
                .id(hash.as_str())
                .project(pid)
                .member(mid)
                .expires(now() + LIFETIME)
                .device("")
                .name("")
                .revoked(false)
                .exec(&mut self.db),
        )?;
        self.passes.insert(hash, pass);
        Ok(token)
    }
    fn redeem(&mut self, db: &Value, token: &str, peer: &str, name: &str) -> Result<Pass> {
        let p = self
            .passes
            .get_mut(&digest(token))
            .context("邀请链接无效")?;
        ensure!(!p.revoked, "邀请已被创建人撤销");
        ensure!(
            p.device.is_empty() || p.device == peer,
            "链接已由其他设备使用，请索取新链接"
        );
        ensure!(
            p.member.is_empty() || member(db, &p.member).is_some(),
            "关联成员已移除"
        );
        project(db, &p.project)?;
        if p.device.is_empty() {
            ensure!(p.expires > now(), "链接已过期，请联系创建人");
            block_on(p.update().device(peer).name(name).exec(&mut self.db))?;
        }
        Ok(p.clone())
    }
    pub fn has(&self, id: &str) -> bool {
        self.passes.values().any(|p| !p.revoked && p.device == id)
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
impl Lan {
    pub fn invite_action(&self, op: &str, v: &Value) -> Result<Value> {
        let pid = text(v, "pid")?;
        let db = self.store.lock().unwrap().load()?.db;
        if op == "revoke" {
            self.access.lock().unwrap().revoke(text(v, "key")?, pid)?;
            return Ok(Value::Null);
        }
        if op == "invites" {
            let access = self.access.lock().unwrap();
            let mut rows:Vec<_>=access.passes.values().filter(|p|p.project==pid&&!p.revoked&&(!p.device.is_empty()||p.expires>now())).map(|p|{
                json!({"key":p.id,"member":p.member,"name":p.name,"device":p.device,"expires":p.expires})
            }).collect();
            rows.sort_by_key(|v| std::cmp::Reverse(v["expires"].as_i64()));
            return Ok(json!(rows));
        }
        ensure!(self.online(), "请先上线");
        project(&db, pid)?;
        let mid = text(v, "member")?;
        ensure!(
            mid.is_empty() || member(&db, mid).is_some(),
            "请选择有效成员"
        );
        let ip = text(v, "ip")?.parse::<Ipv4Addr>()?;
        ensure!(
            local(ip) && (cfg!(test) || interfaces().iter().any(|(addr, _)| *addr == ip)),
            "请选择本机局域网地址"
        );
        let token = self.access.lock().unwrap().issue(pid, mid)?;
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
        Ok(json!({"name":cfg.name,"title":title}))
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
            .filter(|p| p.device == peer && !p.revoked)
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
            if p["stage"] == "discard" {
                continue;
            }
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
                    "day":t["day"],"end":t["end"],"notes":t["notes"],"done":t["done"],"helper":owner.is_none(),"name":who,"hours":t["hours"]}));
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

pub fn listen(app: &tauri::AppHandle, net: &Arc<Lan>) {
    let accept = {
        let net = net.clone();
        let app = app.clone();
        move |urls: Vec<tauri::Url>| {
            for url in urls {
                if parse(url.as_str()).is_ok() {
                    net.access.lock().unwrap().pending = Some(url.to_string());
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
    fn invitations_expire_bind_persist_and_revoke() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut access = Access::open(dir.path())?;
        let db = json!({"projects":[{"id":"p1","stage":"active"}],"members":[{"id":"m1"}]});
        let token = access.issue("p1", "m1")?;
        let host = "a".repeat(64);
        let url = format!("changji://join/{host}/192.168.0.20/{token}");
        assert_eq!(parse(&url)?.2, token);
        assert!(parse(&url.replace("192.168.0.20", "203.0.113.1")).is_err());
        assert!(parse(&format!("{url}/extra")).is_err());
        assert!(parse(&url.replace("changji://", "http://")).is_err());
        let expired = access.issue("p1", "m1")?;
        access.passes.get_mut(&digest(&expired)).unwrap().expires = now() - 1;
        assert!(access.redeem(&db, &expired, "first", "一").is_err());
        let mut no_member = db.clone();
        no_member["members"] = json!([]);
        assert!(access.redeem(&no_member, &token, "first", "一").is_err());
        access.redeem(&db, &token, "first", "一")?;
        access.remember_host(&host, "192.168.0.20".parse()?, "主机")?;
        drop(access);
        let mut access = Access::open(dir.path())?;
        assert_eq!(access.hosts[&host].name, "主机");
        assert!(access.has("first"));
        assert!(access.redeem(&db, &token, "second", "二").is_err());
        assert!(access.revoke(&digest(&token), "p2").is_err());
        access.revoke_device("first")?;
        drop(access);
        let mut access = Access::open(dir.path())?;
        assert!(!access.has("first"));
        assert!(access.redeem(&db, &token, "first", "一").is_err());
        Ok(())
    }
}
