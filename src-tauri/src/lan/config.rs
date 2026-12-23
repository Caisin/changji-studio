use super::*;
#[derive(Debug, toasty::Model)]
struct Profile {
    #[key]
    id: i64,
    name: String,
    online: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, toasty::Model)]
pub struct Contact {
    #[key]
    pub id: String,
    pub alias: String,
    pub member: String,
    pub inbox: bool,
    pub access: i64,
}
pub struct Settings {
    pub db: toasty::Db,
    pub name: String,
    pub online: bool,
    pub contacts: HashMap<String, Contact>,
}
impl Settings {
    pub async fn open(home: &Path) -> Result<Self> {
        let path = home.join("lan.sqlite3");
        let new = !path.try_exists()?;
        let mut db = toasty::Db::builder()
            .models(toasty::models!(Profile, Contact))
            .build(toasty_driver_sqlite::Sqlite::open(&path))
            .await?;
        let profile = if new {
            db.push_schema().await?;
            Profile::create()
                .id(1i64)
                .name("未命名设备")
                .online(false)
                .exec(&mut db)
                .await?
        } else {
            Profile::get_by_id(&mut db, 1i64).await?
        };
        let rows: Vec<Contact> = Contact::all().exec(&mut db).await?;
        Ok(Self {
            db,
            name: profile.name,
            online: profile.online,
            contacts: rows.into_iter().map(|row| (row.id.clone(), row)).collect(),
        })
    }
    pub fn set(&mut self, name: String, online: bool) -> Result<()> {
        let db = &mut self.db;
        tauri::async_runtime::block_on(async {
            let mut p = Profile::get_by_id(db, 1i64).await?;
            p.update().name(name.as_str()).online(online).exec(db).await
        })?;
        self.name = name;
        self.online = online;
        Ok(())
    }
    pub fn save(&mut self, row: Contact) -> Result<()> {
        let db = &mut self.db;
        let exists = self.contacts.contains_key(&row.id);
        tauri::async_runtime::block_on(async {
            if exists {
                let mut peer = Contact::get_by_id(db, row.id.as_str()).await?;
                peer.update()
                    .alias(row.alias.as_str())
                    .member(row.member.as_str())
                    .inbox(row.inbox)
                    .access(row.access)
                    .exec(db)
                    .await?;
            } else {
                Contact::create()
                    .id(row.id.as_str())
                    .alias(row.alias.as_str())
                    .member(row.member.as_str())
                    .inbox(row.inbox)
                    .access(row.access)
                    .exec(db)
                    .await?;
            }
            Ok::<(), anyhow::Error>(())
        })?;
        self.contacts.insert(row.id.clone(), row);
        Ok(())
    }
}
