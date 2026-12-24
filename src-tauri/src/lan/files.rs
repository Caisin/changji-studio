use super::*;
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use std::io::Read;
use wire::{Channel, CHUNK};
pub const SHARE: &str = "局域网共享";
pub const INBOX: &str = "局域网收件";
pub const TRASH: &str = "共享回收站";
const MAX: u64 = 32 * 1024 * 1024 * 1024;

pub fn name(s: &str) -> Result<&str> {
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    ensure!(
        !s.is_empty()
            && s.len() <= 240
            && !s.starts_with('.')
            && !s.ends_with([' ', '.'])
            && !s
                .chars()
                .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
            && !matches!(
                stem.as_str(),
                "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
            )
            && !((stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit())
            && !s.eq_ignore_ascii_case("desktop.ini"),
        "不支持此名称，请避开隐藏文件、系统保留名和路径符号"
    );
    Ok(s)
}
pub fn base(home: &Path, folder: &str) -> Result<Dir> {
    let root = Dir::open_ambient_dir(home, ambient_authority())?;
    if !root.try_exists(folder)? {
        root.create_dir(folder)?;
    }
    ensure!(
        root.symlink_metadata(folder)?.is_dir(),
        "共享位置必须为普通目录"
    );
    Ok(root.open_dir(folder)?)
}
fn regular(dir: &Dir, n: &str) -> Result<cap_std::fs::Metadata> {
    let m = dir.symlink_metadata(name(n)?)?;
    ensure!(m.is_dir() || m.is_file(), "无法访问链接或特殊文件");
    Ok(m)
}
pub fn walk(mut dir: Dir, path: &[String]) -> Result<Dir> {
    ensure!(path.len() <= 64, "目录层级过深");
    for part in path {
        ensure!(regular(&dir, part)?.is_dir(), "目录不存在");
        dir = dir.open_dir(part)?;
    }
    Ok(dir)
}
fn unused(dir: &Dir, n: &str) -> Result<()> {
    match dir.symlink_metadata(name(n)?) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(_) => bail!("已有同名文件或目录，未覆盖，请先改名"),
    }
}
pub fn list(dir: &Dir) -> Result<Value> {
    let mut rows = vec![];
    for entry in dir.entries()? {
        let entry = entry?;
        let Ok(n) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(m) = regular(dir, &n) else { continue };
        let date = m
            .modified()
            .ok()
            .and_then(|v| v.into_std().duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        rows.push(json!({"name":n,"folder":m.is_dir(),"size":m.len(),"time":date}));
        ensure!(
            rows.len() <= 10000,
            "单个目录超过一万项，请在本机分目录整理"
        );
    }
    Ok(json!({"rows":rows}))
}
pub fn change(home: &Path, dir: &Dir, op: &str, v: &Value) -> Result<()> {
    let n = name(text(v, "name")?)?;
    match op {
        "mkdir" => dir.create_dir(n)?,
        "rename" => {
            regular(dir, n)?;
            let to = name(text(v, "to")?)?;
            unused(dir, to)?;
            dir.rename(n, dir, to)?;
        }
        "trash" => {
            regular(dir, n)?;
            let trash = base(home, TRASH)?;
            let folder = Uuid::new_v4().to_string();
            trash.create_dir(&folder)?;
            dir.rename(n, &trash.open_dir(folder)?, n)?;
        }
        _ => bail!("未知文件操作"),
    }
    Ok(())
}
pub fn get(dir: &Dir, n: &str) -> Result<(cap_std::fs::File, u64)> {
    let m = regular(dir, n)?;
    ensure!(m.is_file() && m.len() <= MAX, "请选择 32 GB 以内的普通文件");
    Ok((dir.open(n)?, m.len()))
}
pub fn send(
    mut file: impl Read,
    ch: &mut Channel,
    len: u64,
    mut check: impl FnMut(u64) -> Result<()>,
) -> Result<[u8; 32]> {
    let mut buf = vec![0; CHUNK];
    let mut done = 0;
    let mut digest = Sha256::new();
    while done < len {
        check(done)?;
        let amount = (len - done).min(CHUNK as u64) as usize;
        file.read_exact(&mut buf[..amount])?;
        digest.update(&buf[..amount]);
        ch.write(&buf[..amount])?;
        done += amount as u64;
    }
    ensure!(file.read(&mut buf[..1])? == 0, "传输时源文件已变更");
    let hash: [u8; 32] = digest.finalize().into();
    ch.write(&hash)?;
    Ok(hash)
}
pub fn receive(
    dir: &Dir,
    n: &str,
    ch: &mut Channel,
    len: u64,
    mut check: impl FnMut(u64) -> Result<()>,
) -> Result<[u8; 32]> {
    ensure!(len <= MAX, "单文件上限为 32 GB");
    unused(dir, n)?;
    let temp = format!(".{}.part", Uuid::new_v4());
    let mut out = dir.open_with(&temp, OpenOptions::new().create_new(true).write(true))?;
    let result = (|| -> Result<[u8; 32]> {
        let mut digest = Sha256::new();
        let mut done = 0;
        while done < len {
            check(done)?;
            let chunk = ch.read()?;
            ensure!(
                !chunk.is_empty() && chunk.len() as u64 <= len - done,
                "文件长度错误"
            );
            out.write_all(chunk)?;
            digest.update(chunk);
            done += chunk.len() as u64;
        }
        let hash: [u8; 32] = digest.finalize().into();
        ensure!(ch.read()? == hash, "文件校验失败");
        check(done)?;
        out.sync_all()?;
        drop(out);
        // Publish only a complete file, never clobber an existing name.
        dir.hard_link(&temp, dir, n)
            .context("无法完成写入，请检查重名和磁盘是否支持硬链接")?;
        Ok(hash)
    })();
    let _ = dir.remove_file(temp);
    result
}
