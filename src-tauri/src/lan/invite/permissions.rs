use super::*;
use rusqlite::{Connection, OptionalExtension};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::lan) struct Rights {
    pub report: bool,
    details: bool,
    pub team: bool,
    edit: bool,
    assign: bool,
    deliver: bool,
    export: bool,
}

impl Default for Rights {
    fn default() -> Self {
        Self {
            report: true,
            details: false,
            team: false,
            edit: false,
            assign: false,
            deliver: false,
            export: false,
        }
    }
}

pub(super) fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS project_permissions(
        project TEXT NOT NULL, subject TEXT NOT NULL, rights TEXT NOT NULL, PRIMARY KEY(project,subject));
        CREATE TABLE IF NOT EXISTS studio_defaults(member TEXT PRIMARY KEY,rights TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS blocked_invites(
        link TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(link,subject));
        CREATE INDEX IF NOT EXISTS blocked_by_subject ON blocked_invites(subject);
        CREATE INDEX IF NOT EXISTS project_links ON passes(project) WHERE id GLOB 'link:*'")?;
    // Member exclusions are also needed when an earlier redemption is linked
    // to its member after the original invitation expired.
    db.execute(
        "DELETE FROM blocked_invites WHERE expires<=?1 AND subject GLOB 'device:*'",
        [now()],
    )?;
    Ok(db)
}

fn subject(device: &str, mid: &str) -> String {
    if mid.is_empty() {
        format!("device:{device}")
    } else {
        format!("member:{mid}")
    }
}

// Snapshot link IDs, not a timestamp cutoff. A new invitation issued in the
// same second must work without reopening any of the previous links.
pub(super) fn block_links(
    tx: &Connection,
    pid: Option<&str>,
    device: &str,
    mid: &str,
) -> Result<()> {
    let mut insert = tx.prepare_cached(
        "INSERT OR IGNORE INTO blocked_invites(link,subject,expires)
        SELECT id,?1,expires FROM passes WHERE id GLOB 'link:*' AND revoked=0
        AND expires>?2 AND (?3 IS NULL OR project=?3)",
    )?;
    insert.execute(rusqlite::params![subject(device, mid), now(), pid])?;
    Ok(())
}

impl Access {
    pub(in crate::lan) fn reconcile_invites(&mut self, device: &str, mid: &str) -> Result<()> {
        if mid.is_empty() {
            return Ok(());
        }
        let who = subject("", mid);
        let matches = {
            let mut stmt = self
                .rules
                .prepare("SELECT link FROM blocked_invites WHERE subject=?1")?;
            let mut rows = stmt.query([&who])?;
            let mut matches = Vec::new();
            while let Some(r) = rows.next()? {
                let key = joined_key(r.get_ref(0)?.as_str()?, device);
                if self.passes.get(&key).is_some_and(|p| !p.revoked) {
                    matches.push(key);
                }
            }
            matches
        };
        let tx = self.rules.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO blocked_invites(link,subject,expires)
            SELECT link,?1,expires FROM blocked_invites WHERE subject=?2 AND expires>?3",
            rusqlite::params![subject(device, ""), who, now()],
        )?;
        for key in &matches {
            tx.execute("UPDATE passes SET revoked=1 WHERE id=?1", [key])?;
        }
        tx.commit()?;
        for key in matches {
            if let Some(p) = self.passes.get_mut(&key) {
                p.revoked = true;
            }
        }
        Ok(())
    }
    pub(super) fn check_invite(&self, key: &str, device: &str, mid: &str) -> Result<()> {
        let blocked: bool = self.rules.query_row(
            "SELECT EXISTS(SELECT 1 FROM blocked_invites WHERE link=?1 AND subject IN (?2,?3))",
            [key, &subject(device, ""), &subject(device, mid)],
            |r| r.get(0),
        )?;
        ensure!(!blocked, "已被移除，请向创建人索取新链接");
        Ok(())
    }
}

fn checked_rights(v: &Value) -> Result<Rights> {
    let rights: Rights = serde_json::from_value(v["rights"].clone()).context("权限配置无效")?;
    ensure!(
        (!rights.assign || (rights.team && rights.report)) && (!rights.edit || rights.details),
        "编辑资料需要详情权限，派单需要团队排期和进度回报权限"
    );
    Ok(rights)
}

impl Access {
    pub(in crate::lan) fn automatic(&self, mid: &str) -> Result<Option<Rights>> {
        let raw: Option<String> = self
            .rules
            .query_row(
                "SELECT rights FROM studio_defaults WHERE member=?1",
                [mid],
                |row| row.get(0),
            )
            .optional()?;
        raw.map(|v| serde_json::from_str(&v).map_err(Into::into))
            .transpose()
    }

    // Materialize the studio template as ordinary project permissions. A revoked
    // roster entry is an explicit exception, including after reopening the DB.
    pub(in crate::lan) fn has_defaults(&self) -> Result<bool> {
        Ok(self
            .rules
            .query_row("SELECT EXISTS(SELECT 1 FROM studio_defaults)", [], |row| {
                row.get(0)
            })?)
    }
    pub(in crate::lan) fn sync_studio(&mut self, db: &Value, only: Option<&str>) -> Result<()> {
        let defaults = {
            let mut stmt = self.rules.prepare(
                "SELECT member,rights FROM studio_defaults WHERE ?1 IS NULL OR member=?1",
            )?;
            let rows = stmt.query_map([only], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if defaults.is_empty() {
            return Ok(());
        }
        let mut additions = Vec::new();
        for (mid, rights) in &defaults {
            if member(db, mid).is_none() {
                continue;
            }
            for p in db["projects"]
                .as_array()
                .context("项目清单不可用")?
                .iter()
                .filter(|p| p["stage"] != "discard" && p["deletedAt"].is_null())
            {
                let pid = text(p, "id")?;
                let key = roster_key(pid, mid);
                if !self.passes.contains_key(&key) {
                    additions.push((Pass::roster(pid, mid), rights));
                }
            }
        }
        if additions.is_empty() {
            return Ok(());
        }
        let tx = self.rules.transaction()?;
        for (row, rights) in &additions {
            row.save_roster(&tx)?;
            tx.execute("INSERT INTO project_permissions(project,subject,rights) VALUES(?1,?2,?3) ON CONFLICT(project,subject) DO NOTHING",
                 [&row.project,&subject("",&row.member),rights])?;
        }
        tx.commit()?;
        for (row, _) in additions {
            self.passes.insert(row.id.clone(), row);
        }
        Ok(())
    }

    pub(super) fn batch_rights(
        &mut self,
        db: &Value,
        cfg: &Settings,
        target: BatchTarget<'_>,
        update: Option<&Value>,
    ) -> Result<Value> {
        // The same transaction handles either one member or one project.
        let (field, label) = match target {
            BatchTarget::Project(_) => ("members", "成员"),
            BatchTarget::Member(_) => ("projects", "项目"),
        };
        let valid: HashSet<&str> = db[field]
            .as_array()
            .with_context(|| format!("{label}清单不可用"))?
            .iter()
            .filter(|p| {
                matches!(target, BatchTarget::Project(_))
                    || (p["stage"] != "discard" && p["deletedAt"].is_null())
            })
            .filter_map(|p| p["id"].as_str())
            .filter(|id| !id.is_empty())
            .collect();
        let revoke = update.is_some_and(|v| v.get("revoke").is_some());
        let mut paths = Vec::new();
        let mut current = Scope::new();
        for pass in self.passes.values().filter(|p| !p.revoked) {
            let mid = pass.member_id(cfg);
            if mid.is_empty() {
                continue;
            }
            let id = match target {
                BatchTarget::Project(pid) if pass.project == pid => mid,
                BatchTarget::Member(member) if mid == member => pass.project.as_str(),
                _ => continue,
            };
            if revoke {
                // A direct grant and several redeemed links can all authorize the same member.
                paths.push((id, &pass.id));
            }
            if valid.contains(id) && !current.contains_key(id) {
                current.insert(id.to_owned(), self.rights(&pass.project, "", mid)?);
            }
        }
        let Some(v) = update else {
            return Ok(json!(current));
        };
        let studio = match target {
            BatchTarget::Member(mid) if v["allProjects"] == true => {
                ensure!(
                    v.get("previousDefault") == Some(&json!(self.automatic(mid)?)),
                    "工作室共享范围已变化，请刷新后重选"
                );
                Some(mid)
            }
            _ => None,
        };
        if revoke {
            ensure!(
                v["revoke"] == true && v.get("rights").is_none(),
                "移除授权不能同时设置权限"
            );
        }
        let changes = v[field]
            .as_array()
            .filter(|items| studio.is_some() || !items.is_empty())
            .with_context(|| format!("请选择{label}"))?;
        let mut seen = HashSet::new();
        let mut additions = Vec::new();
        let pair = |id| match target {
            BatchTarget::Project(pid) => (pid, id),
            BatchTarget::Member(mid) => (id, mid),
        };
        for item in changes {
            let id = text(item, "id")?;
            ensure!(
                valid.contains(id) && seen.insert(id),
                "{label}已失效或重复，请刷新后重选"
            );
            ensure!(
                item.get("before") == Some(&json!(current.get(id))),
                "成员的项目权限已变化，请刷新后重选"
            );
            if revoke {
                ensure!(
                    current.contains_key(id),
                    "所选{label}尚未加入，请刷新后重选"
                );
            } else if studio.is_some() || !current.contains_key(id) {
                let (pid, mid) = pair(id);
                additions.push(Pass::roster(pid, mid));
            }
        }
        if studio.is_some() {
            ensure!(
                seen.len() == if revoke { current.len() } else { valid.len() },
                "工作室项目清单已变化，请刷新后重选"
            );
        }
        if revoke {
            // A studio-wide revocation must also survive a later restoration
            // of a project currently in the recycle bin or the return queue.
            if studio.is_some() {
                seen.extend(paths.iter().map(|(id, _)| *id));
            }
            let keys: Vec<String> = paths
                .into_iter()
                .filter(|(id, _)| seen.contains(id))
                .map(|(_, key)| key.clone())
                .collect();
            let tx = self.rules.transaction()?;
            if let Some(mid) = studio {
                tx.execute("DELETE FROM studio_defaults WHERE member=?1", [mid])?;
                block_links(&tx, None, "", mid)?;
                for c in cfg.contacts.values().filter(|c| c.member == mid) {
                    block_links(&tx, None, &c.id, "")?;
                }
            }
            {
                let mut disable =
                    tx.prepare("UPDATE passes SET revoked=1 WHERE id=?1 AND revoked=0")?;
                for key in &keys {
                    ensure!(disable.execute([key])? == 1, "项目授权已变化，请刷新后重选");
                }
                let mut clear =
                    tx.prepare("DELETE FROM project_permissions WHERE project=?1 AND subject=?2")?;
                for id in seen {
                    let (pid, mid) = pair(id);
                    if studio.is_none() {
                        block_links(&tx, Some(pid), "", mid)?;
                        for contact in cfg.contacts.values().filter(|c| c.member == mid) {
                            block_links(&tx, Some(pid), &contact.id, "")?;
                        }
                    }
                    clear.execute([pid, &subject("", mid)])?;
                    current.remove(id);
                }
            }
            tx.commit()?;
            for key in keys {
                if let Some(pass) = self.passes.get_mut(&key) {
                    pass.revoked = true;
                }
            }
            return Ok(json!(current));
        }
        let rights = checked_rights(v)?;
        // The Toasty roster and the permission table share one SQLite file.
        // Commit both together, then publish the new memberships to the LAN cache.
        let tx = self.rules.transaction()?;
        for row in &additions {
            row.save_roster(&tx)?;
        }
        let encoded = serde_json::to_string(&rights)?;
        if let Some(mid) = studio {
            tx.execute(
                "INSERT OR REPLACE INTO studio_defaults(member,rights) VALUES(?1,?2)",
                [mid, &encoded],
            )?;
        }
        {
            let mut write=tx.prepare("INSERT OR REPLACE INTO project_permissions(project,subject,rights) VALUES(?1,?2,?3)")?;
            for id in seen {
                let (pid, mid) = pair(id);
                write.execute([pid, &subject("", mid), &encoded])?;
                current.insert(id.to_owned(), rights);
            }
        }
        tx.commit()?;
        for row in additions {
            self.passes.insert(row.id.clone(), row);
        }
        Ok(json!(current))
    }

    pub(in crate::lan) fn rights(&self, pid: &str, device: &str, mid: &str) -> Result<Rights> {
        let stored: Option<String> = self
            .rules
            .query_row(
                "SELECT rights FROM project_permissions WHERE project=?1 AND subject=?2",
                [pid, &subject(device, mid)],
                |r| r.get(0),
            )
            .optional()?;
        Ok(match stored {
            Some(s) => serde_json::from_str(&s)?,
            None => Rights::default(),
        })
    }
    // Direct membership and linked devices can grant the same project.
    // A rule expires only after the final path to that membership is gone.
    pub(in crate::lan) fn prune_rules(&self, cfg: &Settings) -> Result<()> {
        let mut valid = HashSet::new();
        for pass in self
            .passes
            .values()
            .filter(|p| !p.revoked && (p.direct() || !p.device.is_empty()))
        {
            let mid = if pass.direct() {
                &pass.member
            } else {
                cfg.contacts
                    .get(&pass.device)
                    .map(|c| c.member.as_str())
                    .unwrap_or("")
            };
            valid.insert((pass.project.clone(), subject(&pass.device, mid)));
        }
        let mut stmt = self
            .rules
            .prepare("SELECT project,subject FROM project_permissions")?;
        let stale = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for pair in stale {
            if !valid.contains(&pair) {
                self.rules.execute(
                    "DELETE FROM project_permissions WHERE project=?1 AND subject=?2",
                    [pair.0, pair.1],
                )?;
            }
        }
        Ok(())
    }
    pub(super) fn set_rights(
        &self,
        db: &Value,
        cfg: &Settings,
        pid: &str,
        v: &Value,
    ) -> Result<()> {
        let pass = self.passes.get(text(v, "key")?).context("该成员已移除")?;
        ensure!(
            pass.project == pid && !pass.revoked && (pass.direct() || !pass.device.is_empty()),
            "请选择当前项目的有效成员"
        );
        let mid = if pass.direct() {
            &pass.member
        } else {
            cfg.contacts
                .get(&pass.device)
                .map(|c| c.member.as_str())
                .unwrap_or("")
        };
        ensure!(
            text(v, "member")? == mid && (mid.is_empty() || member(db, mid).is_some()),
            "成员关联已变化，请刷新后重试"
        );
        let rights = checked_rights(v)?;
        self.rules.execute(
            "INSERT OR REPLACE INTO project_permissions(project,subject,rights) VALUES(?1,?2,?3)",
            [
                pid,
                &subject(&pass.device, mid),
                &serde_json::to_string(&rights)?,
            ],
        )?;
        Ok(())
    }
}

type Scope = BTreeMap<String, Rights>;

fn keep(row: &Value, fields: &[&str]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|k| row.get(*k).map(|v| (k.to_string(), v.clone())))
            .collect(),
    )
}
fn names(db: &Value, field: &str, used: &HashSet<String>, all: bool) -> Vec<Value> {
    db[field]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| all || v["id"].as_str().is_some_and(|id| used.contains(id)))
        .map(|v| {
            if field == "groups" {
                json!({"id":v["id"],"name":v["name"],"aliases":[]})
            } else {
                keep(v, &["id", "name", "group", "capacity"])
            }
        })
        .collect()
}
const TASK_FIELDS: &[&str] = &[
    "id",
    "pid",
    "group",
    "day",
    "end",
    "step",
    "taskType",
    "submission",
    "hours",
    "fromEp",
    "toEp",
    "notes",
    "done",
    "assignee",
    "helpers",
    "formerAssignee",
    "formerHelpers",
];
fn snapshot(db: &Value, rights: &Scope, mid: &str, export: bool) -> Result<Value> {
    let mut projects = Vec::new();
    let mut tasks = Vec::new();
    let mut mine = Vec::new();
    let mut groups = HashSet::new();
    let mut members = HashSet::new();
    for p in db["projects"].as_array().context("项目未就绪")? {
        let Some(r) = rights.get(text(p, "id")?) else {
            continue;
        };
        let mut row = keep(
            p,
            &[
                "id",
                "title",
                "code",
                "episodes",
                "stage",
                "start",
                "film",
                "schedule",
                "hidden",
                "dir",
                "art",
                "formerDirector",
            ],
        );
        row["files"] = json!([]);
        groups.insert(text(p, "dir")?.to_owned());
        for key in ["notes", "chief", "writer", "original", "locked"] {
            row[key] = if r.details {
                p[key].clone()
            } else {
                match key {
                    "original" => p["start"].clone(),
                    "locked" => json!(false),
                    _ => json!(""),
                }
            };
        }
        projects.push(row);
    }
    for t in db["tasks"].as_array().context("任务未就绪")? {
        let Some(r) = rights.get(text(t, "pid")?) else {
            continue;
        };
        let owner = !mid.is_empty() && t["assignee"] == mid;
        let helper = !mid.is_empty()
            && t["helpers"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id == mid));
        if !r.team && !owner && !helper {
            continue;
        }
        if owner || helper {
            mine.push(text(t, "id")?);
        }
        let mut row = keep(t, TASK_FIELDS);
        if !r.team {
            let obj = row.as_object_mut().unwrap();
            for key in ["formerAssignee", "formerHelpers", "assignee", "helpers"] {
                obj.remove(key);
            }
            if owner {
                row["assignee"] = json!(mid);
            } else {
                row["helpers"] = json!([mid]);
            }
        }
        if let Some(id) = row["assignee"].as_str() {
            members.insert(id.to_owned());
        }
        for id in row["helpers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            members.insert(id.to_owned());
        }
        groups.insert(text(t, "group")?.to_owned());
        tasks.push(row);
    }
    let mut view = json!({"rights":rights,"db":{"version":1,"rev":0,"projects":projects,"tasks":tasks,
      "groups":names(db,"groups",&groups,false),"members":names(db,"members",&members,false),
      "marks":{},"actual":{},"logs":[],"seen":[]}});
    // The selection list is used only in dispatch forms, never in statistics or exports.
    if !export && rights.values().any(|r| r.assign) {
        if let Some(types) = db.get("taskTypes") {
            view["db"]["taskTypes"] = types.clone();
        }
        view["roster"] = json!({"groups":names(db,"groups",&groups,true),"members":names(db,"members",&members,true)});
    }
    view["mine"] = json!(mine);
    if !export {
        view["memberId"] = json!(mid);
    }
    view["rev"] = json!(digest(&view.to_string()));
    Ok(view)
}

fn patch(db: &mut Value, req: &Value, r: Rights, current: &Value) -> Result<String> {
    let pid = text(req, "pid")?;
    let fields = req["fields"].as_object().context("项目变更无效")?;
    let changes = req["tasks"].as_array().context("任务变更无效")?;
    ensure!(
        !fields.is_empty() || !changes.is_empty(),
        "没有可保存的修改"
    );
    ensure!(changes.len() <= 2000, "请分批提交任务");
    let p = db["projects"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|p| p["id"] == pid)
        .context("项目不存在")?;
    let old = text(p, "stage")?.to_string();
    let next = fields.get("stage").and_then(Value::as_str).unwrap_or(&old);
    for (k, v) in fields {
        let allowed = match k.as_str() {
            "title" | "code" | "episodes" | "chief" | "writer" | "notes" | "start" | "locked" => {
                r.edit
            }
            "schedule" => {
                r.assign
                    || (r.edit
                        && fields.contains_key("start")
                        && p["start"] == p["schedule"]
                        && fields.get("start") == Some(v))
            }
            "dir" => r.assign && matches!(old.as_str(), "pool" | "active"),
            "film" => r.deliver && matches!(old.as_str(), "film" | "done" | "active"),
            "hidden" => r.deliver && v == false,
            "stage" => match (old.as_str(), v.as_str().unwrap_or("")) {
                ("pool", "active") => r.assign,
                ("active", "film") | ("film", "done") | ("done", "film") | ("film", "active") => {
                    r.deliver
                }
                _ => false,
            },
            _ => false,
        };
        ensure!(allowed, "没有权限修改该字段或阶段");
        if let Some(s) = v.as_str() {
            ensure!(
                s.chars().count() <= if k == "notes" { 10000 } else { 160 },
                "字段内容过长"
            );
        }
        p[k] = v.clone();
    }
    if fields.contains_key("dir") && !text(p, "dir")?.is_empty() {
        p.as_object_mut().unwrap().remove("formerDirector");
    }
    ensure!(
        next != "pool" || text(p, "dir")?.is_empty(),
        "请选择制作阶段"
    );
    ensure!(
        p["episodes"].as_u64().is_some_and(|n| n <= 9999),
        "集数无效"
    );
    let label = text(p, "title")?.to_owned();
    let code = text(p, "code")?.to_owned();
    if fields.contains_key("code") && !code.is_empty() {
        let normalize = |s: &str| s.replace(['-', ' '], "").to_uppercase();
        ensure!(
            !db["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|q| q["id"] != pid
                    && normalize(q["code"].as_str().unwrap_or("")) == normalize(&code)),
            "编号已被使用"
        );
    }
    let rows = db["tasks"].as_array_mut().unwrap();
    let mut seen = HashSet::new();
    for t in changes {
        let previous = rows.iter().find(|row| row["id"] == t["id"]);
        if let Some(prev) = previous {
            ensure!(
                !delivery::submitted(prev)
                    && prev["submission"] == t["submission"]
                    && prev["done"] == t["done"],
                "已提交或完成的任务只能由管理员验收，不能直接修改状态"
            );
        } else {
            ensure!(
                t["submission"].is_null() && t["done"] == false,
                "新任务不能携带提交记录或完成状态"
            );
        }
        if !r.assign {
            ensure!(
                r.report
                    && old == "active"
                    && t["pid"] == pid
                    && t["done"].is_boolean()
                    && text(t, "notes")?.chars().count() <= 2000
                    && current["mine"].as_array().unwrap().contains(&t["id"]),
                "只能回报已授权的本人任务"
            );
            let mut visible = current["db"]["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == t["id"])
                .context("任务不存在")?
                .clone();
            visible["notes"] = t["notes"].clone();
            visible["done"] = t["done"].clone();
            ensure!(visible == *t, "只能修改任务进度和备注");
            let item = rows
                .iter_mut()
                .find(|row| row["id"] == t["id"] && row["pid"] == pid)
                .context("任务已移除")?;
            item["notes"] = t["notes"].clone();
            item["done"] = t["done"].clone();
            continue;
        }
        ensure!(
            t["pid"] == pid && (next == "active" || old == "active"),
            "无权调整该项目的任务"
        );
        let id = text(t, "id")?;
        ensure!(
            seen.insert(id)
                && keep(t, TASK_FIELDS) == *t
                && (t["step"].is_null()
                    || t["step"].as_str().is_some_and(|s| s.chars().count() <= 60)
                    || previous.is_some_and(|row| row["step"] == t["step"]))
                && text(t, "notes")?.chars().count() <= 10000,
            "任务字段无效"
        );
        if let Some(item) = rows.iter_mut().find(|a| a["id"] == id) {
            ensure!(
                item["pid"] == pid
                    && text(item, "group")?.chars().next() == text(t, "group")?.chars().next(),
                "任务不属于该项目或部门"
            );
            *item = t.clone();
        } else {
            ensure!(Uuid::parse_str(id).is_ok(), "新任务编号无效");
            rows.push(t.clone());
        }
    }
    Ok(label)
}

impl Lan {
    pub(in crate::lan) fn shared(&self, peer: &str, req: &Value, epoch: usize) -> Result<Value> {
        let mut store = self.store.lock().unwrap();
        let mut db = store.load()?.db;
        let mut access = self.access.lock().unwrap();
        let cfg = self.config.lock().unwrap();
        ensure!(cfg.online && self.epoch.load(SeqCst) == epoch, "设备已下线");
        let contact = cfg.contacts.get(peer);
        let mid = contact
            .map(|c| c.member.as_str())
            .filter(|id| member(&db, id).is_some())
            .unwrap_or("");
        access.sync_studio(&db, Some(mid))?;
        let export = req["op"] == "shared_export";
        let mut scope = Scope::new();
        for pass in access.passes.values().filter(|pass| pass.grants(peer, mid)) {
            let pid = &pass.project;
            if scope.contains_key(pid) || project(&db, pid).is_err() {
                continue;
            }
            let r = access.rights(pid, peer, mid)?;
            if !export || r.export {
                scope.insert(pid.clone(), r);
            }
        }
        ensure!(
            !scope.is_empty()
                || (!export
                    && !mid.is_empty()
                    && member(&db, mid).is_some()
                    && access.automatic(mid)?.is_some()),
            if export {
                "当前没有获准导出的项目"
            } else {
                "暂无可访问的项目，请联系管理员"
            }
        );
        let current = snapshot(&db, &scope, mid, export)?;
        let submitting = matches!(
            req["op"].as_str(),
            Some("delivery_check" | "delivery_commit")
        );
        if req["op"] != "shared_save" && !submitting {
            return Ok(current);
        }
        let r = scope.get(text(req, "pid")?).context("未获得此项目授权")?;
        ensure!(
            req["rev"] == current["rev"],
            "项目或权限已变化，请刷新后重试"
        );
        let title = if submitting {
            ensure!(
                r.report
                    && !mid.is_empty()
                    && current["mine"].as_array().unwrap().contains(&req["task"]),
                "只能提交已授权并分配给本人的任务"
            );
            let by = text(member(&db, mid).context("成员已移除")?, "name")?.to_string();
            let title = delivery::record(&mut db, req, &by)?;
            if req["op"] == "delivery_check" {
                return Ok(json!({"ok":true}));
            }
            title
        } else {
            patch(&mut db, req, *r, &current)?
        };
        let who = member(&db, mid)
            .and_then(|m| m["name"].as_str())
            .or_else(|| contact.map(|c| c.alias.as_str()))
            .unwrap_or("协作者");
        let label = if submitting {
            format!("提交任务 · {who} · 《{title}》")
        } else {
            format!(
                "协作 · {who} · {} · 更新《{title}》 · {} 条任务",
                &peer[..8],
                req["tasks"].as_array().unwrap().len()
            )
        };
        let logs = db["logs"].as_array_mut().context("日志不可用")?;
        logs.insert(0,json!({"time":chrono::Local::now().format("%Y/%m/%d %H:%M:%S").to_string(),"text":label}));
        logs.truncate(1500);
        let pending = std::mem::take(&mut store.pending);
        let saved = store.commit(db, None, None);
        store.pending = pending;
        saved.map_err(|_| anyhow!("保存失败，请核对项目、排期、人员和文件状态"))?;
        self.changes.fetch_add(1, SeqCst);
        self.event(label);
        Ok(json!({"ok":true}))
    }
}
