// Only application-managed copies participate. Paths stay workspace-relative
// across migrations, and each message/room keeps its own authorization.
use super::*;
use rusqlite::{params, Connection, TransactionBehavior};
use std::time::Duration;
pub const INDEX: &str = "local-media.sqlite3";
pub const PREVIEW: &str = "打开缓存";
pub const CLIPBOARD: &str = "局域网复制";
const FOLDERS: [&str; 5] = [PREVIEW, CLIPBOARD, "会话共享", "群文件副本", "任务讨论"];

#[derive(Debug, Clone)]
pub struct Origin {
    pub scope: String,
    pub kind: String,
    pub title: String,
}
impl Origin {
    pub fn new(scope: &str, kind: &str, title: &str) -> Self {
        Self {
            scope: scope.into(),
            kind: kind.into(),
            title: title.chars().take(160).collect(),
        }
    }
}

fn catalog(home: &Path) -> Result<Connection> {
    let db = Connection::open(resolve(home, Path::new(INDEX))?)?;
    db.busy_timeout(Duration::from_secs(15))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS source(folder TEXT,entry TEXT,scope TEXT,kind TEXT,title TEXT,PRIMARY KEY(folder,entry));
    CREATE TABLE IF NOT EXISTS media(path TEXT PRIMARY KEY,digest TEXT NOT NULL,storage TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS media_digest ON media(digest);")?;
    Ok(db)
}
fn key(path: &Path) -> Result<String> {
    Ok(path
        .to_str()
        .context("路径无效")?
        .replace(std::path::MAIN_SEPARATOR, "/"))
}
fn managed(relative: &Path) -> bool {
    let mut parts = relative.iter().filter_map(|n| n.to_str());
    parts.next().is_some_and(|n| FOLDERS.contains(&n))
        && parts.next().is_some_and(|n| Uuid::parse_str(n).is_ok())
}
// Keep the new copy intact until the link is ready. On filesystems without
// hard links we retain the verified independent copy rather than lose data.
fn link_copy(home: &Path, src: &Path, dst: &Path) -> Result<bool> {
    // Never expose the staging entry in a live shared folder.
    let tmp = tempfile::tempdir_in(home)?;
    let link = tmp.path().join("file");
    if fs::hard_link(src, &link).is_err() {
        return Ok(false);
    }
    let mut perms = fs::metadata(src)?.permissions();
    if !perms.readonly() {
        perms.set_readonly(true);
        fs::set_permissions(src, perms)?;
    }
    fs::rename(link, dst)?;
    Ok(true)
}
fn collect(
    home: &Path,
    path: &Path,
    items: &mut Vec<(String, String)>,
    existing: Option<&Index>,
) -> Result<()> {
    ensure!(
        path.strip_prefix(home)?.components().count() < 128,
        "附件层级过深"
    );
    let m = fs::symlink_metadata(path)?;
    if m.is_dir() {
        for item in fs::read_dir(path)? {
            collect(home, &item?.path(), items, existing)?;
        }
    } else {
        ensure!(m.is_file(), "不能合并链接或特殊文件");
        if existing.is_some_and(|index| index.storage.contains_key(path)) {
            return Ok(());
        }
        #[cfg(unix)]
        if existing.is_some() {
            use std::os::unix::fs::MetadataExt;
            ensure!(m.nlink() == 1, "旧文件包含外部硬链接");
        }
        items.push((key(path.strip_prefix(home)?)?, fingerprint(path)?));
    }
    Ok(())
}
pub fn register(home: &Path, dir: &Path, origin: Option<Origin>) -> Result<()> {
    index_entry(home, dir, origin, None).map(|_| ())
}
fn index_entry(
    home: &Path,
    dir: &Path,
    origin: Option<Origin>,
    existing: Option<&Index>,
) -> Result<u64> {
    let rel = dir.strip_prefix(home)?;
    resolve(home, rel)?;
    ensure!(
        managed(rel) && rel.components().count() == 2,
        "不是应用附件目录"
    );
    let mut items = vec![];
    collect(home, dir, &mut items, existing)?;
    if items.is_empty() && origin.is_none() {
        return Ok(0);
    }
    let mut merged = 0;
    let mut db = catalog(home)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(o) = origin {
        tx.execute(
            "INSERT OR REPLACE INTO source VALUES(?,?,?,?,?)",
            params![
                rel.parent().unwrap().to_str(),
                rel.file_name().unwrap().to_str(),
                o.scope,
                o.kind,
                o.title
            ],
        )?;
    }
    for (relative, hash) in items {
        let dest = resolve(home, Path::new(&relative))?;
        let mut storage = Uuid::new_v4().to_string();
        let mut q = tx.prepare("SELECT path,storage FROM media WHERE digest=? AND path!=?")?;
        let mut rows = q.query(params![hash, relative])?;
        while let Some(row) = rows.next()? {
            let other = Path::new(row.get_ref(0)?.as_str()?);
            if !managed(other) {
                continue;
            }
            let Ok(src) = resolve(home, other) else {
                continue;
            };
            if !src.is_file() || fingerprint(&src).ok().as_ref() != Some(&hash) {
                continue;
            }
            if existing.is_some() {
                ensure!(fingerprint(&dest)? == hash, "文件已变化");
            }
            if same_file::is_same_file(&src, &dest).unwrap_or(false) {
                storage = row.get(1)?;
            } else if link_copy(home, &src, &dest)? {
                merged += 1;
                storage = row.get(1)?;
            }
            break;
        }
        drop(rows);
        tx.execute(
            "INSERT OR REPLACE INTO media VALUES(?,?,?)",
            params![relative, hash, storage],
        )?;
    }
    tx.commit()?;
    Ok(merged)
}

// Never block startup or an ordinary chat send on a full historical scan.
pub fn merge_legacy(home: &Path) -> Result<(u64, u64)> {
    let index = load(home)?;
    let (mut merged, mut skipped) = (0, 0);
    for folder in ["会话共享", "群文件副本", "任务讨论", PREVIEW, CLIPBOARD] {
        let base = resolve(home, Path::new(folder))?;
        if !base.try_exists()? {
            continue;
        }
        for entry in fs::read_dir(base)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(id) = name.to_str() else { continue };
            if !Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
                continue;
            }
            let kind = entry.file_type()?;
            let expected = if folder == "群文件副本" {
                kind.is_file()
            } else {
                kind.is_dir()
            };
            if !expected {
                skipped += 1;
                continue;
            }
            match index_entry(home, &entry.path(), None, Some(&index)) {
                Ok(count) => merged += count,
                Err(_) => skipped += 1,
            }
        }
    }
    Ok((merged, skipped))
}

#[derive(Default)]
pub struct Index {
    pub origins: HashMap<(String, String), Origin>,
    pub storage: HashMap<PathBuf, String>,
}
pub fn load(home: &Path) -> Result<Index> {
    let mut out = Index::default();
    let file = resolve(home, Path::new(INDEX))?;
    if !file.try_exists()? {
        return Ok(out);
    }
    let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let mut q = db.prepare("SELECT folder,entry,scope,kind,title FROM source")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        out.origins.insert(
            (row.get(0)?, row.get(1)?),
            Origin {
                scope: row.get(2)?,
                kind: row.get(3)?,
                title: row.get(4)?,
            },
        );
    }
    let mut q = db.prepare("SELECT path,storage FROM media")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        let rel = Path::new(row.get_ref(0)?.as_str()?);
        if managed(rel) {
            out.storage.insert(home.join(rel), row.get(1)?);
        }
    }
    Ok(out)
}
pub fn forget(home: &Path, rel: &Path) -> Result<()> {
    if !home.join(INDEX).is_file() {
        return Ok(());
    }
    let mut db = catalog(home)?;
    let tx = db.transaction()?;
    tx.execute(
        "DELETE FROM source WHERE folder=? AND entry=?",
        params![
            rel.parent().unwrap().to_str(),
            rel.file_name().unwrap().to_str()
        ],
    )?;
    let path = key(rel)?;
    tx.execute(
        "DELETE FROM media WHERE path=?1 OR (path>=?1||'/' AND path<?1||'0')",
        [path],
    )?;
    tx.commit()?;
    Ok(())
}
