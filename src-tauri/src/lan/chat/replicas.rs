// Transport authentication identifies the serving peer. A separate origin seal
// binds each directory listing or file digest to the original message and path.
// A relay never signs on behalf of the sender or serves a user's editable copy.
use super::*;
use cap_std::ambient_authority;
const CACHE: &str = "群文件副本";

#[derive(Serialize, Deserialize)]
struct Seal {
    public: String,
    signature: String,
    hash: String,
}

struct Attachment<'a> {
    net: &'a Lan,
    room: Room,
    sender: String,
    via: String,
    id: String,
    epoch: usize,
    preferred: String,
    source: String,
    // Only explicit downloads have a queue. Preview, clipboard and browsing never publish.
    pending: Option<Vec<Pending>>,
}
struct Pending {
    path: Vec<String>,
    seal: Seal,
    listing: Option<Value>,
}
struct Replica {
    seal: Seal,
    listing: Option<Value>,
    blob: Option<String>,
}

impl Lan {
    fn attachment(
        &self,
        path: &[String],
        folder: bool,
        peer: &str,
        epoch: usize,
    ) -> Result<Attachment<'_>> {
        ensure!(
            (3..=63).contains(&path.len()) && path[0] == MARKER,
            "附件路径无效"
        );
        let id = &path[1];
        for n in &path[2..] {
            files::name(n)?;
        }
        let (info,sender,card,via) = self.chat.lock().unwrap().query_row(
            "SELECT r.info,m.sender,m.card,coalesce(s.via,'') FROM messages m JOIN rooms r ON r.id=m.room LEFT JOIN signed s ON m.seq=s.seq WHERE m.id=? AND m.card!='null'",[id],
            |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?,r.get::<_,String>(3)?))
        ).context("附件不存在")?;
        let room: Room = serde_json::from_str(&info)?;
        let card: Card = serde_json::from_str(&card)?;
        ensure!(
            room.people.contains_key(peer) && room.people.contains_key(&self.key.id),
            "无权访问该会话文件"
        );
        ensure!(
            card.name == path[2]
                && (if path.len() == 3 {
                    card.folder == folder
                } else {
                    card.folder
                }),
            "附件路径不匹配"
        );
        Ok(Attachment {
            net: self,
            room,
            sender,
            via,
            id: id.clone(),
            epoch,
            preferred: String::new(),
            source: String::new(),
            pending: None,
        })
    }

    pub(in crate::lan) fn serve_chat_file(
        &self,
        ch: &mut Channel,
        op: &str,
        path: &[String],
        req: &Value,
        epoch: usize,
    ) -> Result<()> {
        ensure!(matches!(op, "list" | "get"), "会话文件为只读");
        let folder = op == "list";
        let mut full = path.to_vec();
        if !folder {
            full.push(text(req, "name")?.to_owned());
        }
        let a = self.attachment(&full, folder, &ch.peer, epoch)?;
        let own = a.sender == self.key.id;
        let sealed = req["replica"] == true && !a.room.title.is_empty();
        ensure!(own || sealed, "私聊文件不能接力");
        let cached = if own {
            None
        } else {
            Some(a.lookup(&full)?.context("该成员尚未下载此项")?)
        };
        if folder {
            let (mut result, seal) = if let Some(c) = cached {
                (c.listing.context("目录未缓存")?, Some(c.seal))
            } else {
                let rows = files::list(&self.chat_dir(&ch.peer, path)?)?;
                let seal = if sealed {
                    Some(a.sign(&full, true, listing_hash(&rows)?)?)
                } else {
                    None
                };
                (rows, seal)
            };
            result["seal"] = json!(seal);
            return ch.send(result);
        }
        let ((file, len), seal) = if let Some(c) = cached {
            let key = c.blob.context("文件未缓存")?;
            (
                files::get(&files::base(&self.home, CACHE)?, &key)?,
                Some(c.seal),
            )
        } else {
            (
                files::get(&self.chat_dir(&ch.peer, path)?, text(req, "name")?)?,
                None,
            )
        };
        ch.send(json!({"size":len,"sealed":sealed}))?;
        let digest = files::send(file, ch, len, |_| a.check_epoch())?;
        if sealed {
            let proof = match seal {
                Some(s) => s,
                None => a.sign(&full, false, digest)?,
            };
            ch.send(json!(proof))?;
        }
        Ok(())
    }

    pub(in crate::lan) fn attachment_list(&self, sender: &str, path: &[String]) -> Result<Value> {
        let mut a = self.attachment(path, true, &self.key.id, self.epoch.load(SeqCst))?;
        ensure!(a.sender == sender, "附件分享者不匹配");
        let mut v = a.list(path)?;
        v["source"] = json!(a.source);
        Ok(v)
    }
    pub(in crate::lan) fn attachment_save(
        &self,
        sender: &str,
        path: &[String],
        root: &Path,
        folder: bool,
        epoch: usize,
        retain: bool,
    ) -> Result<Value> {
        let mut a = self.attachment(path, folder, &self.key.id, epoch)?;
        ensure!(
            a.sender == sender && sender != self.key.id,
            "附件分享者不匹配"
        );
        let name = path.last().unwrap();
        let target = root.join(name);
        ensure!(
            target.symlink_metadata().is_err(),
            "已有同名文件或目录，未覆盖"
        );
        // No partially downloaded tree is visible under the requested name.
        let staging = tempfile::tempdir_in(root)?;
        if retain && !a.room.title.is_empty() {
            a.pending = Some(vec![]);
            // Retain signed parent listings for navigation to a downloaded child.
            for depth in 3..path.len() {
                let _ = a.list(&path[..depth]);
            }
        }
        a.save(path, staging.path(), folder)?;
        a.check_epoch()?;
        let staged = staging.path().join(name);
        if folder {
            ensure!(target.symlink_metadata().is_err(), "已有同名目录，未覆盖");
            fs::rename(staged, &target)?;
        } else {
            fs::hard_link(staged, &target).context("无法保存，请检查是否重名")?;
        }
        if let Some(items) = a.pending.take() {
            a.publish(items, path, &target)
                .context("文件已下载，未能完整保留群文件副本")?;
        }
        Ok(json!(a.source))
    }
}
fn listing_hash(list: &Value) -> Result<[u8; 32]> {
    Ok(Sha256::digest(serde_json::to_vec(&list["rows"])?).into())
}

impl Attachment<'_> {
    fn check_epoch(&self) -> Result<()> {
        ensure!(
            self.net.epoch.load(SeqCst) == self.epoch,
            "状态已切换，传输中断"
        );
        Ok(())
    }
    fn bytes(&self, path: &[String], folder: bool, hash: &str) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            "changji.attachment.v1",
            &self.room.id,
            path,
            folder,
            hash,
        ))?)
    }
    fn sign(&self, path: &[String], folder: bool, digest: [u8; 32]) -> Result<Seal> {
        let hash = B64.encode(digest);
        let (key, sig) = self.net.key.sign_chat(&self.bytes(path, folder, &hash)?)?;
        Ok(Seal {
            public: B64.encode(key),
            signature: B64.encode(sig),
            hash,
        })
    }
    fn verify(&self, path: &[String], folder: bool, digest: [u8; 32], seal: &Seal) -> Result<()> {
        ensure!(seal.hash == B64.encode(digest), "群文件内容校验失败");
        let id = Identity::verify_chat(
            B64.decode(&seal.public)?.as_slice().try_into()?,
            &self.bytes(path, folder, &seal.hash)?,
            &B64.decode(&seal.signature)?.as_slice().try_into()?,
        )?;
        ensure!(id == self.sender, "文件来源与原分享者不符");
        Ok(())
    }
    fn lookup(&self, path: &[String]) -> Result<Option<Replica>> {
        let row = self
            .net
            .chat
            .lock()
            .unwrap()
            .query_row(
                "SELECT seal,listing,blob FROM replicas WHERE id=? AND path=?",
                params![self.id, serde_json::to_string(path)?],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        row.map(|(seal, listing, blob)| {
            Ok(Replica {
                seal: serde_json::from_str(&seal)?,
                listing: listing.map(|s| serde_json::from_str(&s)).transpose()?,
                blob,
            })
        })
        .transpose()
    }
    fn remember(
        &self,
        path: &[String],
        seal: &Seal,
        list: Option<&Value>,
        blob: Option<&str>,
    ) -> Result<()> {
        let listing = list.map(serde_json::to_string).transpose()?;
        let key = serde_json::to_string(path)?;
        let previous = {
            let db = self.net.chat.lock().unwrap();
            let old: Option<String> = db
                .query_row(
                    "SELECT blob FROM replicas WHERE id=? AND path=?",
                    params![self.id, key],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            db.execute(
                "INSERT OR REPLACE INTO replicas(id,path,seal,listing,blob) VALUES(?,?,?,?,?)",
                params![self.id, key, serde_json::to_string(seal)?, listing, blob],
            )?;
            old
        };
        if let Some(old) = previous.filter(|s| Uuid::parse_str(s).is_ok()) {
            let _ = files::base(&self.net.home, CACHE)?.remove_file(old);
        }
        Ok(())
    }

    // Prefer the last working peer for siblings. Only ask currently visible
    // members of this exact immutable room, and never hold SQLite across I/O.
    fn fetch<T>(&mut self, mut attempt: impl FnMut(&Self, &str) -> Result<T>) -> Result<T> {
        let group = !self.room.title.is_empty();
        // Lazy iteration avoids sorting/copying a whole roster per file.
        let preferred = [&self.preferred, &self.sender, &self.via];
        let ids = preferred
            .iter()
            .enumerate()
            .filter(|(i, id)| !id.is_empty() && !preferred[..*i].contains(id))
            .map(|(_, id)| *id)
            .chain(self.room.people.keys().filter(|id| !preferred.contains(id)))
            .filter(|id| **id != self.net.key.id && (group || **id == self.sender));
        let mut last = None;
        for id in ids {
            self.check_epoch()?;
            if self.net.address(id).is_err() {
                continue;
            }
            match attempt(self, id) {
                Ok(v) => {
                    if id != &self.sender {
                        self.source = "群成员副本".into();
                    } else if self.source != "群成员副本" {
                        self.source = "分享者".into();
                    }
                    self.preferred = id.clone();
                    return Ok(v);
                }
                Err(e) => last = Some(e),
            }
        }
        let reason = if group {
            "暂时没有可用的群文件副本，请等待分享者或已下载该项的群成员上线"
        } else {
            "请确认私聊分享者在线"
        };
        Err(last.unwrap_or_else(|| anyhow!("没有在线来源"))).context(reason)
    }
    fn list(&mut self, path: &[String]) -> Result<Value> {
        self.check_epoch()?;
        if self.sender == self.net.key.id {
            self.source = "我的分享".into();
            return files::list(&self.net.chat_dir(&self.net.key.id, path)?);
        }
        if let Some(c) = self.lookup(path)? {
            if let Some(v) = c.listing {
                if self.verify(path, true, listing_hash(&v)?, &c.seal).is_ok() {
                    if self.source.is_empty() {
                        self.source = "本机副本".into();
                    }
                    return Ok(v);
                }
            }
        }
        let (v, seal) = self.fetch(|a, id| {
            let (_, reply) = a
                .net
                .remote(id, json!({"op":"list","path":path,"replica":true}))?;
            let rows = reply["rows"].as_array().context("目录数据无效")?;
            ensure!(rows.len() <= 10000, "目录项目过多");
            for row in rows {
                files::name(text(row, "name")?)?;
                ensure!(row["folder"].is_boolean(), "目录类型无效");
            }
            let v = json!({"rows":rows});
            let seal = if !reply["seal"].is_null() {
                let proof = serde_json::from_value(reply["seal"].clone())?;
                a.verify(path, true, listing_hash(&v)?, &proof)?;
                Some(proof)
            } else {
                ensure!(id == a.sender, "目录缺少分享者签名");
                None
            };
            Ok((v, seal))
        })?;
        if let (Some(proof), Some(queue)) = (seal, &mut self.pending) {
            queue.push(Pending {
                path: path.to_vec(),
                seal: proof,
                listing: Some(v.clone()),
            });
        }
        Ok(v)
    }
    fn save(&mut self, path: &[String], root: &Path, folder: bool) -> Result<()> {
        self.check_epoch()?;
        ensure!(path.len() <= 63, "目录层级过深");
        let name = files::name(path.last().context("文件名缺失")?)?;
        let target = root.join(name);
        if folder {
            fs::create_dir(&target)?;
            let listing = self.list(path)?;
            for row in listing["rows"].as_array().context("目录数据无效")? {
                let mut sub = path.to_vec();
                sub.push(text(row, "name")?.into());
                self.save(&sub, &target, row["folder"] == true)?;
            }
            return Ok(());
        }
        self.net.progress(self.epoch, name, 0, 0)?;
        if let Some(c) = self.lookup(path)? {
            if self.copy_cached(path, &c, &target).is_ok() {
                if self.source.is_empty() {
                    self.source = "本机副本".into();
                }
                return Ok(());
            }
        }
        let dir = Dir::open_ambient_dir(root, ambient_authority())?;
        let proof = self.fetch(|a, id| {
            let (mut ch, reply) = a.net.remote(
                id,
                json!({"op":"get","path":&path[..path.len()-1],"name":name,"replica":true}),
            )?;
            let len = reply["size"].as_u64().context("文件长度异常")?;
            ensure!(
                id == a.sender || reply["sealed"] == true,
                "缺少原始文件签名"
            );
            let digest = files::receive(&dir, name, &mut ch, len, |n| {
                a.net.progress(a.epoch, name, n, len)
            })?;
            if reply["sealed"] != true {
                return Ok(None);
            }
            let checked = (|| {
                let seal = serde_json::from_value(ch.recv()?)?;
                a.verify(path, false, digest, &seal)?;
                Ok(Some(seal))
            })();
            if checked.is_err() {
                let _ = dir.remove_file(name);
            }
            checked
        })?;
        if let (Some(seal), Some(queue)) = (proof, &mut self.pending) {
            queue.push(Pending {
                path: path.to_vec(),
                seal,
                listing: None,
            });
        }
        Ok(())
    }
    fn publish(&self, items: Vec<Pending>, base: &[String], target: &Path) -> Result<()> {
        for item in items {
            self.check_epoch()?;
            let Pending {
                path,
                seal,
                listing,
            } = item;
            if let Some(list) = listing {
                self.remember(&path, &seal, Some(&list), None)?;
                continue;
            }
            let rel = path
                .strip_prefix(base)
                .context("附件路径不一致")?
                .iter()
                .collect::<PathBuf>();
            let src = if rel.as_os_str().is_empty() {
                target.to_path_buf()
            } else {
                resolve(target, &rel)?
            };
            ensure!(!target.is_symlink() && !src.is_symlink(), "文件已变化");
            let cache = files::base(&self.net.home, CACHE)?;
            let blob = Uuid::new_v4().to_string();
            let dest = self.net.home.join(CACHE).join(&blob);
            let result = (|| -> Result<()> {
                transfer(&src, &dest)?;
                let mut hash = Sha256::new();
                io::copy(&mut File::open(&dest)?, &mut hash)?;
                self.verify(&path, false, hash.finalize().into(), &seal)?;
                local_media::register(&self.net.home, &dest, None)?;
                self.remember(&path, &seal, None, Some(&blob))
            })();
            if let Err(e) = result {
                let _ = cache.remove_file(blob);
                return Err(e);
            }
        }
        Ok(())
    }
    fn copy_cached(&self, path: &[String], c: &Replica, target: &Path) -> Result<()> {
        let blob = c.blob.as_deref().context("没有文件副本")?;
        let cache = files::base(&self.net.home, CACHE)?;
        let (mut f, len) = files::get(&cache, blob)?;
        let mut temp = tempfile::NamedTempFile::new_in(target.parent().unwrap())?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; wire::CHUNK];
        let mut done = 0;
        loop {
            let n = io::Read::read(&mut f, &mut buf)?;
            if n == 0 {
                break;
            }
            temp.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
            done += n as u64;
            self.net
                .progress(self.epoch, path.last().unwrap(), done, len)?;
        }
        self.verify(path, false, hash.finalize().into(), &c.seal)?;
        temp.persist_noclobber(target)?;
        Ok(())
    }
}
