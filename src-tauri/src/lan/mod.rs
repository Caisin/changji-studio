use super::*;
use config::{Contact, Settings};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        atomic::{AtomicUsize, Ordering::SeqCst},
        Arc, Weak,
    },
    thread,
    time::{Duration, Instant},
};
use wire::{Channel, Identity};
mod chat;
pub mod client;
mod config;
pub(crate) mod delivery;
pub(crate) mod discussion;
mod files;
pub(crate) use files::name as file_name;
mod hub;
pub(crate) use hub::Hub;
mod invite;
mod sharing;
mod task_notices;
mod tray;
mod wire;
pub use tray::{close, refresh, reveal, setup};
const PORT: u16 = 46271;
const TTL: u64 = 14;
struct Seen {
    comments: bool,
    task_alerts: bool,
    modern: bool,
    ip: Ipv4Addr,
    name: String,
    at: Instant,
}
pub struct Lan {
    #[cfg(test)]
    test_port: AtomicUsize,
    #[cfg(test)]
    test_routes: Mutex<HashMap<String, u16>>,
    pub(crate) hub: Arc<Hub>,
    home: PathBuf,
    studio: String,
    key: Identity,
    config: Mutex<Settings>,
    access: Mutex<invite::Access>,
    chat: Mutex<rusqlite::Connection>,
    sending: Mutex<HashSet<String>>,
    alert_worker: std::sync::atomic::AtomicBool,
    turn: AtomicUsize,
    chat_revision: AtomicUsize,
    chat_upload: Mutex<Option<chat::Upload>>,

    sharing: Mutex<sharing::Sharing>,
    store: Arc<Mutex<Store>>,
    peers: Mutex<HashMap<String, Seen>>,
    epoch: AtomicUsize,
    routes: Mutex<HashSet<String>>,
    changes: AtomicUsize,
    events: Mutex<Vec<String>>,
    progress: Mutex<Value>,
    file_lock: Mutex<()>,
    pub(crate) outgoing: Mutex<()>,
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
#[cfg(not(test))]
fn broadcasts() -> HashSet<Ipv4Addr> {
    interfaces()
        .into_iter()
        .map(|v| v.1)
        .chain([Ipv4Addr::BROADCAST])
        .collect()
}
impl Lan {
    #[cfg(test)]
    fn new(home: PathBuf, store: Arc<Mutex<Store>>) -> Result<Arc<Self>> {
        Self::for_studio(home, store, "我的工作室".into(), Arc::new(Hub::default()))
    }
    pub(crate) fn for_studio(
        home: PathBuf,
        store: Arc<Mutex<Store>>,
        studio: String,
        hub: Arc<Hub>,
    ) -> Result<Arc<Self>> {
        let mut config = tauri::async_runtime::block_on(Settings::open(&home))?;
        let mut nodes = hub.nodes.lock().unwrap();
        let primary = nodes.first().and_then(Weak::upgrade);
        let mut epoch = 0;
        if let Some(main) = primary {
            if config.name == "未命名设备" {
                config.name.clone_from(&studio);
            }
            config.online = main.online();
            epoch = main.epoch.load(SeqCst);
        }
        let net = Arc::new(Self {
            hub: hub.clone(),
            #[cfg(test)]
            test_port: AtomicUsize::new(PORT as usize),
            #[cfg(test)]
            test_routes: Mutex::default(),
            key: Identity::load(&home)?,
            access: Mutex::new(invite::Access::open(&home)?),
            chat: Mutex::new(chat::open(&home)?),
            sending: Mutex::new(HashSet::new()),
            alert_worker: Default::default(),
            turn: AtomicUsize::new(0),
            chat_revision: AtomicUsize::new(1),
            chat_upload: Mutex::new(None),
            sharing: Mutex::new(sharing::Sharing::open(&home)?),
            home,
            studio,
            store,
            config: Mutex::new(config),
            peers: Mutex::new(HashMap::new()),
            epoch: AtomicUsize::new(epoch),
            routes: Mutex::new(HashSet::new()),
            changes: AtomicUsize::new(0),
            events: Mutex::new(vec![]),
            progress: Mutex::new(Value::Null),
            file_lock: Mutex::new(()),
            outgoing: Mutex::new(()),
        });
        nodes.retain(|w| w.strong_count() > 0);
        nodes.push(Arc::downgrade(&net));
        Ok(net)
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
        if !seen.contains_key(id) {
            seen.retain(|_, v| v.at.elapsed().as_secs() < TTL);
            ensure!(seen.len() < 1024, "局域网设备列表已满");
        }
        let comments = seen.get(id).is_some_and(|s| s.comments);
        let task_alerts = seen.get(id).is_some_and(|s| s.task_alerts);
        let modern = seen.get(id).is_some_and(|s| s.modern);
        seen.insert(
            id.into(),
            Seen {
                comments,
                task_alerts,
                modern,
                ip,
                name,
                at: Instant::now(),
            },
        );
        Ok(())
    }
    fn studio_label(&self, device: &str) -> String {
        if self.studio == "我的工作室" {
            format!("{}的工作室", device.chars().take(35).collect::<String>())
        } else {
            self.studio.clone()
        }
    }
    pub(crate) fn status(&self) -> Value {
        let access = self.access.lock().unwrap();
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
        let profile = json!({"pending":access.pending,"hosts":access.hosts.values().collect::<Vec<_>>(),"name":config.name,"online":config.online});
        drop(seen);
        drop(config);
        drop(access);
        let (unread, queued) = self.chat_counts();
        json!({"taskInbox":self.alert_summary(),"chatRevision":self.chat_revision.load(SeqCst),"notice":self.chat_notice(),"unread":unread,"queued":queued,"pending":profile["pending"],"hosts":profile["hosts"],"id":self.key.id,"name":profile["name"],"online":profile["online"],"ips":interfaces().into_iter().map(|v|v.0).collect::<Vec<_>>(),
        "peers":peers,"events":*self.events.lock().unwrap(),"progress":*self.progress.lock().unwrap(),"changes":self.changes.load(SeqCst)})
    }
    fn announcement(&self, discover: bool) -> Result<String> {
        let routed = self.hub.is_secondary(&self.key.id);
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online, "请先上线再发现成员");
        Ok(
            json!({"protocol":"changji-1","chat":2,"taskAlerts":1,"comments":1,"id":self.key.id,"name":cfg.name,"discover":discover,"routed":routed})
                .to_string(),
        )
    }
    fn discover(&self) -> Result<()> {
        let packet = self.announcement(true)?;
        let udp = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        udp.set_broadcast(true)?;
        #[cfg(not(test))]
        let destinations = broadcasts().into_iter().map(|ip| (ip, PORT));
        #[cfg(test)]
        let destinations = [(Ipv4Addr::LOCALHOST, self.test_port.load(SeqCst) as u16)];
        let mut sent = false;
        for addr in destinations {
            sent |= udp.send_to(packet.as_bytes(), addr).is_ok();
        }
        ensure!(sent, "发送发现请求失败，请检查局域网连接与访问权限");
        Ok(())
    }
    fn beacon(&self, ip: Ipv4Addr, buf: &[u8]) -> Result<bool> {
        let v: Value = serde_json::from_slice(buf)?;
        ensure!(v["protocol"] == "changji-1");
        let id = text(&v, "id")?;
        self.remember(ip, id, text(&v, "name")?)?;
        if let Some(s) = self.peers.lock().unwrap().get_mut(id) {
            s.modern = v["chat"] == 2;
            s.task_alerts = v["taskAlerts"] == 1;
            s.comments = v["comments"] == 1;
        }
        if v["routed"] == true {
            self.remember_route(id);
        }
        Ok(v["discover"] == true)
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
            if let Some(s) = self.peers.lock().unwrap().get_mut(&peer) {
                s.modern = req["chat"] == 2;
                s.task_alerts = req["taskAlerts"] == 1;
                s.comments = req["comments"] == 1;
            }
            let access = self.access.lock().unwrap();
            let cfg = self.config.lock().unwrap();
            let grant = cfg.contacts.get(&peer).cloned();
            let mid = grant.as_ref().map_or("", |g| g.member.as_str());
            let has =
                access.has(&peer, mid) || (!mid.is_empty() && access.automatic(mid)?.is_some());
            let name = cfg.name.clone();
            drop(cfg);
            drop(access);
            let inbox = grant.as_ref().is_some_and(|c| c.inbox);
            let level = match grant {
                Some(c) => self.viewer(c)?.root(),
                None => 0,
            };
            return ch.send(json!({"chat":2,"taskAlerts":1,"comments":1,"studio":self.studio_label(&name),"name":name,"access":level,"inbox":inbox,"tasks":has}));
        }
        if matches!(op, "chat" | "chat_batch" | "chat_offer" | "chat_receipt") {
            return ch.send(self.receive_chat(&peer, &req)?);
        }
        if matches!(
            op,
            "task_comments"
                | "task_comment_post"
                | "task_comment_files"
                | "task_comment_get"
                | "task_comment_share"
                | "task_source_check"
                | "task_source_list"
                | "task_source_get"
        ) {
            return self.serve_discussion(ch, &req, epoch);
        }
        if op == "task_alerts" {
            return ch.send(self.receive_task_alerts(&peer, ip, &req, epoch)?);
        }
        if op == "task_submit" {
            return self.serve_delivery(ch, req, epoch);
        }
        if op == "join" {
            return ch.send(self.redeem(&peer, ip, &req)?);
        }
        if matches!(op, "shared_view" | "shared_save" | "shared_export") {
            return ch.send(self.shared(&peer, &req, epoch)?);
        }
        if matches!(op, "tasks" | "report") {
            return ch.send(self.board(&peer, &req, epoch)?);
        }
        // Project lifecycle changes are local workspace operations, never LAN commands.
        ensure!(
            matches!(
                op,
                "send" | "put" | "get" | "list" | "mkdir" | "rename" | "trash"
            ),
            "协作者无权执行此操作"
        );
        let path: Vec<String> = if op == "send" {
            vec![]
        } else {
            serde_json::from_value(req["path"].clone())?
        };
        if path.first().is_some_and(|s| s == chat::MARKER) {
            return self.serve_chat_file(ch, op, &path, &req, epoch);
        }
        let guard = self.file_lock.lock().unwrap();
        let view = self.authorize(&peer, epoch, op, &path, &req)?;
        let grant = &view.contact;
        let dir = if op == "send" {
            let d = files::base(&self.home, files::INBOX)?;
            let folder = &peer[..16];
            if !d.try_exists(folder)? {
                d.create_dir(folder)?;
            }
            files::walk(d, &[folder.into()])?
        } else {
            let root = files::base(&self.home, files::SHARE)?;
            if let Some(top) = path.first() {
                sharing::exact_entry(&root, top)?;
            } else if matches!(op, "get" | "rename" | "trash") {
                sharing::exact_entry(&root, text(&req, "name")?)?;
            }
            files::walk(root, &path)?
        };
        let mut last = Instant::now();
        let check = |done: u64| {
            self.check_live(&view, epoch)?;
            if last.elapsed() >= Duration::from_millis(500) || req["size"].as_u64() == Some(done) {
                self.authorize(&peer, epoch, op, &path, &req)?;
                last = Instant::now();
            }
            Ok(())
        };
        match op {
            "list" => {
                let result = view.listing(files::list(&dir)?, &path);
                drop(guard);
                return ch.send(sharing::summary(result, &req));
            }
            "get" => {
                let (file, len) = files::get(&dir, text(&req, "name")?)?;
                drop(guard);
                ch.send(json!({"size":len}))?;
                return files::send(file, ch, len, check).map(|_| ());
            }
            "put" | "send" => {
                let name = files::name(text(&req, "name")?)?;
                let len = req["size"].as_u64().context("文件大小无效")?;
                ensure!(!dir.try_exists(name)?, "已有同名文件，未覆盖");
                drop(guard);
                ch.send(json!({"ready":true}))?;
                files::receive(&dir, name, ch, len, check)?;
            }
            _ => {
                files::change(&self.home, &dir, op, &req)?;
                drop(guard);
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
}

#[cfg(test)]
mod tests;
