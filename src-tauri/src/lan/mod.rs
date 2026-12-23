use super::*;
use config::{Contact, Settings};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        atomic::{AtomicUsize, Ordering::SeqCst},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
use wire::{Channel, Identity};
pub mod client;
mod config;
mod files;
mod tray;
mod wire;
pub use tray::{close, setup};
const PORT: u16 = 46271;
const TTL: u64 = 14;
struct Seen {
    ip: Ipv4Addr,
    name: String,
    at: Instant,
}
pub struct Lan {
    #[cfg(test)]
    test_port: AtomicUsize,
    home: PathBuf,
    key: Identity,
    config: Mutex<Settings>,
    store: Arc<Mutex<Store>>,
    peers: Mutex<HashMap<String, Seen>>,
    epoch: AtomicUsize,
    active: AtomicUsize,
    changes: AtomicUsize,
    events: Mutex<Vec<String>>,
    progress: Mutex<Value>,
    file_lock: Mutex<()>,
    outgoing: Mutex<()>,
}
fn short(s: &str) -> Result<String> {
    ensure!(
        s.trim().chars().count() <= 40 && !s.chars().any(char::is_control),
        "名称最多 40 字，不能含控制字符"
    );
    Ok(s.trim().to_string())
}
fn local(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local() || ip.is_loopback()
}
fn interfaces() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| {
            if let if_addrs::IfAddr::V4(v) = i.addr {
                if !v.ip.is_loopback() && local(v.ip) {
                    return Some((v.ip, v.broadcast.unwrap_or(Ipv4Addr::BROADCAST)));
                }
            }
            None
        })
        .collect()
}
impl Lan {
    fn new(home: PathBuf, store: Arc<Mutex<Store>>) -> Result<Arc<Self>> {
        let config = tauri::async_runtime::block_on(Settings::open(&home))?;
        Ok(Arc::new(Self {
            #[cfg(test)]
            test_port: AtomicUsize::new(PORT as usize),
            key: Identity::load(&home)?,
            home,
            store,
            config: Mutex::new(config),
            peers: Mutex::new(HashMap::new()),
            epoch: AtomicUsize::new(0),
            active: AtomicUsize::new(0),
            changes: AtomicUsize::new(0),
            events: Mutex::new(vec![]),
            progress: Mutex::new(Value::Null),
            file_lock: Mutex::new(()),
            outgoing: Mutex::new(()),
        }))
    }
    fn event(&self, s: String) {
        let mut items = self.events.lock().unwrap();
        items.insert(
            0,
            format!("{}  {}", chrono::Local::now().format("%H:%M:%S"), s),
        );
        items.truncate(50);
    }
    pub fn online(&self) -> bool {
        self.config.lock().unwrap().online
    }
    fn remember(&self, ip: Ipv4Addr, id: &str, name: &str) -> Result<()> {
        ensure!(
            local(ip)
                && id != self.key.id
                && id.len() == 64
                && id.bytes().all(|b| b.is_ascii_hexdigit())
        );
        let name = short(name)?;
        ensure!(!name.is_empty());
        let mut seen = self.peers.lock().unwrap();
        seen.retain(|_, v| v.at.elapsed().as_secs() < TTL);
        ensure!(seen.len() < 256 || seen.contains_key(id));
        seen.insert(
            id.into(),
            Seen {
                ip,
                name,
                at: Instant::now(),
            },
        );
        Ok(())
    }
    fn status(&self) -> Value {
        let config = self.config.lock().unwrap();
        let seen = self.peers.lock().unwrap();
        let mut peers = vec![];
        let mut ids: Vec<_> = seen.keys().chain(config.contacts.keys()).collect();
        ids.sort();
        ids.dedup();
        for id in ids {
            let found = seen
                .get(id)
                .filter(|v| config.online && v.at.elapsed().as_secs() < TTL);
            let row = config.contacts.get(id);
            if found.is_none() && row.is_none() {
                continue;
            }
            peers.push(json!({"id":id,"name":found.map(|v|v.name.as_str()),"ip":found.map(|v|v.ip),"grant":row}));
        }
        json!({"id":self.key.id,"name":config.name,"online":config.online,"ips":interfaces().into_iter().map(|v|v.0).collect::<Vec<_>>(),
        "peers":peers,"events":*self.events.lock().unwrap(),"progress":*self.progress.lock().unwrap(),"changes":self.changes.load(SeqCst)})
    }
    fn profile(self: &Arc<Self>, name: &str, online: bool) -> Result<()> {
        let name = short(name)?;
        ensure!(!name.is_empty(), "请填写本机名称");
        let mut cfg = self.config.lock().unwrap();
        if !online {
            self.epoch.fetch_add(1, SeqCst);
            self.peers.lock().unwrap().clear();
            cfg.online = false;
            return cfg.set(name, false);
        }
        if cfg.online {
            return cfg.set(name, true);
        }
        let addr = (Ipv4Addr::UNSPECIFIED, PORT);
        let mut sockets = None;
        for _ in 0..6 {
            if let (Ok(t), Ok(u)) = (TcpListener::bind(addr), UdpSocket::bind(addr)) {
                sockets = Some((t, u));
                break;
            }
            thread::sleep(Duration::from_millis(60));
        }
        let (listener, udp) =
            sockets.context("无法开启局域网，请检查 TCP 和 UDP 46271 端口是否已占用")?;
        udp.set_broadcast(true)?;
        udp.set_nonblocking(true)?;
        listener.set_nonblocking(true)?;
        cfg.set(name, true)?;
        let epoch = self.epoch.fetch_add(1, SeqCst) + 1;
        let server = self.clone();
        thread::spawn(move || server.listen(listener, udp, epoch));
        Ok(())
    }
    fn beacon(&self, ip: Ipv4Addr, buf: &[u8]) -> Result<()> {
        let v: Value = serde_json::from_slice(buf)?;
        ensure!(v["protocol"] == "changji-1");
        self.remember(ip, text(&v, "id")?, text(&v, "name")?)
    }
    fn listen(self: Arc<Self>, listener: TcpListener, udp: UdpSocket, epoch: usize) {
        let mut due = Instant::now();
        while self.epoch.load(SeqCst) == epoch {
            if Instant::now() >= due {
                let data=json!({"protocol":"changji-1","id":self.key.id,"name":self.config.lock().unwrap().name}).to_string();
                let mut addrs: HashSet<_> = interfaces().into_iter().map(|v| v.1).collect();
                addrs.insert(Ipv4Addr::BROADCAST);
                for ip in addrs {
                    let _ = udp.send_to(data.as_bytes(), (ip, PORT));
                }
                due = Instant::now() + Duration::from_secs(3);
            }
            let mut buf = [0; 1024];
            for _ in 0..32 {
                let Ok((size, addr)) = udp.recv_from(&mut buf) else {
                    break;
                };
                if let IpAddr::V4(ip) = addr.ip() {
                    let _ = self.beacon(ip, &buf[..size]);
                }
            }
            if let Ok((tcp, addr)) = listener.accept() {
                if let IpAddr::V4(ip) = addr.ip() {
                    if local(ip) && self.active.load(SeqCst) < 12 {
                        let net = self.clone();
                        net.active.fetch_add(1, SeqCst);
                        thread::spawn(move || {
                            if let Ok(mut ch) = Channel::start(tcp, &net.key, false) {
                                if let Err(e) = net.serve(&mut ch, ip, epoch) {
                                    let _ = ch.send(json!({"error":e.to_string()}));
                                }
                            }
                            net.active.fetch_sub(1, SeqCst);
                        });
                    }
                }
            }
            thread::sleep(Duration::from_millis(45));
        }
    }
    fn allow(&self, peer: &str, op: &str, epoch: usize) -> Result<Contact> {
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online && self.epoch.load(SeqCst) == epoch, "设备已下线");
        let row = cfg
            .contacts
            .get(peer)
            .context("请让对方先在设备列表中为本机授权")?;
        match op {
            "tasks" | "report" => ensure!(!row.member.is_empty(), "请让对方关联分组成员"),
            "send" => ensure!(row.inbox, "对方未开启收件"),
            "list" | "get" => ensure!(row.access >= 1, "对方未开放共享目录"),
            "put" | "mkdir" | "rename" | "trash" => ensure!(row.access == 2, "需要共享读写权限"),
            _ => bail!("不支持此操作"),
        }
        Ok(row.clone())
    }
    fn serve(&self, ch: &mut Channel, ip: Ipv4Addr, epoch: usize) -> Result<()> {
        let req = ch.recv()?;
        let peer = ch.peer.clone();
        let op = text(&req, "op")?;
        ensure!(
            self.epoch.load(SeqCst) == epoch && self.online(),
            "设备已下线"
        );
        if op == "hello" {
            self.remember(ip, &peer, text(&req, "sender")?)?;
            let cfg = self.config.lock().unwrap();
            let grant = cfg.contacts.get(&peer);
            return ch.send(json!({"name":cfg.name,"access":grant.map_or(0,|c|c.access),
             "inbox":grant.is_some_and(|c|c.inbox),"tasks":grant.is_some_and(|c|!c.member.is_empty())}));
        }
        let grant = self.allow(&peer, op, epoch)?;
        if matches!(op, "tasks" | "report") {
            return ch.send(self.tasks(&grant, &req, epoch)?);
        }
        let dir = if op == "send" {
            let d = files::base(&self.home, files::INBOX)?;
            let folder = &peer[..16];
            if !d.try_exists(folder)? {
                d.create_dir(folder)?;
            }
            files::walk(d, &[folder.into()])?
        } else {
            let path: Vec<String> = serde_json::from_value(req["path"].clone())?;
            files::walk(files::base(&self.home, files::SHARE)?, &path)?
        };
        let check = |_: u64| self.allow(&peer, op, epoch).map(|_| ());
        match op {
            "list" => return ch.send(files::list(&dir)?),
            "get" => {
                let (file, len) = files::get(&dir, text(&req, "name")?)?;
                ch.send(json!({"size":len}))?;
                return files::send(file, ch, len, check);
            }
            "put" | "send" => {
                let name = files::name(text(&req, "name")?)?;
                let len = req["size"].as_u64().context("文件大小无效")?;
                ensure!(!dir.try_exists(name)?, "已有同名文件，未覆盖");
                ch.send(json!({"ready":true}))?;
                files::receive(&dir, name, ch, len, check)?;
            }
            _ => {
                let _guard = self.file_lock.lock().unwrap();
                files::change(&self.home, &dir, op, &req)?;
            }
        }
        let who = if grant.alias.is_empty() {
            &peer[..12]
        } else {
            grant.alias.as_str()
        };
        let verb = match op {
            "send" => "发来文件",
            "put" => "上传",
            "mkdir" => "新建目录",
            "rename" => "重命名",
            _ => "移到回收站",
        };
        self.event(format!("{who} · {verb} · {}", text(&req, "name")?));
        ch.send(json!({"ok":true}))
    }
    fn tasks(&self, grant: &Contact, req: &Value, epoch: usize) -> Result<Value> {
        let mut store = self.store.lock().unwrap();
        let mut db = store.load()?.db;
        let member = db["members"]
            .as_array()
            .and_then(|m| m.iter().find(|v| v["id"] == grant.member))
            .context("关联成员已失效，请联系工作室重新关联")?
            .clone();
        let visible = |t: &&Value| {
            t["group"] == member["group"]
                && (t["assignee"] == grant.member
                    || t["helpers"]
                        .as_array()
                        .is_some_and(|a| a.contains(&member["id"])))
        };
        let tasks = db["tasks"].as_array().context("任务数据不可用")?;
        if req["op"] == "report" {
            ensure!(req["rev"] == db["rev"], "任务已变化，请刷新后重试");
            let pos = tasks
                .iter()
                .position(|t| visible(&t) && t["id"] == req["task"])
                .context("只能更新分给自己的任务")?;
            let project = db["projects"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == tasks[pos]["pid"])
                .context("项目不存在")?;
            ensure!(project["stage"] == "active", "仅制作中项目允许回报进度");
            ensure!(
                req["done"].is_boolean() && text(req, "notes")?.chars().count() <= 2000,
                "请检查进度和备注"
            );
            let label = format!(
                "局域网 · {} · {} · {} · {}",
                text(&member, "name")?,
                text(project, "title")?,
                text(&tasks[pos], "day")?,
                if req["done"] == true {
                    "完成"
                } else {
                    "进行中"
                }
            );
            db["tasks"][pos]["done"] = req["done"].clone();
            db["tasks"][pos]["notes"] = req["notes"].clone();
            let logs = db["logs"].as_array_mut().unwrap();
            logs.insert(0,json!({"time":chrono::Local::now().format("%Y/%m/%d %H:%M:%S").to_string(),"text":label}));
            logs.truncate(1500);
            ensure!(
                self.allow(&grant.id, "report", epoch)?.member == grant.member,
                "关联已变更"
            );
            let pending = std::mem::take(&mut store.pending);
            let saved = store.commit(db, None, None);
            store.pending = pending;
            let saved = saved?;
            self.changes.fetch_add(1, SeqCst);
            self.event(label);
            return Ok(json!({"ok":true,"warning":saved["warning"]}));
        }
        let projects: HashMap<_, _> = db["projects"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["id"].as_str(), p))
            .collect();
        let rows:Vec<_>=tasks.iter().filter(visible).filter_map(|t|{
            let p=projects.get(&t["pid"].as_str())?;
            if p["stage"]!="active"{return None}
            Some(json!({"id":t["id"],"title":p["title"],"code":p["code"],"step":t["step"],"day":t["day"],"end":t["end"],"notes":t["notes"],"done":t["done"],"helper":t["assignee"]!=grant.member}))
        }).collect();
        Ok(json!({"member":member["name"],"rev":db["rev"],"rows":rows}))
    }
}

#[cfg(test)]
mod tests;
