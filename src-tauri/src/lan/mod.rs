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
mod invite;
mod sharing;
mod tray;
mod wire;
pub use tray::{close, reveal, setup};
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
    access: Mutex<invite::Access>,
    sharing: Mutex<sharing::Sharing>,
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
fn broadcasts() -> HashSet<Ipv4Addr> {
    interfaces()
        .into_iter()
        .map(|v| v.1)
        .chain([Ipv4Addr::BROADCAST])
        .collect()
}
impl Lan {
    fn new(home: PathBuf, store: Arc<Mutex<Store>>) -> Result<Arc<Self>> {
        let config = tauri::async_runtime::block_on(Settings::open(&home))?;
        Ok(Arc::new(Self {
            #[cfg(test)]
            test_port: AtomicUsize::new(PORT as usize),
            key: Identity::load(&home)?,
            access: Mutex::new(invite::Access::open(&home)?),
            sharing: Mutex::new(sharing::Sharing::open(&home)?),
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
        json!({"pending":access.pending,"hosts":access.hosts.values().collect::<Vec<_>>(),"id":self.key.id,"name":config.name,"online":config.online,"ips":interfaces().into_iter().map(|v|v.0).collect::<Vec<_>>(),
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
    fn announcement(&self, discover: bool) -> Result<String> {
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online, "请先上线再发现成员");
        Ok(
            json!({"protocol":"changji-1","id":self.key.id,"name":cfg.name,"discover":discover})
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
        self.remember(ip, text(&v, "id")?, text(&v, "name")?)?;
        Ok(v["discover"] == true)
    }
    fn listen(self: Arc<Self>, listener: TcpListener, udp: UdpSocket, epoch: usize) {
        let mut due = Instant::now();
        let mut replied = HashSet::new();
        let mut reset = Instant::now();
        while self.epoch.load(SeqCst) == epoch {
            if Instant::now() >= due {
                let Ok(data) = self.announcement(false) else {
                    break;
                };
                for ip in broadcasts() {
                    let _ = udp.send_to(data.as_bytes(), (ip, PORT));
                }
                due = Instant::now() + Duration::from_secs(3);
            }
            if reset.elapsed() >= Duration::from_secs(1) {
                replied.clear();
                reset = Instant::now();
            }
            let mut buf = [0; 1024];
            for _ in 0..32 {
                let Ok((size, addr)) = udp.recv_from(&mut buf) else {
                    break;
                };
                if let IpAddr::V4(ip) = addr.ip() {
                    // Reply to the fixed listener, never to the sender's ephemeral port.
                    if self.beacon(ip, &buf[..size]).unwrap_or(false) && replied.insert(ip) {
                        if let Ok(data) = self.announcement(false) {
                            let _ = udp.send_to(data.as_bytes(), (ip, PORT));
                        }
                    }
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
            let access = self.access.lock().unwrap();
            let cfg = self.config.lock().unwrap();
            let grant = cfg.contacts.get(&peer).cloned();
            let has = access.has(
                &peer,
                grant.as_ref().map(|g| g.member.as_str()).unwrap_or(""),
            );
            let name = cfg.name.clone();
            drop(cfg);
            drop(access);
            let inbox = grant.as_ref().is_some_and(|c| c.inbox);
            let level = match grant {
                Some(c) => self.viewer(c)?.root(),
                None => 0,
            };
            return ch.send(json!({"name":name,"access":level,"inbox":inbox,"tasks":has}));
        }
        if op == "join" {
            return ch.send(self.redeem(&peer, ip, &req)?);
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
                return ch.send(result);
            }
            "get" => {
                let (file, len) = files::get(&dir, text(&req, "name")?)?;
                drop(guard);
                ch.send(json!({"size":len}))?;
                return files::send(file, ch, len, check);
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
