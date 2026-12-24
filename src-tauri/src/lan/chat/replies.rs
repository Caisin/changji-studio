// Unused Markdown reference definitions stay invisible on earlier clients.
// The v2 message signature covers the reference as well as the text. Never
// accept a sender-supplied quote, author or path. Resolve in this room only.
use super::*;
const REF: &str = "\n\n[changji-reply]: #";

pub(super) fn split(body: &str) -> (&str, Option<&str>) {
    match body.rsplit_once(REF) {
        Some((text, id)) if id.len() == 36 && Uuid::parse_str(id).is_ok() => (text, Some(id)),
        _ => (body, None),
    }
}
pub(super) fn attach(db: &Connection, m: &mut Message, id: &str) -> Result<()> {
    ensure!(
        id.len() == 36
            && Uuid::parse_str(id).is_ok()
            && db.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE room=? AND id=?)",
                params![m.room.id, id],
                |r| r.get::<_, bool>(0)
            )?,
        "原消息不在当前会话"
    );
    m.body.push_str(REF);
    m.body.push_str(id);
    Ok(())
}
pub(super) fn quote(db: &Connection, room: &str, id: &str) -> Result<Value> {
    let mut stmt = db.prepare_cached(
        "SELECT sender,substr(body,1,240),card FROM messages WHERE room=? AND id=?",
    )?;
    let row = stmt
        .query_row(params![room, id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .optional()?;
    if let Some((from, text, card)) = row {
        Ok(
            json!({"id":id,"from":from,"text":split(&text).0,"file":serde_json::from_str::<Value>(&card)?}),
        )
    } else {
        // The referenced message can arrive in a later relay batch.
        Ok(json!({"id":id}))
    }
}
