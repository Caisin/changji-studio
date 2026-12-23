use super::*;
use std::io::Read;

// A single pair of sockets serves all local studios. Only the original
// profile persists the device's online setting. Each studio still has its
// own authenticated identity, store, grants and file roots.
#[derive(Default)]
pub(crate) struct Hub {
    pub(super) nodes: Mutex<Vec<Weak<Lan>>>,
    active: AtomicUsize,
    pub(super) outbound: AtomicUsize,
}
impl Hub {
    pub(super) fn snapshot(&self) -> Vec<Arc<Lan>> {
        self.nodes
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
            .collect()
    }
    pub(super) fn is_secondary(&self, id: &str) -> bool {
        self.nodes
            .lock()
            .unwrap()
            .first()
            .and_then(Weak::upgrade)
            .is_some_and(|n| n.key.id != id)
    }
    pub(super) fn local_id(&self, id: &str) -> bool {
        self.snapshot().iter().any(|n| n.key.id == id)
    }
    // Legacy connections start with the original handshake and use the
    // original workspace. A route only selects a key, never grants access.
    fn accept(&self, mut tcp: TcpStream, ip: Ipv4Addr, epoch: usize) -> Result<()> {
        tcp.set_nonblocking(false)?;
        tcp.set_read_timeout(Some(Duration::from_secs(10)))?;
        let mut first = [0; 1];
        ensure!(tcp.peek(&mut first)? == 1);
        let nodes = self.snapshot();
        let target = if first[0] == ROUTE {
            let mut header = [0; 65];
            tcp.read_exact(&mut header)?;
            nodes
                .iter()
                .find(|net| net.key.id.as_bytes() == &header[1..])
        } else {
            nodes.first()
        }
        .context("工作室不存在")?;
        ensure!(
            target.online() && target.epoch.load(SeqCst) == epoch,
            "设备已下线"
        );
        let mut channel = Channel::start(tcp, &target.key, false)?;
        if let Err(error) = target.serve(&mut channel, ip, epoch) {
            channel.send(json!({"error":error.to_string()}))?;
        }
        Ok(())
    }
}
pub(super) const ROUTE: u8 = 0xff;
impl Lan {
    pub(super) fn resume(self: &Arc<Self>) -> Result<()> {
        let (name, resume) = {
            let cfg = self.config.lock().unwrap();
            (cfg.name.clone(), cfg.online)
        };
        if resume {
            for net in self.hub.snapshot() {
                net.config.lock().unwrap().online = false;
            }
            self.profile(&name, true)?;
        }
        Ok(())
    }
    pub(super) fn profile(self: &Arc<Self>, name: &str, online: bool) -> Result<()> {
        let name = short(name)?;
        ensure!(!name.is_empty(), "请填写本机名称");
        let guard = self.hub.nodes.lock().unwrap();
        let nodes: Vec<_> = guard.iter().filter_map(Weak::upgrade).collect();
        let main = nodes.first().context("主客户端未就绪")?;
        let was_online = main.online();
        let changed = online != was_online;
        let sockets = if online && changed {
            #[cfg(not(test))]
            let bind = (Ipv4Addr::UNSPECIFIED, PORT);
            #[cfg(test)]
            let bind = (Ipv4Addr::LOCALHOST, 0);
            let mut pair = None;
            for _ in 0..8 {
                if let Ok(listener) = TcpListener::bind(bind) {
                    if let Ok(udp) = UdpSocket::bind(listener.local_addr()?) {
                        udp.set_broadcast(true)?;
                        udp.set_nonblocking(true)?;
                        listener.set_nonblocking(true)?;
                        pair = Some((listener, udp));
                        break;
                    }
                }
                thread::sleep(Duration::from_millis(60));
            }
            Some(pair.context("无法开启局域网，请检查 TCP 和 UDP 46271 端口是否已占用")?)
        } else {
            None
        };
        if !Arc::ptr_eq(main, self) {
            self.config.lock().unwrap().set(name, was_online)?;
            if changed {
                let mut cfg = main.config.lock().unwrap();
                let main_name = cfg.name.clone();
                cfg.set(main_name, online)?;
            }
        } else {
            main.config.lock().unwrap().set(name, online)?;
        }
        if changed {
            for net in &nodes {
                net.epoch.fetch_add(1, SeqCst);
                net.config.lock().unwrap().online = online;
                if !online {
                    net.peers.lock().unwrap().clear();
                }
            }
        }
        if let Some((listener, udp)) = sockets {
            #[cfg(test)]
            main.test_port
                .store(listener.local_addr()?.port() as usize, SeqCst);
            let epoch = main.epoch.load(SeqCst);
            let server = main.clone();
            thread::spawn(move || server.listen(listener, udp, epoch));
        }
        Ok(())
    }
    fn listen(self: Arc<Self>, listener: TcpListener, udp: UdpSocket, epoch: usize) {
        let mut due = Instant::now();
        let mut replied = HashSet::new();
        let mut reset = Instant::now();
        while self.epoch.load(SeqCst) == epoch {
            if Instant::now() >= due {
                #[cfg(not(test))]
                let ips = broadcasts();
                #[cfg(test)]
                let ips = HashSet::<Ipv4Addr>::new();
                for net in self.hub.snapshot() {
                    // Keep delivery active for every hosted studio when its window is hidden.
                    if net.has_chat_work() && net.hub.outbound.load(SeqCst) < 6 {
                        let host = net.clone();
                        let _ = thread::Builder::new().spawn(move || {
                            let _ = host.flush_chat();
                        });
                    }
                    if let Ok(data) = net.announcement(false) {
                        for ip in &ips {
                            let _ = udp.send_to(data.as_bytes(), (*ip, PORT));
                        }
                    }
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
                let IpAddr::V4(ip) = addr.ip() else { continue };
                let Ok(v) = serde_json::from_slice::<Value>(&buf[..size]) else {
                    continue;
                };
                if v["id"].as_str().is_none_or(|id| self.hub.local_id(id)) {
                    continue;
                }
                let reply = !replied.contains(&ip);
                for net in self.hub.snapshot() {
                    if net.beacon(ip, &buf[..size]).unwrap_or(false) && reply {
                        replied.insert(ip);
                        if let Ok(data) = net.announcement(false) {
                            let _ = udp.send_to(data.as_bytes(), (ip, PORT));
                        }
                    }
                }
            }
            for _ in 0..8 {
                if self.hub.active.load(SeqCst) >= 12 {
                    break;
                }
                let Ok((tcp, addr)) = listener.accept() else {
                    break;
                };
                let IpAddr::V4(ip) = addr.ip() else { continue };
                if !local(ip) {
                    continue;
                }
                let hub = self.hub.clone();
                hub.active.fetch_add(1, SeqCst);
                if thread::Builder::new()
                    .spawn(move || {
                        let _ = hub.accept(tcp, ip, epoch);
                        hub.active.fetch_sub(1, SeqCst);
                    })
                    .is_err()
                {
                    self.hub.active.fetch_sub(1, SeqCst);
                }
            }
            thread::sleep(Duration::from_millis(35));
        }
    }
}
