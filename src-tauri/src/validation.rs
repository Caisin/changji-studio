// Validate persisted fields before a backup can replace the current workspace.
use super::*;
#[allow(dead_code)]
#[derive(Deserialize)]
struct Group {
    id: String,
    name: String,
    aliases: Vec<String>,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Member {
    capacity: Option<f64>,
    id: String,
    group: String,
    name: String,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Document {
    id: String,
    name: String,
    hash: String,
    date: String,
    translation: bool,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Project {
    id: String,
    title: String,
    code: String,
    episodes: u32,
    chief: String,
    writer: String,
    dir: String,
    #[serde(rename = "formerDirector")]
    former_director: Option<String>,
    stage: String,
    #[serde(rename = "deletedAt")]
    deleted_at: Option<String>,
    start: String,
    original: String,
    locked: bool,
    schedule: String,
    film: String,
    notes: String,
    files: Vec<Document>,
    art: u8,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Task {
    end: Option<String>,
    hours: Option<f64>,
    step: Option<String>,
    #[serde(default)]
    helpers: Vec<String>,
    #[serde(default, rename = "formerHelpers")]
    former_helpers: Vec<String>,
    #[serde(rename = "fromEp")]
    from_ep: Option<u32>,
    #[serde(rename = "toEp")]
    to_ep: Option<u32>,
    id: String,
    pid: String,
    group: String,
    day: String,
    notes: String,
    done: bool,
    assignee: Option<String>,
    #[serde(rename = "formerAssignee")]
    former_assignee: Option<String>,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Mark {
    text: String,
    color: String,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Log {
    time: String,
    text: String,
}
#[allow(dead_code)]
#[derive(Deserialize)]
struct Workspace {
    groups: Vec<Group>,
    #[serde(default)]
    members: Vec<Member>,
    projects: Vec<Project>,
    tasks: Vec<Task>,
    marks: HashMap<String, Mark>,
    actual: HashMap<String, u32>,
    logs: Vec<Log>,
    seen: Vec<String>,
}
pub fn check(db: &Value) -> Result<()> {
    let ws = Workspace::deserialize(db).context("项目数据缺少必要字段")?;
    let mut groups = HashSet::new();
    for g in &ws.groups {
        let name = g.id.as_str();
        ensure!(
            matches!(name.as_bytes().first(), Some(b'd' | b'a' | b'e'))
                && name.len() > 1
                && name.len() < 80
                && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                && !matches!(name, "a-pending" | "e-pending")
                && !g.name.trim().is_empty()
                && groups.insert(name),
            "分组标识无效或重复"
        );
    }
    let valid = |day: &str| chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok();
    for p in &ws.projects {
        if let Some(at) = &p.deleted_at {
            ensure!(
                matches!(p.stage.as_str(), "pool" | "discard")
                    && chrono::DateTime::parse_from_rfc3339(at).is_ok(),
                "剧本回收站状态无效"
            );
        }
        ensure!(
            !p.title.trim().is_empty()
                && p.episodes > 0
                && p.art < 8
                && valid(&p.start)
                && valid(&p.original)
                && (p.schedule.is_empty() || valid(&p.schedule)),
            "剧目日期或集数无效"
        );
        if matches!(p.stage.as_str(), "film" | "done") {
            ensure!(valid(&p.film), "交片日期无效")
        }
        if !p.dir.is_empty() {
            ensure!(
                p.dir.starts_with('d') && groups.contains(p.dir.as_str()),
                "导演无效"
            )
        } else {
            ensure!(p.stage != "active", "制作中项目必须有导演");
            if matches!(p.stage.as_str(), "film" | "done") {
                ensure!(
                    p.former_director
                        .as_ref()
                        .is_some_and(|n| !n.trim().is_empty()),
                    "缺少历史导演信息"
                );
            }
        }
    }
    let mut roster = HashMap::new();
    let mut names = HashSet::new();
    for m in &ws.members {
        ensure!(
            m.capacity.is_none_or(|n| (0.0..=168.0).contains(&n)),
            "每周工时无效"
        );
        ensure!(
            m.group.starts_with(['a', 'e'])
                && groups.contains(m.group.as_str())
                && !m.id.is_empty()
                && !m.name.trim().is_empty()
                && roster.insert(m.id.as_str(), m.group.as_str()).is_none()
                && names.insert((&m.group, m.name.trim())),
            "成员重复或所属分组无效"
        );
    }
    let mut task_ids = HashSet::new();
    let ids: HashMap<_, _> = ws.projects.iter().map(|p| (&p.id, p.episodes)).collect();
    for t in &ws.tasks {
        ensure!(
            !t.id.is_empty() && task_ids.insert(&t.id),
            "任务编号为空或重复"
        );
        ensure!(
            t.end.as_ref().is_none_or(|v| valid(v) && v >= &t.day)
                && t.hours.is_none_or(|v| v > 0.),
            "工时或结束日期无效"
        );
        ensure!(
            match (t.from_ep, t.to_ep) {
                (None, None) => true,
                (Some(a), Some(b)) => a >= 1 && a <= b && ids.get(&t.pid).is_some_and(|n| b <= *n),
                _ => false,
            },
            "任务集数无效"
        );
        let mut assigned = HashSet::new();
        for h in &t.helpers {
            ensure!(
                assigned.insert(h)
                    && Some(h) != t.assignee.as_ref()
                    && roster.get(h.as_str()) == Some(&t.group.as_str()),
                "协作成员所属组无效或重复"
            );
        }
        if let Some(owner) = t.assignee.as_deref().filter(|s| !s.is_empty()) {
            ensure!(
                roster.get(owner) == Some(&t.group.as_str()),
                "任务负责人不属于指定组"
            );
        }
        ensure!(
            ids.contains_key(&t.pid)
                && valid(&t.day)
                && (matches!(t.group.as_str(), "s" | "a-pending" | "e-pending")
                    || (t.group.starts_with(['a', 'e']) && groups.contains(t.group.as_str()))),
            "排期数据损坏"
        )
    }
    Ok(())
}
