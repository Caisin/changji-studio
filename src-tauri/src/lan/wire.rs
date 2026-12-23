use super::*;
use snow::{Builder, TransportState};
use std::io::Read;
const PROTOCOL: &str = "Noise_XX_25519_ChaChaPoly_BLAKE2s";
pub const CHUNK: usize = 60 * 1024;
const MAX_JSON: usize = 8 * 1024 * 1024;
pub struct Identity {
    pub id: String,
    private: Vec<u8>,
    public: [u8; 32],
}

fn identity(key: &[u8]) -> String {
    format!("{:x}", Sha256::digest(key))
}
impl Identity {
    pub(super) fn sign_chat(&self, bytes: &[u8]) -> Result<([u8; 32], [u8; 64])> {
        use xeddsa::Sign;
        let key = xeddsa::xed25519::PrivateKey(self.private.as_slice().try_into()?);
        Ok((self.public, key.sign(bytes, rand::rng())))
    }
    pub(super) fn verify_chat(public: [u8; 32], bytes: &[u8], sig: &[u8; 64]) -> Result<String> {
        use xeddsa::Verify;
        xeddsa::xed25519::PublicKey(public)
            .verify(bytes, sig)
            .map_err(|_| anyhow!("未通过原始发送设备签名校验"))?;
        Ok(identity(&public))
    }
    pub fn load(home: &Path) -> Result<Self> {
        let path = home.join("lan-device.key");
        if !path.try_exists()? {
            let pair = Builder::new(PROTOCOL.parse()?).generate_keypair()?;
            let mut file = tempfile::NamedTempFile::new_in(home)?;
            file.write_all(&pair.private)?;
            file.write_all(&pair.public)?;
            file.as_file().sync_all()?;
            file.persist_noclobber(&path)?;
        }
        let bytes = fs::read(path)?;
        ensure!(bytes.len() == 64, "设备标识损坏");
        Ok(Self {
            id: identity(&bytes[32..]),
            private: bytes[..32].to_vec(),
            public: bytes[32..].try_into()?,
        })
    }
}
fn packet(s: &mut TcpStream, data: &[u8]) -> Result<()> {
    s.write_all(&u16::try_from(data.len())?.to_be_bytes())?;
    s.write_all(data)?;
    Ok(())
}
fn read_packet(s: &mut TcpStream, buf: &mut [u8]) -> Result<usize> {
    let mut len = [0; 2];
    s.read_exact(&mut len)?;
    let len = u16::from_be_bytes(len) as usize;
    ensure!(len > 0 && len <= buf.len(), "消息长度异常");
    s.read_exact(&mut buf[..len])?;
    Ok(len)
}
pub struct Channel {
    pub peer: String,
    tcp: TcpStream,
    cipher: TransportState,
    buf: Vec<u8>,
    out: Vec<u8>,
}
impl Channel {
    pub fn start(mut tcp: TcpStream, key: &Identity, initiator: bool) -> Result<Self> {
        tcp.set_nonblocking(false)?;
        tcp.set_nodelay(true)?;
        tcp.set_read_timeout(Some(Duration::from_secs(15)))?;
        tcp.set_write_timeout(Some(Duration::from_secs(15)))?;
        let builder = Builder::new(PROTOCOL.parse()?)
            .prologue(b"changji-lan/1")?
            .local_private_key(&key.private)?;
        let mut state = if initiator {
            builder.build_initiator()?
        } else {
            builder.build_responder()?
        };
        let mut buf = vec![0; 65535];
        let mut out = vec![0; 65535];
        for i in 0..3 {
            if (i % 2 == 0) == initiator {
                let n = state.write_message(&[], &mut buf)?;
                packet(&mut tcp, &buf[..n])?;
            } else {
                let n = read_packet(&mut tcp, &mut buf)?;
                state.read_message(&buf[..n], &mut out)?;
            }
        }
        let peer = identity(state.get_remote_static().context("无法识别设备")?);
        Ok(Self {
            peer,
            tcp,
            cipher: state.into_transport_mode()?,
            buf,
            out,
        })
    }
    pub fn write(&mut self, data: &[u8]) -> Result<()> {
        ensure!(data.len() <= CHUNK);
        let n = self.cipher.write_message(data, &mut self.buf)?;
        packet(&mut self.tcp, &self.buf[..n])
    }
    pub fn read(&mut self) -> Result<&[u8]> {
        let n = read_packet(&mut self.tcp, &mut self.buf)?;
        let size = self.cipher.read_message(&self.buf[..n], &mut self.out)?;
        ensure!(size <= CHUNK);
        Ok(&self.out[..size])
    }
    pub fn send(&mut self, value: Value) -> Result<()> {
        let bytes = serde_json::to_vec(&value)?;
        ensure!(bytes.len() <= MAX_JSON, "目录或任务列表过大");
        for chunk in bytes.chunks(CHUNK) {
            self.write(chunk)?;
        }
        self.write(&[])
    }
    pub fn recv(&mut self) -> Result<Value> {
        let mut bytes = Vec::new();
        loop {
            let part = self.read()?;
            ensure!(bytes.len() + part.len() <= MAX_JSON, "消息过大");
            bytes.extend_from_slice(part);
            if part.len() < CHUNK {
                if !part.is_empty() {
                    ensure!(self.read()?.is_empty(), "消息不完整");
                }
                break;
            }
        }
        let v: Value = serde_json::from_slice(&bytes)?;
        if let Some(err) = v["error"].as_str() {
            bail!("{}", err)
        }
        Ok(v)
    }
}
