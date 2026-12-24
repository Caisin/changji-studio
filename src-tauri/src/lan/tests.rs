use super::*;
fn node(home: &Path) -> Result<Arc<Lan>> {
    Lan::new(
        home.to_owned(),
        Arc::new(Mutex::new(Store {
            home: home.into(),
            pending: HashMap::new(),
        })),
    )
}
#[test]
fn settings_survive_reopen_and_beacons_expire() -> Result<()> {
    let home = tempfile::tempdir()?;
    let a = node(home.path())?;
    assert!(!a.online());
    let id = a.key.id.clone();
    let peer = "a".repeat(64);
    {
        let mut config = a.config.lock().unwrap();
        config.set("场务".into(), true)?;
        config.save(Contact {
            id: peer.clone(),
            alias: "外协".into(),
            member: "m1".into(),
            inbox: true,
            access: 1,
        })?;
    }
    drop(a);
    let a = node(home.path())?;
    assert_eq!(a.key.id, id);
    assert_eq!(a.status()["name"], "场务");
    assert_eq!(a.status()["peers"][0]["grant"]["member"], "m1");
    let beacon = json!({"id":peer,"name":"工作机","protocol":"changji-1"}).to_string();
    assert!(a.beacon("203.0.113.1".parse()?, beacon.as_bytes()).is_err());
    let rx = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
    rx.set_read_timeout(Some(Duration::from_secs(3)))?;
    let tx = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
    tx.send_to(beacon.as_bytes(), rx.local_addr()?)?;
    let mut buf = [0; 1024];
    let (n, source) = rx.recv_from(&mut buf)?;
    let IpAddr::V4(ip) = source.ip() else {
        bail!("expected IPv4")
    };
    assert!(!a.beacon(ip, &buf[..n])?);
    assert_eq!(a.status()["peers"][0]["name"], "工作机");
    a.peers.lock().unwrap().get_mut(&peer).unwrap().at -= Duration::from_secs(TTL + 1);
    assert!(a.status()["peers"][0]["ip"].is_null());
    assert_eq!(a.status()["peers"][0]["grant"]["member"], "m1");
    let mut contact = a.authorize(&peer, 0, "list", &[], &json!({}))?.contact;
    assert!(a
        .authorize(&peer, 0, "put", &[], &json!({"name":"test"}))
        .is_err());
    contact.access = 0;
    a.config.lock().unwrap().save(contact)?;
    assert!(a.authorize(&peer, 0, "list", &[], &json!({})).is_err());
    a.profile("场务", false)?;
    assert!(a.authorize(&peer, 0, "send", &[], &json!({})).is_err());
    Ok(())
}
#[test]
fn manual_discovery_requests_a_single_reply_and_never_grants_access() -> Result<()> {
    let first = tempfile::tempdir()?;
    let second = tempfile::tempdir()?;
    let a = node(first.path())?;
    let b = node(second.path())?;
    let rx = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
    rx.set_read_timeout(Some(Duration::from_secs(2)))?;
    a.test_port.store(rx.local_addr()?.port() as usize, SeqCst);
    assert!(a.action("discover", json!({}), vec![]).is_err());
    a.config.lock().unwrap().set("统筹".into(), true)?;
    b.config.lock().unwrap().set("剪辑".into(), true)?;
    a.action("discover", json!({}), vec![])?;
    let mut buf = [0; 1024];
    let (n, _) = rx.recv_from(&mut buf)?;
    assert!(b.beacon(Ipv4Addr::LOCALHOST, &buf[..n])?);
    assert!(a.beacon(Ipv4Addr::LOCALHOST, &buf[..n]).is_err());
    let reply = b.announcement(false)?;
    for _ in 0..2 {
        assert!(!a.beacon(Ipv4Addr::LOCALHOST, reply.as_bytes())?);
    }
    let status = a.status();
    assert_eq!(status["peers"].as_array().unwrap().len(), 1);
    assert_eq!(status["peers"][0]["name"], "剪辑");
    assert!(status["peers"][0]["grant"].is_null());
    assert!(a.authorize(&b.key.id, 0, "list", &[], &json!({})).is_err());
    Ok(())
}
#[test]
fn loopback_share_transfer_and_scoped_tasks() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] = json!([{"id":"m1","name":"夏雨","group":"a0"}]);
    db["tasks"] = json!([
        {"id":"t1","assignee":"m1","pid":"p1","group":"a0","day":"2026-02-09","done":false,"notes":"布景"},
        {"id":"t2","pid":"p1","group":"a0","day":"2026-02-12","done":false,"notes":"未授权"}
    ]);
    let mut other = db["projects"][0].clone();
    other["id"] = json!("p2");
    other["title"] = json!("另一部作品");
    other["code"] = json!("AIGC-999");
    other["episodes"] = json!(99);
    other["files"] = json!([]);
    db["projects"].as_array_mut().unwrap().push(other);
    db["members"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"m2","name":"林清","group":"a0"}));
    db["tasks"].as_array_mut().unwrap().push(json!({"id":"t3","assignee":"m2","pid":"p2","group":"a0","day":"2026-02-10","done":true,"notes":"其他项目素材"}));
    db["tasks"].as_array_mut().unwrap().push(json!({"id":"t4","assignee":"m1","pid":"p2","group":"a0","day":"2026-02-11","done":false,"notes":"未加入的项目"}));
    store.commit(db, None, None)?;
    let b = node(home.path())?;
    let src = tempfile::tempdir()?;
    let a = node(src.path())?;
    let other_dir = tempfile::tempdir()?;
    let other = node(other_dir.path())?;
    b.config.lock().unwrap().save(Contact {
        id: other.key.id.clone(),
        alias: "林清".into(),
        member: "m2".into(),
        access: 0,
        inbox: false,
    })?;
    assert!(!b.online() && !other.online());
    b.action("add_members", json!({"pid":"p2","members":["m2"]}), vec![])?;
    assert!(b
        .action(
            "add_members",
            json!({"pid":"p2","members":["m1","missing"]}),
            vec![]
        )
        .is_err());
    assert!(!b.online() && !other.online());
    a.config.lock().unwrap().online = true;
    b.config.lock().unwrap().online = true;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    a.test_port
        .store(listener.local_addr()?.port() as usize, SeqCst);
    let listener_addr = listener.local_addr()?;
    listener.set_nonblocking(true)?;
    let server = b.clone();
    let handle = thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(35);
        while server.online() && Instant::now() < until {
            let Ok((stream, _)) = listener.accept() else {
                thread::sleep(Duration::from_millis(5));
                continue;
            };
            if let Ok(mut channel) = Channel::start(stream, &server.key, false) {
                if let Err(e) = server.serve(&mut channel, Ipv4Addr::LOCALHOST, 0) {
                    let _ = channel.send(json!({"error":e.to_string()}));
                }
            }
        }
    });
    let hello = a.action("probe", json!({"ip":"127.0.0.1"}), vec![])?;
    assert_eq!(hello["id"], b.key.id);
    let id = &b.key.id;
    let payload = json!({"id":id,"path":[]});
    assert!(a.action("list", payload.clone(), vec![]).is_err());
    let mut c = Contact {
        id: a.key.id.clone(),
        alias: "小夏".into(),
        member: "m1".into(),
        inbox: true,
        access: 2,
    };
    b.config.lock().unwrap().save(c.clone())?;
    let input = src.path().join("文件夹");
    fs::create_dir(&input)?;
    let data = vec![19; wire::CHUNK * 3 + 3];
    fs::write(input.join("测试.bin"), &data)?;
    fs::write(input.join("空.txt"), "")?;
    a.action("send", payload.clone(), vec![input.join("测试.bin")])?;
    assert_eq!(
        fs::read(
            home.path()
                .join(files::INBOX)
                .join(&a.key.id[..16])
                .join("测试.bin")
        )?,
        data
    );
    a.action("drop", json!({"id":id,"paths":[input],"path":[]}), vec![])?;
    assert!(a
        .action("put", payload.clone(), vec![input.clone()])
        .is_err());
    // Exercise native file clipboard only on an ephemeral GitHub-hosted desktop.
    if std::env::var("CHANGJI_RUNNER_TYPE").as_deref() == Ok("github-hosted")
        && std::env::var("CHANGJI_TEST_CLIPBOARD").as_deref() == Ok("1")
    {
        a.action(
            "copy",
            json!({"id":id,"path":["文件夹"],"name":"测试.bin","folder":false}),
            vec![],
        )?;
        a.action("paste", payload.clone(), vec![])?;
        assert_eq!(
            fs::read(home.path().join(files::SHARE).join("测试.bin"))?,
            data
        );
        a.action(
            "trash",
            json!({"id":id,"path":[],"name":"测试.bin"}),
            vec![],
        )?;
    }
    let dest = src.path().join("接收");
    fs::create_dir(&dest)?;
    a.action(
        "download",
        json!({"id":id,"path":[],"folder":true,"name":"文件夹"}),
        vec![dest.clone()],
    )?;
    assert_eq!(fs::read(dest.join("文件夹/测试.bin"))?, data);
    assert_eq!(fs::metadata(dest.join("文件夹/空.txt"))?.len(), 0);
    a.action(
        "rename",
        json!({"id":id,"path":[],"name":"文件夹","to":"成片"}),
        vec![],
    )?;
    assert!(a
        .action("list", json!({"id":id,"path":[".."]}), vec![])
        .is_err());
    a.action("trash", json!({"id":id,"path":[],"name":"成片"}), vec![])?;
    assert_eq!(
        a.action("list", payload.clone(), vec![])?["rows"],
        json!([])
    );
    assert!(fs::read_dir(home.path().join(files::TRASH))?.count() >= 1);
    assert!(
        a.action("tasks", payload.clone(), vec![]).is_err(),
        "member association alone must not grant projects"
    );
    let issued = b.action("issue", json!({"pid":"p1","ip":"127.0.0.1"}), vec![])?;
    let link = issued["link"].as_str().unwrap();
    assert!(!link.contains("p1"));
    other.test_port.store(a.test_port.load(SeqCst), SeqCst);
    other.config.lock().unwrap().online = true;
    let accept = json!({"link":link});
    let result = a.action("join", accept.clone(), vec![])?;
    assert_eq!(result["title"], "长河");
    assert_eq!(a.status()["hosts"][0]["id"], *id);
    assert!(other.status()["hosts"].as_array().unwrap().is_empty());
    // Even an authenticated collaborator with file write permission cannot
    // delete or restore scripts. The owner can pause an existing invitation.
    for op in ["delete_project", "restore_project"] {
        let mut channel = Channel::start(TcpStream::connect(listener_addr)?, &a.key, true)?;
        channel.send(json!({"op":op,"pid":"p1","path":[]}))?;
        assert!(channel
            .recv()
            .unwrap_err()
            .to_string()
            .contains("协作者无权"));
    }
    let mut owner = store.load()?.db;
    let original = owner["projects"][0].clone();
    owner["projects"][0]["stage"] = json!("pool");
    owner["projects"][0]["dir"] = json!("");
    owner["projects"][0]["deletedAt"] = json!("2026-01-02T01:02:03Z");
    store.commit(owner, None, None)?;
    assert!(a.action("tasks", payload.clone(), vec![]).is_err());
    assert!(other.action("join", accept.clone(), vec![]).is_err());
    assert!(b
        .action("add_members", json!({"pid":"p1","members":["m1"]}), vec![])
        .is_err());
    let mut owner = store.load()?.db;
    owner["projects"][0]
        .as_object_mut()
        .unwrap()
        .remove("deletedAt");
    store.commit(owner, None, None)?;
    assert_eq!(
        a.action("tasks", payload.clone(), vec![])?["projects"][0]["stage"],
        "pool"
    );
    let mut owner = store.load()?.db;
    owner["projects"][0] = original;
    store.commit(owner, None, None)?;
    let known = other.action("probe", json!({"ip":"127.0.0.1"}), vec![])?;
    assert_eq!(known["tasks"], true);
    assert_eq!(other.status()["hosts"][0]["id"], *id);
    let theirs = other.action("tasks", payload.clone(), vec![])?;
    assert_eq!(
        theirs["stats"],
        json!({"projects":1,"episodes":99,"tasks":1,"completed":1})
    );
    assert!(!theirs.to_string().contains("长河"));
    let list = a.action("tasks", payload.clone(), vec![])?;
    assert_eq!(
        list["stats"],
        json!({"projects":1,"episodes":8,"tasks":1,"completed":0})
    );
    assert!(!list.to_string().contains("另一部作品"));
    assert!(!list.to_string().contains("未加入的项目"));
    assert!(!list.to_string().contains("原稿"));
    assert!(a
        .action(
            "report",
            json!({"id":id,"rev":list["rev"],"task":"t4","notes":"不能写","done":true}),
            vec![]
        )
        .is_err());
    assert!(a.action("list", payload.clone(), vec![]).is_ok());
    assert!(other.action("list", payload.clone(), vec![]).is_err());
    assert_eq!(list["rows"].as_array().unwrap().len(), 1);
    assert!(!list.to_string().contains("未授权"));
    let mut report = json!({"id":id,"rev":list["rev"],"task":"t2","notes":"完成布景","done":true});
    assert!(a.action("report", report.clone(), vec![]).is_err());
    report["task"] = json!("t1");
    a.action("report", report.clone(), vec![])?;
    assert!(a.action("report", report, vec![]).is_err());
    assert_eq!(store.load()?.db["tasks"][0]["notes"], "完成布景");
    assert_eq!(
        other.action("tasks", payload.clone(), vec![])?["rev"],
        theirs["rev"]
    );
    assert_eq!(
        a.action("tasks", payload.clone(), vec![])?["stats"]["completed"],
        0
    );
    other.action("join", accept.clone(), vec![])?;
    other.action("join", accept.clone(), vec![])?;
    let updated = other.action("tasks", payload.clone(), vec![])?;
    assert_eq!(
        updated["stats"],
        json!({"projects":2,"episodes":107,"tasks":1,"completed":1})
    );
    assert!(!updated.to_string().contains("完成布景"));
    assert!(other
        .action(
            "report",
            json!({"id":id,"rev":updated["rev"],"task":"t1","notes":"不能写","done":false}),
            vec![]
        )
        .is_err());
    let passes = b.action("invites", json!({"pid":"p1"}), vec![])?;
    let rows = passes.as_array().unwrap();
    assert_eq!(rows.len(), 3);
    let device = rows.iter().find(|r| r["device"] == a.key.id).unwrap();
    b.action("revoke", json!({"pid":"p1","key":device["key"]}), vec![])?;
    assert!(a.action("join", accept, vec![]).is_err());
    let link = rows.iter().find(|r| r["kind"] == "link").unwrap();
    b.action("revoke", json!({"pid":"p1","key":link["key"]}), vec![])?;
    assert_eq!(
        other.action("tasks", payload.clone(), vec![])?["stats"]["projects"],
        2
    );
    let direct = b.action("invites", json!({"pid":"p2"}), vec![])?;
    b.action("revoke", json!({"pid":"p2","key":direct[0]["key"]}), vec![])?;
    assert_eq!(
        other.action("tasks", payload.clone(), vec![])?["stats"]["episodes"],
        8
    );
    // Prior device grants are deliberately the opposite of the member rules.
    let share = home.path().join(files::SHARE);
    fs::write(share.join("公开.txt"), "ok")?;
    fs::create_dir(share.join("素材"))?;
    fs::write(share.join("仅夏雨.txt"), "private")?;
    b.action(
        "share_rule",
        json!({"name":"","rule":{"access":1,"members":{"m2":2}}}),
        vec![],
    )?;
    b.action(
        "share_rule",
        json!({"name":"素材","rule":{"access":1,"members":{"m1":2}}}),
        vec![],
    )?;
    b.action(
        "share_rule",
        json!({"name":"仅夏雨.txt","rule":{"access":0,"members":{"m1":1}}}),
        vec![],
    )?;
    let public = a.action("list", payload.clone(), vec![])?;
    assert_eq!(public["access"], 1);
    assert!(public.to_string().contains("仅夏雨"));
    let limited = other.action("list", payload.clone(), vec![])?;
    assert_eq!(limited["access"], 2);
    assert!(!limited.to_string().contains("仅夏雨"));
    assert!(other
        .action(
            "download",
            json!({"id":id,"name":"仅夏雨.txt","path":[],"folder":false}),
            vec![other_dir.path().to_path_buf()]
        )
        .is_err());
    assert!(other
        .action(
            "trash",
            json!({"id":id,"name":"仅夏雨.txt","path":[]}),
            vec![]
        )
        .is_err());
    let create = json!({"id":id,"name":"新目录","path":[]});
    assert!(a.action("mkdir", create.clone(), vec![]).is_err());
    other.action("mkdir", create, vec![])?;
    let sub = json!({"id":id,"name":"设计","path":["素材"]});
    assert!(other.action("mkdir", sub.clone(), vec![]).is_err());
    a.action("mkdir", sub, vec![])?;
    assert_eq!(
        a.action("list", json!({"id":id,"path":["素材"]}), vec![])?["access"],
        2
    );
    b.action(
        "share_rule",
        json!({"name":"","rule":{"access":0,"members":{}}}),
        vec![],
    )?;
    let hidden = other.action("list", payload.clone(), vec![])?;
    assert_eq!(hidden["rows"].as_array().unwrap().len(), 1);
    assert_eq!(hidden["rows"][0]["name"], "素材");
    assert!(other
        .action("list", json!({"id":id,"path":["新目录"]}), vec![])
        .is_err());
    b.action("share_rule", json!({"name":"素材","rule":null}), vec![])?;
    assert!(other.action("list", payload.clone(), vec![]).is_err());
    assert_eq!(a.action("hello", json!({"id":id}), vec![])?["access"], 1);
    assert_eq!(
        other.action("hello", json!({"id":id}), vec![])?["access"],
        0
    );
    c.access = 1;
    c.member.clear();
    b.config.lock().unwrap().save(c)?;
    assert!(a
        .action(
            "mkdir",
            json!({"id":id,"path":[],"name":"不应成功"}),
            vec![]
        )
        .is_err());
    assert!(a.action("tasks", payload, vec![]).is_err());
    b.config.lock().unwrap().online = false;
    handle.join().unwrap();
    Ok(())
}
#[test]
fn share_path_guards() -> Result<()> {
    for name in [
        "..",
        ".",
        "a/b",
        "C:\\file",
        "a:stream",
        "nul.txt",
        "COM1",
        "secret.",
        "desktop.ini",
        ".private",
        "",
    ] {
        assert!(files::name(name).is_err(), "{name}");
    }
    #[cfg(unix)]
    {
        let tmp = tempfile::tempdir()?;
        let dir = files::base(tmp.path(), files::SHARE)?;
        std::os::unix::fs::symlink(tmp.path(), tmp.path().join(files::SHARE).join("outside"))?;
        assert!(files::walk(dir, &["outside".into()]).is_err());
    }
    Ok(())
}

#[test]
fn sharing_rules_persist_and_require_current_members() -> Result<()> {
    let (home, mut store, mut data, _) = crate::tests::fixture()?;
    data["members"] = json!([{"id":"m1","name":"夏雨","group":"a0"}]);
    store.commit(data, None, None)?;
    let a = node(home.path())?;
    let rule = json!({"name":"","rule":{"access":1,"members":{"m1":2}}});
    a.action("share_rule", rule.clone(), vec![])?;
    assert!(a
        .action(
            "share_rule",
            json!({"name":"","rule":{"access":3,"members":{}}}),
            vec![]
        )
        .is_err());
    assert!(a
        .action(
            "share_rule",
            json!({"name":"","rule":{"access":1,"members":{"missing":2}}}),
            vec![]
        )
        .is_err());
    drop(a);
    let a = node(home.path())?;
    assert_eq!(
        a.action("my_shares", json!({}), vec![])?["rules"][""],
        rule["rule"]
    );
    let c = Contact {
        id: "b".repeat(64),
        member: "m1".into(),
        access: 2,
        alias: String::new(),
        inbox: false,
    };
    assert_eq!(a.viewer(c.clone())?.root(), 2);
    let mut db = store.load()?.db;
    db["members"] = json!([]);
    store.commit(db, None, None)?;
    assert_eq!(a.viewer(c.clone())?.root(), 0);
    a.action("share_rule", json!({"name":"","rule":null}), vec![])?;
    assert_eq!(a.viewer(c)?.root(), 2);
    Ok(())
}

#[test]
fn studio_switch_keeps_authenticated_reports_live_and_isolated() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] = json!([{"id":"m1","name":"夏雨","group":"a0"}]);
    db["tasks"] = json!([{"id":"t1","assignee":"m1","pid":"p1","group":"a0","day":"2026-02-09","done":false,"notes":"原始"}]);
    store.commit(db.clone(), None, None)?;
    let open = || {
        App::open(
            home.path().into(),
            File::create(home.path().join("test.lock"))?,
        )
    };
    let app = open()?;
    let a = app.primary().unwrap();
    let client_dir = tempfile::tempdir()?;
    let client = node(client_dir.path())?;
    client.config.lock().unwrap().online = true;
    let authorize = |net: &Lan| -> Result<()> {
        net.config.lock().unwrap().save(Contact {
            id: client.key.id.clone(),
            alias: "小夏".into(),
            member: "m1".into(),
            access: 0,
            inbox: false,
        })?;
        net.invite_action("add_members", &json!({"pid":"p1","members":["m1"]}))?;
        Ok(())
    };
    authorize(&a)?;
    a.profile("主机", true)?;
    client.test_port.store(a.test_port.load(SeqCst), SeqCst);
    let first = client.action("probe", json!({"ip":"127.0.0.1"}), vec![])?;
    assert_eq!(first["id"], a.key.id);
    let tasks = |id: &str| client.action("tasks", json!({"id":id}), vec![]);
    let report = |id: &str, rev: &Value, note: &str| {
        client.action(
            "report",
            json!({"id":id,"rev":rev,"task":"t1","notes":note,"done":true}),
            vec![],
        )
    };
    let board = tasks(&a.key.id)?;
    let second = app.manage("create", "main", "海岸工作室")?;
    let key = second.as_str().unwrap();
    let b = app.net().unwrap();
    assert!(a.online() && b.online());
    db["projects"][0]["files"] = json!([]);
    db["projects"][0]["title"] = json!("海岸");
    b.store.lock().unwrap().commit(db, None, None)?;
    // Identical local task and project IDs must never redirect a pending report.
    report(&a.key.id, &board["rev"], "在后台完成甲")?;
    assert_eq!(store.load()?.db["tasks"][0]["notes"], "在后台完成甲");
    assert_eq!(
        b.store.lock().unwrap().load()?.db["tasks"][0]["notes"],
        "原始"
    );
    assert_eq!(tasks(&a.key.id)?["stats"]["completed"], 0);
    assert_eq!(
        store.load()?.db["tasks"][0]["submission"]["text"],
        "在后台完成甲"
    );
    client.remember(Ipv4Addr::LOCALHOST, &b.key.id, "海岸")?;
    assert!(tasks(&b.key.id).is_err());
    authorize(&b)?;
    client.routes.lock().unwrap().clear();
    let link = b.action("issue", json!({"pid":"p1","ip":"127.0.0.1"}), vec![])?;
    let joined = client.action("join", json!({"link":link["link"]}), vec![])?;
    assert_eq!(joined["studio"], "海岸工作室");
    let next = tasks(&b.key.id)?;
    assert_eq!(next["projects"][0]["title"], "海岸");
    app.manage("open", key, "main")?;
    report(&b.key.id, &next["rev"], "在后台完成乙")?;
    assert_eq!(tasks(&b.key.id)?["stats"]["completed"], 0);
    assert_eq!(
        b.store.lock().unwrap().load()?.db["tasks"][0]["submission"]["text"],
        "在后台完成乙"
    );
    assert_eq!(store.load()?.db["tasks"][0]["notes"], "在后台完成甲");
    app.manage("open", "main", key)?;
    assert_eq!(
        app.net().unwrap().store.lock().unwrap().load()?.db["tasks"][0]["notes"],
        "在后台完成乙"
    );
    b.profile("海岸", false)?;
    assert!(!a.online() && !b.online());
    assert!(tasks(&a.key.id).is_err());
    assert!(tasks(&b.key.id).is_err());
    // Simulate startup with a secondary workspace selected and online previously enabled.
    a.config.lock().unwrap().set("主机".into(), true)?;
    drop(app);
    let reopened = open()?;
    let primary = reopened.primary().unwrap();
    primary.resume()?;
    client
        .test_port
        .store(primary.test_port.load(SeqCst), SeqCst);
    assert_eq!(reopened.net().unwrap().key.id, b.key.id);
    assert_eq!(tasks(&a.key.id)?["stats"]["completed"], 0);
    assert_eq!(
        store.load()?.db["tasks"][0]["submission"]["text"],
        "在后台完成甲"
    );
    assert_eq!(tasks(&b.key.id)?["stats"]["completed"], 0);
    assert_eq!(
        b.store.lock().unwrap().load()?.db["tasks"][0]["submission"]["text"],
        "在后台完成乙"
    );
    primary.profile("主机", false)?;
    Ok(())
}

#[test]
fn two_of_ten_shared_projects_enforce_scoped_reads_writes_exports_and_revocation() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["members"] =
        json!([{"id":"m1","group":"a0","name":"小夏"},{"id":"m2","group":"a0","name":"林清"}]);
    db["projects"][0]["stage"] = json!("active");
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["notes"] = json!("资料备注");
    for i in 2..=10 {
        let mut p = db["projects"][0].clone();
        p["id"] = json!(format!("p{i}"));
        p["code"] = json!(format!("AIGC{i}"));
        p["files"] = json!([]);
        p["title"] = if i == 2 {
            json!("夏日")
        } else {
            json!(format!("隐藏项目{i}"))
        };
        if i > 2 {
            p["dir"] = json!("d1");
        }
        db["projects"].as_array_mut().unwrap().push(p);
    }
    for i in 1..=10 {
        db["tasks"].as_array_mut().unwrap().push(json!({"id":format!("t{i}"),"pid":format!("p{i}"),"assignee":"m1","group":"a0","day":"2026-02-12","notes":format!("排期{i}"),"done":false}));
    }
    db["tasks"].as_array_mut().unwrap().push(json!({"id":"other","pid":"p1","assignee":"m2","group":"a0","day":"2026-02-12","notes":"团队备注","done":false}));
    db["actual"] = json!({"2026-02-15":999});
    db["marks"] = json!({"a0:2026-02-12":{"text":"全局标注","color":"red"}});
    db["logs"] = json!([{"time":"2026","text":"私有日志"}]);
    store.commit(db, None, None)?;
    let client = tempfile::tempdir()?;
    let a = node(client.path())?;
    a.config.lock().unwrap().online = true;
    let host = node(home.path())?;
    host.config.lock().unwrap().save(Contact {
        id: a.key.id.clone(),
        alias: "夏".into(),
        member: "m1".into(),
        access: 0,
        inbox: false,
    })?;
    // The administrator grants two projects in one offline batch. The remote
    // client must only see these projects, including after a host restart.
    let batch = json!({"member":"m1","projects":[{"id":"p1","before":null},{"id":"p2","before":null}],
        "rights":{"report":true,"team":false,"details":false,"edit":false,"assign":false,"deliver":false,"export":false}});
    let mut invalid = batch.clone();
    invalid["member"] = json!("removed");
    assert!(host.action("batch_rights", invalid, vec![]).is_err());
    let applied = host.action("batch_rights", batch, vec![])?;
    assert_eq!(applied.as_object().unwrap().len(), 2);
    assert_eq!(
        host.action("member_rights", json!({"member":"m1"}), vec![])?,
        applied
    );
    let mut keys = vec![];
    for pid in ["p1", "p2"] {
        keys.push(host.action("invites", json!({"pid":pid}), vec![])?[0]["key"].clone());
    }
    let ro = json!({"report":false,"team":false,"details":false,"edit":false,"assign":false,"deliver":false,"export":false});
    let full = json!({"report":true,"team":true,"details":true,"edit":true,"assign":true,"deliver":true,"export":true});
    host.action(
        "set_rights",
        json!({"pid":"p2","member":"m1","key":keys[1],"rights":ro}),
        vec![],
    )?;
    drop(host);
    let host = node(home.path())?;
    host.profile("制作", true)?;
    a.test_port.store(host.test_port.load(SeqCst), SeqCst);
    a.action("probe", json!({"ip":"127.0.0.1"}), vec![])?;
    let read = |op: &str| a.action(op, json!({"id":host.key.id}), vec![]);
    let save = |rev: &Value, pid: &str, fields: Value, tasks: Value| {
        a.action(
            "shared_save",
            json!({"id":host.key.id,"pid":pid,"rev":rev,"fields":fields,"tasks":tasks}),
            vec![],
        )
    };
    let view = read("shared_view")?;
    let visible = &view["db"];
    assert_eq!(visible["projects"].as_array().unwrap().len(), 2);
    assert_eq!(visible["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(visible["members"].as_array().unwrap().len(), 1);
    assert_eq!(visible["groups"].as_array().unwrap().len(), 2);
    assert_eq!(visible["actual"], json!({}));
    for hidden in [
        "隐藏项目",
        "私有日志",
        "全局标注",
        "资料备注",
        "团队备注",
        "原稿",
        "林清",
        "排期10",
    ] {
        assert!(!view.to_string().contains(hidden), "leaked {hidden}");
    }
    assert!(read("shared_export").is_err());
    assert!(save(&view["rev"], "p1", json!({"notes":"不可修改"}), json!([])).is_err());
    let board = read("tasks")?;
    assert_eq!(board["stats"]["projects"], 2);
    assert_eq!(board["stats"]["episodes"], 16);
    assert!(a
        .action(
            "report",
            json!({"id":host.key.id,"rev":board["rev"],"task":"t2","notes":"不可回报","done":true}),
            vec![]
        )
        .is_err());
    let mut my_job = visible["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["pid"] == "p1")
        .unwrap()
        .clone();
    my_job["day"] = json!("2026-02-18");
    assert!(save(&view["rev"], "p1", json!({}), json!([my_job])).is_err());
    my_job["day"] = json!("2026-02-12");
    my_job["notes"] = json!("完成分镜");
    save(&view["rev"], "p1", json!({}), json!([my_job]))?;
    assert_eq!(store.load()?.db["tasks"][0]["notes"], "完成分镜");
    let grant = |r: &Value| {
        host.action(
            "set_rights",
            json!({"pid":"p1","member":"m1","key":keys[0],"rights":r}),
            vec![],
        )
    };
    grant(&full)?;
    let scoped = read("shared_view")?;
    assert_eq!(scoped["db"]["tasks"].as_array().unwrap().len(), 3);
    assert!(scoped.to_string().contains("团队备注"));
    assert!(!scoped.to_string().contains("隐藏项目"));
    let exported = read("shared_export")?;
    assert_eq!(exported["db"]["projects"].as_array().unwrap().len(), 1);
    assert!(!exported.to_string().contains("夏日"));
    assert!(exported.get("roster").is_none());
    let rev = &scoped["rev"];
    for pid in ["p2", "p3"] {
        assert!(save(rev, pid, json!({"title":"不允许"}), json!([])).is_err());
    }
    for fields in [
        json!({"deletedAt":"2026-01-01T00:00:00Z"}),
        json!({"stage":"discard"}),
        json!({"files":[]}),
        json!({"members":[]}),
    ] {
        assert!(save(rev, "p1", fields, json!([])).is_err());
    }
    let mut task = scoped["db"]["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "t1")
        .unwrap()
        .clone();
    task["assignee"] = json!("m2");
    task["id"] = json!("t3");
    assert!(save(rev, "p1", json!({}), json!([task])).is_err());
    task["id"] = json!("t1");
    save(rev, "p1", json!({"notes":"修改成功"}), json!([task]))?;
    assert!(save(rev, "p1", json!({"notes":"过期修改"}), json!([])).is_err());
    let after = store.load()?.db;
    assert_eq!(after["projects"].as_array().unwrap().len(), 10);
    assert_eq!(after["projects"][0]["notes"], "修改成功");
    assert_eq!(after["tasks"][0]["assignee"], "m2");
    assert_eq!(after["tasks"][2]["assignee"], "m1");
    assert_eq!(after["actual"]["2026-02-15"], 999);
    let latest = read("shared_view")?;
    save(
        &latest["rev"],
        "p1",
        json!({"stage":"film","film":"2026-02-15","hidden":false}),
        json!([]),
    )?;
    let last = read("shared_view")?;
    grant(&ro)?;
    assert!(save(&last["rev"], "p1", json!({"stage":"done"}), json!([])).is_err());
    assert!(read("shared_export").is_err());
    host.action("revoke", json!({"pid":"p1","key":keys[0]}), vec![])?;
    let one = read("shared_view")?;
    assert_eq!(one["db"]["projects"].as_array().unwrap().len(), 1);
    assert_eq!(one["db"]["projects"][0]["id"], "p2");
    let issued = host.action("issue", json!({"pid":"p2","ip":"127.0.0.1"}), vec![])?;
    a.action("join", json!({"link":issued["link"]}), vec![])?;
    let invites = host.action("invites", json!({"pid":"p2"}), vec![])?;
    let device = invites
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["kind"] == "device")
        .unwrap();
    assert_eq!(device["rights"], ro);
    let unused = host.action("issue", json!({"pid":"p2","ip":"127.0.0.1"}), vec![])?;
    host.action("revoke", json!({"pid":"p2","key":keys[1]}), vec![])?;
    for old in [&issued, &unused] {
        assert!(a
            .action("join", json!({"link":old["link"]}), vec![])
            .is_err());
    }
    assert!(read("shared_view").is_err());
    host.action("add_members", json!({"pid":"p2","members":["m1"]}), vec![])?;
    let again = read("shared_view")?;
    assert_eq!(again["rights"]["p2"]["report"], true);
    assert_eq!(again["rights"]["p2"]["assign"], false);
    host.action("add_members", json!({"pid":"p1","members":["m1"]}), vec![])?;
    let old = host.action("issue", json!({"pid":"p1","ip":"127.0.0.1"}), vec![])?;
    let latest = read("shared_view")?;
    let revoke = json!({"member":"m1","projects":[{"id":"p1","before":latest["rights"]["p1"]},{"id":"p2","before":latest["rights"]["p2"]}],"revoke":true});
    assert_eq!(host.action("batch_rights", revoke, vec![])?, json!({}));
    assert!(read("shared_view").is_err());
    assert!(read("shared_export").is_err());
    assert!(a
        .action("join", json!({"link":old["link"]}), vec![])
        .is_err());
    let fresh = host.action("issue", json!({"pid":"p1","ip":"127.0.0.1"}), vec![])?;
    a.action("join", json!({"link":fresh["link"]}), vec![])?;
    assert_eq!(
        read("shared_view")?["db"]["projects"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    host.profile("制作", false)?;
    Ok(())
}

#[test]
fn batch_members_updates_only_selected_people_in_one_project() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["members"] = json!([{"id":"m1","group":"a0","name":"小夏"},{"id":"m2","group":"a0","name":"林清"},{"id":"m3","group":"e0","name":"许冬"}]);
    let mut second = db["projects"][0].clone();
    second["id"] = json!("p2");
    second["code"] = json!("AIGC2");
    second["files"] = json!([]);
    db["projects"].as_array_mut().unwrap().push(second);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    host.action(
        "add_members",
        json!({"pid":"p1","members":["m1","m3"]}),
        vec![],
    )?;
    host.action(
        "add_members",
        json!({"pid":"p2","members":["m1","m2"]}),
        vec![],
    )?;
    let summary = |h: &Arc<Lan>| h.action("member_projects", json!({}), vec![]);
    assert_eq!(
        summary(&host)?,
        json!({"m1":["p1","p2"],"m2":["p2"],"m3":["p1"]})
    );
    let read = |h: &Arc<Lan>, mid: &str| h.action("member_rights", json!({"member":mid}), vec![]);
    let before = read(&host, "m1")?;
    let second = read(&host, "m2")?;
    let other = read(&host, "m3")?;
    let mut rights = before["p1"].clone();
    rights["report"] = json!(false);
    let batch = json!({"pid":"p1","members":[{"id":"m2","before":null},{"id":"m1","before":before["p1"]}],"rights":rights});
    for id in ["m2", "removed", ""] {
        let mut invalid = batch.clone();
        invalid["members"][1]["id"] = json!(id);
        assert!(host.action("batch_members", invalid, vec![]).is_err());
    }
    let mut stale = batch.clone();
    stale["members"][1]["before"] = rights.clone();
    assert!(host.action("batch_members", stale, vec![]).is_err());
    assert_eq!(read(&host, "m1")?, before);
    assert_eq!(read(&host, "m2")?, second);
    let mut missing = batch.clone();
    missing["pid"] = json!("removed");
    assert!(host.action("batch_members", missing, vec![]).is_err());
    host.action("batch_members", batch.clone(), vec![])?;
    assert!(host.action("batch_members", batch, vec![]).is_err());
    drop(host);
    let host = node(home.path())?;
    for mid in ["m1", "m2"] {
        assert_eq!(read(&host, mid)?, json!({"p1":rights,"p2":before["p2"]}));
    }
    assert_eq!(read(&host, "m3")?, other);
    let remove = json!({"pid":"p1","members":[{"id":"m1","before":rights},{"id":"m2","before":rights}],"revoke":true});
    assert_eq!(
        host.action("batch_members", remove, vec![])?,
        json!({"m3":other["p1"]})
    );
    assert_eq!(
        summary(&host)?,
        json!({"m1":["p2"],"m2":["p2"],"m3":["p1"]})
    );
    for mid in ["m1", "m2"] {
        assert_eq!(read(&host, mid)?, second);
    }
    assert_eq!(read(&host, "m3")?, other);
    Ok(())
}

#[test]
fn studio_defaults_follow_new_projects_and_preserve_exceptions() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["members"] =
        json!([{"id":"m1","group":"a0","name":"夏雨"},{"id":"m2","group":"a0","name":"林清"}]);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    let ro = json!({"report":false,"details":false,"team":false,"assign":false,"edit":false,"deliver":false,"export":false});
    let read = |h: &Arc<Lan>, mid: &str| {
        h.action(
            "member_rights",
            json!({"member":mid,"withDefault":true}),
            vec![],
        )
    };
    let add = |store: &mut Store, id: &str| -> Result<()> {
        let mut db = store.load()?.db;
        let mut p = db["projects"][0].clone();
        p["id"] = json!(id);
        p["code"] = json!(format!("AIGC{id}"));
        p["files"] = json!([]);
        db["projects"].as_array_mut().unwrap().push(p);
        store.commit(db, None, None)?;
        Ok(())
    };
    let selected = json!({"member":"m2","projects":[{"id":"p1","before":null}],"rights":ro});
    host.action("batch_rights", selected, vec![])?;
    let all = json!({"member":"m1","projects":[{"id":"p1","before":null}],"rights":ro,"allProjects":true,"previousDefault":null});
    host.action("batch_rights", all.clone(), vec![])?;
    add(&mut store, "p2")?;
    let rows = host.action("invites", json!({"pid":"p2"}), vec![])?;
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["member"], "m1");
    assert_eq!(rows[0]["rights"], ro);
    assert!(host.action("batch_rights", all, vec![]).is_err());
    host.action(
        "batch_members",
        json!({"pid":"p1","members":[{"id":"m1","before":ro}],"revoke":true}),
        vec![],
    )?;
    drop(host);
    let host = node(home.path())?;
    add(&mut store, "p3")?;
    let peer = "a".repeat(64);
    host.config.lock().unwrap().save(Contact {
        id: peer.clone(),
        member: "m1".into(),
        alias: "成员设备".into(),
        inbox: false,
        access: 0,
    })?;
    host.config.lock().unwrap().online = true;
    let view = host.shared(&peer, &json!({"op":"shared_view"}), host.epoch.load(SeqCst))?;
    assert_eq!(view["rights"], json!({"p2":ro,"p3":ro}));
    assert_eq!(view["db"]["projects"].as_array().unwrap().len(), 2);
    assert!(host
        .shared(
            &peer,
            &json!({"op":"shared_export"}),
            host.epoch.load(SeqCst)
        )
        .is_err());
    assert_eq!(
        read(&host, "m1")?,
        json!({"automatic":ro,"projects":{"p2":ro,"p3":ro}})
    );
    assert_eq!(
        read(&host, "m2")?,
        json!({"automatic":null,"projects":{"p1":ro}})
    );
    host.action(
        "batch_rights",
        json!({"member":"m1","stopAutomatic":true,"previousDefault":ro}),
        vec![],
    )?;
    add(&mut store, "p4")?;
    assert_eq!(
        read(&host, "m1")?,
        json!({"automatic":null,"projects":{"p2":ro,"p3":ro}})
    );
    let projects = json!([{"id":"p1","before":null},{"id":"p2","before":ro},{"id":"p3","before":ro},{"id":"p4","before":null}]);
    host.action("batch_rights",json!({"member":"m1","allProjects":true,"previousDefault":null,"rights":ro,"projects":projects}),vec![])?;
    let mut db = store.load()?.db;
    db["projects"][0]["deletedAt"] = json!("2026-12-23T00:00:00Z");
    store.commit(db, None, None)?;
    let revoke = json!({"member":"m1","allProjects":true,"previousDefault":ro,"revoke":true,"projects":[{"id":"p2","before":ro},{"id":"p3","before":ro},{"id":"p4","before":ro}]});
    host.action("batch_rights", revoke, vec![])?;
    let mut db = store.load()?.db;
    db["projects"][0]
        .as_object_mut()
        .unwrap()
        .remove("deletedAt");
    store.commit(db, None, None)?;
    add(&mut store, "p5")?;
    assert_eq!(read(&host, "m1")?, json!({"automatic":null,"projects":{}}));
    assert_eq!(
        read(&host, "m2")?,
        json!({"automatic":null,"projects":{"p1":ro}})
    );
    Ok(())
}

#[test]
fn offline_directory_links_only_known_devices_and_preserves_access() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["members"] =
        json!([{"id":"m1","group":"a0","name":"夏雨"},{"id":"m2","group":"a0","name":"林清"}]);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    let id = "a".repeat(64);
    let bind = |member: &str| host.action("link_member", json!({"id":id,"member":member}), vec![]);
    assert!(bind("m1").is_err());
    host.config.lock().unwrap().save(Contact {
        id: id.clone(),
        alias: "旧设备".into(),
        member: String::new(),
        inbox: false,
        access: 1,
    })?;
    assert!(bind("missing").is_err());
    bind("m1")?;
    assert!(bind("m2").is_err());
    drop(host);
    let host = node(home.path())?;
    let status = host.status();
    let grant = &status["peers"][0]["grant"];
    assert_eq!(grant["member"], "m1");
    assert_eq!(grant["alias"], "旧设备");
    assert_eq!(grant["access"], 1);
    assert_eq!(grant["inbox"], false);
    assert!(host.action(
        "member_rights",
        json!({"member":"m1","withDefault":true}),
        vec![]
    )?["projects"]
        .as_object()
        .is_some_and(|p| p.is_empty()));
    Ok(())
}

fn chat_route(client: &Arc<Lan>, server: &Arc<Lan>) -> Result<()> {
    client.remember(Ipv4Addr::LOCALHOST, &server.key.id, "同事")?;
    server.remember(Ipv4Addr::LOCALHOST, &client.key.id, "同事")?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    client
        .test_port
        .store(listener.local_addr()?.port() as usize, SeqCst);
    listener.set_nonblocking(true)?;
    let host = Arc::downgrade(server);
    thread::spawn(move || {
        while let Some(server) = host.upgrade() {
            if let Ok((stream, _)) = listener.accept() {
                if let Ok(mut ch) = Channel::start(stream, &server.key, false) {
                    if let Err(e) = server.serve(&mut ch, Ipv4Addr::LOCALHOST, 0) {
                        let _ = ch.send(json!({"error":e.to_string()}));
                    }
                }
            } else {
                thread::sleep(Duration::from_millis(5));
            }
        }
    });
    Ok(())
}
#[test]
fn chat_direct_group_queue_and_scoped_files() -> Result<()> {
    // Each client has its own SQLite database and a unique device identity.
    let dirs = [
        tempfile::tempdir()?,
        tempfile::tempdir()?,
        tempfile::tempdir()?,
    ];
    let a = node(dirs[0].path())?;
    let b = node(dirs[1].path())?;
    let c = node(dirs[2].path())?;
    chat_route(&a, &b)?;
    chat_route(&b, &a)?;
    chat_route(&c, &a)?;
    let dm = a.action("chat_create", json!({"ids":[b.key.id],"title":""}), vec![])?;
    let send = |net: &Arc<Lan>, rid: &Value, body: &str| {
        net.action("chat_send", json!({"room":rid,"text":body}), vec![])
    };
    let flush = |net: &Arc<Lan>| net.action("chat_flush", json!({}), vec![]);
    let history =
        |net: &Arc<Lan>, rid: &Value| net.action("chat_history", json!({"room":rid}), vec![]);
    send(&a, &dm, "离线存稿")?;
    flush(&a)?;
    assert_eq!(a.chat_counts(), (0, 1));
    for n in [&a, &b, &c] {
        n.config.lock().unwrap().online = true;
    }
    flush(&a)?;
    assert_eq!(a.chat_counts(), (0, 0));
    assert_eq!(b.chat_counts(), (1, 0));
    assert_eq!(history(&b, &dm)?[0]["text"], "离线存稿");
    assert_eq!(b.chat_counts(), (0, 0));
    send(&b, &dm, "收到")?;
    flush(&b)?;
    assert_eq!(history(&a, &dm)?[1]["text"], "收到");
    let source = tempfile::tempdir()?;
    let folder = source.path().join("样片");
    fs::create_dir(&folder)?;
    fs::write(folder.join("分镜.txt"), "第一版")?;
    let card = a.action("chat_folder", json!({"room":dm}), vec![folder.clone()])?;
    fs::write(folder.join("分镜.txt"), "第二版")?;
    flush(&a)?;
    assert_eq!(history(&b, &dm)?[2]["file"]["folder"], true);
    let files = b.action(
        "chat_history",
        json!({"room":dm,"files":true,"query":"样片","hidden":true}),
        vec![],
    )?;
    assert_eq!(files.as_array().unwrap().len(), 1);
    let matched = b.action(
        "chat_history",
        json!({"room":dm,"query":"存稿","hidden":true}),
        vec![],
    )?;
    assert_eq!(matched[0]["text"], "离线存稿");
    assert_eq!(
        b.action("chat_files", json!({}), vec![])?[0]["file"]["name"],
        "样片"
    );
    assert_eq!(c.action("chat_files", json!({}), vec![])?, json!([]));
    let out = tempfile::tempdir()?;
    let payload = json!({"id":a.key.id,"path":[".chat",card],"name":"样片","folder":true});
    assert!(c
        .action("download", payload.clone(), vec![out.path().into()])
        .is_err());
    b.action("download", payload, vec![out.path().into()])?;
    assert_eq!(
        fs::read_to_string(out.path().join("样片/分镜.txt"))?,
        "第一版"
    );
    assert!(b
        .action(
            "list",
            json!({"id":a.key.id,"path":[".chat",card,".."]}),
            vec![]
        )
        .is_err());
    assert!(chat::previewable("程序.exe").is_err());
    assert!(chat::previewable("分镜.txt").is_ok());
    let group = a.action(
        "chat_create",
        json!({"ids":[b.key.id,c.key.id],"title":"制作组"}),
        vec![],
    )?;
    // Direct each delivery to a separate loopback listener.
    a.peers.lock().unwrap().remove(&c.key.id);
    flush(&a)?;
    assert_eq!(a.chat_counts().1, 1);
    // C missed the invitation. B and C can still bootstrap the group while A is offline.
    a.config.lock().unwrap().online = false;
    b.peers.lock().unwrap().remove(&a.key.id);
    c.peers.lock().unwrap().remove(&a.key.id);
    chat_route(&b, &c)?;
    chat_route(&c, &b)?;
    let mut forged = b.action("chat_rooms", json!({}), vec![])?[0].clone();
    forged["title"] = json!("修改过的群名");
    assert!(c
        .receive_chat(
            &b.key.id,
            &json!({"message":{"id":Uuid::new_v4().to_string(),"room":forged,"body":"伪造群聊"}})
        )
        .is_err());
    send(&b, &group, "群内回复")?;
    flush(&b)?;
    assert_eq!(history(&c, &group)?[0]["text"], "群内回复");
    send(&c, &group, "群主离线仍可互聊")?;
    flush(&c)?;
    assert_eq!(history(&b, &group)?[2]["text"], "群主离线仍可互聊");
    assert_eq!((b.chat_counts().1, c.chat_counts().1), (1, 1));
    assert_eq!(history(&a, &group)?.as_array().unwrap().len(), 1);
    a.config.lock().unwrap().online = true;
    a.peers.lock().unwrap().remove(&b.key.id);
    chat_route(&a, &c)?;
    flush(&a)?;
    assert_eq!(a.chat_counts().1, 0);
    assert_eq!(history(&c, &group)?[0]["text"], "创建了群聊");
    chat_route(&b, &a)?;
    chat_route(&c, &a)?;
    flush(&b)?;
    flush(&c)?;
    flush(&b)?;
    assert_eq!((b.chat_counts().1, c.chat_counts().1), (0, 0));
    assert_eq!(history(&a, &group)?[1]["text"], "群内回复");
    assert_eq!(history(&a, &group)?[2]["text"], "群主离线仍可互聊");
    assert_eq!(history(&a, &group)?.as_array().unwrap().len(), 3);
    assert_eq!(history(&c, &dm)?, json!([]));
    assert!(send(&c, &dm, "无权限").is_err());
    assert!(a
        .action("chat_rooms", json!({}), vec![])?
        .as_array()
        .is_some_and(|rows| rows.len() == 2));
    let reopened = node(dirs[0].path())?;
    assert_eq!(history(&reopened, &dm)?[0]["text"], "离线存稿");
    Ok(())
}

#[test]
fn offline_author_relay_signed_ding_reopen_and_receipt() -> Result<()> {
    let dirs = [
        tempfile::tempdir()?,
        tempfile::tempdir()?,
        tempfile::tempdir()?,
        tempfile::tempdir()?,
    ];
    let a = node(dirs[0].path())?;
    let b = node(dirs[1].path())?;
    let c = node(dirs[2].path())?;
    let outsider = node(dirs[3].path())?;
    for net in [&a, &b, &c, &outsider] {
        net.config.lock().unwrap().online = true;
    }
    let link = |x: &Arc<Lan>, y: &Arc<Lan>| -> Result<()> {
        chat_route(x, y)?;
        x.beacon(Ipv4Addr::LOCALHOST, y.announcement(false)?.as_bytes())?;
        Ok(())
    };
    link(&a, &b)?;
    link(&c, &a)?;
    let room = a.action(
        "chat_create",
        json!({"ids":[b.key.id,c.key.id],"title":"离线补同步"}),
        vec![],
    )?;
    a.peers.lock().unwrap().remove(&c.key.id);
    let id = a.action(
        "chat_send",
        json!({"room":room,"text":"**今日交付** @后期","mentions":[c.key.id],"ding":true}),
        vec![],
    )?;
    let path = dirs[0].path().join("镜头.md");
    fs::write(&path, "样例")?;
    a.action("chat_file", json!({"room":room}), vec![path])?;
    let dm = a.action("chat_create", json!({"ids":[b.key.id],"title":""}), vec![])?;
    a.action("chat_send", json!({"room":dm,"text":"仅乙可见"}), vec![])?;
    a.flush_chat()?;
    assert_eq!(b.chat_counts().0, 4);
    assert_eq!(b.chat_notice()["priority"], 0);
    a.config.lock().unwrap().online = false;
    b.peers.lock().unwrap().remove(&a.key.id);
    let signed = b.load_message(id.as_str().unwrap())?;
    let mut edited = signed.clone();
    edited["body"] = json!("篡改文本");
    link(&b, &c)?;
    assert!(c
        .receive_chat(&b.key.id, &json!({"op":"chat_batch","items":[edited]}))
        .is_err());
    outsider.remember(Ipv4Addr::LOCALHOST, &b.key.id, "同事")?;
    assert!(outsider
        .receive_chat(&b.key.id, &json!({"op":"chat_batch","items":[signed]}))
        .is_err());
    assert_eq!(c.chat_counts().0, 0);
    // Recover from disk at B with A absent. No messages from B are required to start a sync.
    let forward = node(dirs[1].path())?;
    forward.config.lock().unwrap().online = true;
    link(&forward, &c)?;
    assert!(forward.has_chat_work());
    forward.flush_chat()?;
    assert_eq!(c.chat_counts().0, 3);
    assert_eq!(c.chat_notice()["priority"], 2);
    assert_eq!(
        c.action("chat_rooms", json!({}), vec![])?
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let read = |hidden| c.action("chat_history", json!({"room":room,"hidden":hidden}), vec![]);
    let rows = read(true)?;
    assert_eq!(rows[1]["from"], a.key.id);
    assert_eq!(rows[1]["relay"], b.key.id);
    assert_eq!(rows[1]["time"], signed["proof"]["time"]);
    assert_eq!(rows[1]["mentions"], json!([c.key.id]));
    assert_eq!(rows[1]["waiting"], true);
    assert_eq!(rows[2]["file"]["name"], "镜头.md");
    assert_eq!(c.chat_counts().0, 3);
    forward
        .chat
        .lock()
        .unwrap()
        .execute("UPDATE cursors SET seen=0", [])?;
    forward.flush_chat()?;
    assert_eq!(c.chat_counts().0, 3);
    read(false)?;
    assert_eq!(c.chat_counts().0, 0);
    assert_eq!(c.action("chat_rooms", json!({}), vec![])?[0]["priority"], 2);
    c.action("chat_confirm", json!({"id":id}), vec![])?;
    assert_eq!(read(true)?[1]["waiting"], false);
    a.config.lock().unwrap().online = true;
    a.peers.lock().unwrap().remove(&b.key.id);
    c.peers.lock().unwrap().clear();
    link(&a, &c)?;
    link(&c, &a)?;
    a.flush_chat()?;
    c.flush_chat()?;
    assert_eq!(read(true)?.as_array().unwrap().len(), 3);
    assert_eq!(c.chat_counts().0, 0);
    assert_eq!(
        a.action("chat_history", json!({"room":room}), vec![])?[1]["confirmed"],
        1
    );
    Ok(())
}

#[test]
fn paste_files_and_virtual_chunks_are_isolated() -> Result<()> {
    let home = tempfile::tempdir()?;
    let a = node(home.path())?;
    let peer = "b".repeat(64);
    a.remember(Ipv4Addr::LOCALHOST, &peer, "乙")?;
    let room = a.action("chat_create", json!({"ids":[peer],"title":""}), vec![])?;
    let dir = tempfile::tempdir()?;
    let folder = dir.path().join("资料");
    fs::create_dir(&folder)?;
    let path = folder.join("文档.md");
    fs::write(&path, "正文")?;
    assert_eq!(
        a.action("chat_paste", json!({"room":room}), vec![path, folder])?["count"],
        2
    );
    let token = a.action(
        "chat_upload_begin",
        json!({"room":room,"name":"粘贴.png","size":4}),
        vec![],
    )?;
    let args = json!({"room":room,"token":token,"offset":0,"data":"YWJjZA=="});
    assert!(a
        .action("chat_upload_finish", args.clone(), vec![])
        .is_err());
    a.action("chat_upload_chunk", args.clone(), vec![])?;
    assert!(a.action("chat_upload_chunk", args.clone(), vec![]).is_err());
    a.action("chat_upload_finish", args, vec![])?;
    assert_eq!(
        fs::read(
            home.path()
                .join("会话共享")
                .join(token.as_str().unwrap())
                .join("粘贴.png")
        )?,
        b"abcd"
    );
    assert_eq!(
        a.action("chat_files", json!({}), vec![])?
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(a
        .action(
            "chat_upload_begin",
            json!({"room":room,"name":"../坏文件","size":0}),
            vec![]
        )
        .is_err());
    Ok(())
}

#[test]
fn chat_large_history_and_queue_are_paged() -> Result<()> {
    let home = tempfile::tempdir()?;
    let a = node(home.path())?;
    a.config.lock().unwrap().online = true;
    let peer = "b".repeat(64);
    a.remember(Ipv4Addr::LOCALHOST, &peer, "乙")?;
    let room = a.action("chat_create", json!({"ids":[peer],"title":""}), vec![])?;
    {
        let db = a.chat.lock().unwrap();
        db.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
         INSERT INTO messages(id,room,sender,body,card,created) SELECT i,?1,?2,'第'||i||'条消息',CASE WHEN i%5=0 THEN json_object('name','文件'||i,'folder',0,'size',100) ELSE 'null' END,i FROM n",rusqlite::params![room.as_str().unwrap(),a.key.id])?;
        db.execute("INSERT INTO pending SELECT id,? FROM messages", [&peer])?;
    }
    for i in 0..250 {
        a.remember(Ipv4Addr::LOCALHOST, &format!("{i:064x}"), "组员")?;
    }
    let start = Instant::now();
    let page = a.action("chat_history", json!({"room":room}), vec![])?;
    assert_eq!(page.as_array().unwrap().len(), 100);
    let prev = a.action(
        "chat_history",
        json!({"room":room,"before":page[0]["seq"]}),
        vec![],
    )?;
    assert_eq!(prev[99]["seq"], 99900);
    let files = a.action("chat_files", json!({}), vec![])?;
    assert_eq!(files.as_array().unwrap().len(), 60);
    let files2 = a.action("chat_files", json!({"before":files[59]["seq"]}), vec![])?;
    assert_eq!(files2[0]["id"], "99700");
    assert_eq!(
        a.action("chat_files", json!({"query":"文件135"}), vec![])?[0]["file"]["name"],
        "文件13595"
    );
    assert_eq!(a.status()["peers"].as_array().unwrap().len(), 251);
    assert_eq!(a.chat_counts().1, 100000);
    eprintln!(
        "100k history / 20k files / 100k queue / 251 peers: {:?} for page reads, search and status",
        start.elapsed()
    );
    assert!(start.elapsed() < Duration::from_secs(10));
    Ok(())
}

#[test]
fn chat_batch_cursors_resume_after_multiple_rounds() -> Result<()> {
    let dirs = [
        tempfile::tempdir()?,
        tempfile::tempdir()?,
        tempfile::tempdir()?,
        tempfile::tempdir()?,
    ];
    let a = node(dirs[0].path())?;
    let b = node(dirs[1].path())?;
    let c = node(dirs[2].path())?;
    let d = node(dirs[3].path())?;
    for net in [&a, &b, &c, &d] {
        net.config.lock().unwrap().online = true;
    }
    let link = |x: &Arc<Lan>, y: &Arc<Lan>| -> Result<()> {
        x.peers.lock().unwrap().clear();
        chat_route(x, y)?;
        x.beacon(Ipv4Addr::LOCALHOST, y.announcement(false)?.as_bytes())?;
        Ok(())
    };
    link(&a, &b)?;
    for net in [&c, &d] {
        a.remember(Ipv4Addr::LOCALHOST, &net.key.id, "成员")?;
    }
    let room = a.action(
        "chat_create",
        json!({"ids":[b.key.id,c.key.id,d.key.id],"title":"批量补同步"}),
        vec![],
    )?;
    for net in [&c, &d] {
        a.peers.lock().unwrap().remove(&net.key.id);
    }
    for i in 1..=64 {
        a.action(
            "chat_send",
            json!({"room":room,"text":format!("第{i}条")}),
            vec![],
        )?;
    }
    for _ in 0..3 {
        a.flush_chat()?;
    }
    assert_eq!(b.chat_counts().0, 65);
    a.config.lock().unwrap().online = false;
    link(&b, &c)?;
    b.flush_chat()?;
    assert_eq!(c.chat_counts().0, 32);
    let resumed = node(dirs[1].path())?;
    resumed.config.lock().unwrap().online = true;
    link(&resumed, &c)?;
    resumed.flush_chat()?;
    resumed.flush_chat()?;
    assert_eq!(c.chat_counts().0, 65);
    resumed.config.lock().unwrap().online = false;
    b.config.lock().unwrap().online = false;
    link(&c, &d)?;
    for _ in 0..4 {
        c.flush_chat()?;
    }
    assert_eq!(d.chat_counts().0, 65);
    let all = d.action("chat_history", json!({"room":room}), vec![])?;
    for i in 1..=64 {
        assert_eq!(all[i]["text"], format!("第{i}条"));
        assert_eq!(all[i]["from"], a.key.id);
        assert_eq!(all[i]["relay"], c.key.id);
    }
    assert!(a.hub.outbound.load(SeqCst) == 0 && c.hub.outbound.load(SeqCst) == 0);
    Ok(())
}

#[test]
fn summary_paginates_and_filters_after_permission_check() {
    let rows = (0..10000)
        .map(|i| json!({"name":format!("分镜{i:04}.png"),"folder":false}))
        .collect::<Vec<_>>();
    let data = json!({"access":1,"rows":rows});
    let page = sharing::summary(data.clone(), &json!({"summary":true,"offset":48}));
    assert_eq!(page["rows"].as_array().unwrap().len(), 48);
    assert_eq!(page["rows"][0]["name"], "分镜0048.png");
    assert_eq!(page["total"], 10000);
    let hit = sharing::summary(data, &json!({"summary":true,"query":"9999"}));
    assert_eq!(hit["total"], 1);
    assert_eq!(hit["rows"][0]["name"], "分镜9999.png");
}

// Optional offline fixture for a separately identified WebKit smoke build.
// Exclusive directory creation protects any existing workspace.
#[test]
#[ignore = "manual offline native chat fixture"]
fn offline_chat_fixture() -> Result<()> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/chat-fixture");
    fs::create_dir(&dir)?;
    let local = node(&dir)?;
    ensure!(!local.online());
    let other = tempfile::tempdir()?;
    let source = node(other.path())?;
    source.config.lock().unwrap().name = "林清".into();
    source.remember(Ipv4Addr::LOCALHOST, &local.key.id, "验收设备")?;
    source.remember(Ipv4Addr::LOCALHOST, &"1".repeat(64), "夏雨")?;
    local.remember(Ipv4Addr::LOCALHOST, &source.key.id, "林清")?;
    let room = source.action(
        "chat_create",
        json!({"ids":[local.key.id,"1".repeat(64)],"title":"离线验收组"}),
        vec![],
    )?;
    let id=source.action("chat_send",json!({"room":room,"text":"## 第二集 · 分镜\n\n请确认 **镜头调整**。\n\n|场景|进展|\n|---|---|\n|客厅|完成|","mentions":[local.key.id],"ding":true}),vec![])?;
    let item = source.load_message(id.as_str().unwrap())?;
    local.receive_chat(&source.key.id, &json!({"op":"chat","message":item}))?;
    ensure!(local.chat_counts().0 == 1 && !local.online());
    Ok(())
}

#[test]
fn chat_group_files_relay_after_restart_and_nested_download() -> Result<()> {
    let dirs = (0..5)
        .map(|_| tempfile::tempdir())
        .collect::<io::Result<Vec<_>>>()?;
    let make = |i: usize| -> Result<Arc<Lan>> {
        let n = node(dirs[i].path())?;
        n.config.lock().unwrap().online = true;
        Ok(n)
    };
    let (a, b, c, d, outsider) = (make(0)?, make(1)?, make(2)?, make(3)?, make(4)?);
    let link = |x: &Arc<Lan>, y: &Arc<Lan>| -> Result<()> {
        x.peers.lock().unwrap().clear();
        chat_route(x, y)?;
        x.beacon(Ipv4Addr::LOCALHOST, y.announcement(false)?.as_bytes())?;
        Ok(())
    };
    let share = tempfile::tempdir()?;
    let folder = share.path().join("素材");
    fs::create_dir_all(folder.join("分镜/空文件夹"))?;
    fs::write(folder.join("分镜/甲.txt"), "原始镜头")?;
    fs::write(folder.join("分镜/乙.txt"), "另一份")?;
    let file = share.path().join("封面.png");
    let bytes = vec![57u8; wire::CHUNK * 3 + 11];
    fs::write(&file, &bytes)?;
    for p in [&b, &c, &d] {
        a.remember(Ipv4Addr::LOCALHOST, &p.key.id, "组员")?;
    }
    let room = a.action(
        "chat_create",
        json!({"ids":[b.key.id,c.key.id,d.key.id],"title":"群文件"}),
        vec![],
    )?;
    let origin = a.action(
        "chat_send",
        json!({"room":room,"text":"请看 **素材**"}),
        vec![],
    )?;
    let dropped = vec![folder, file];
    let guard = client::ChatDrop::default();
    let event = tauri::DragDropEvent::Drop {
        paths: dropped.clone(),
        position: tauri::PhysicalPosition::new(1., 1.),
    };
    guard.record(&event);
    assert!(guard.take(&json!({"paths":[share.path()]})).is_err());
    guard.record(&event);
    let chosen = guard.take(&json!({"paths":dropped}))?;
    assert!(guard.take(&json!({"paths":dropped})).is_err());
    assert_eq!(
        a.action("chat_drop", json!({"room":room,"replyTo":origin}), chosen)?["count"],
        2
    );
    let h = a.action("chat_history", json!({"room":room}), vec![])?;
    let folder_id = h[2]["id"].clone();
    let file_id = h[3]["id"].clone();
    assert_eq!(h[2]["quote"]["text"], "请看 **素材**");
    let reply = a.action(
        "chat_send",
        json!({"room":room,"text":"请确认","replyTo":folder_id}),
        vec![],
    )?;
    let dm = a.action("chat_create", json!({"ids":[b.key.id],"title":""}), vec![])?;
    assert!(a
        .action(
            "chat_send",
            json!({"room":dm,"text":"跨会话","replyTo":reply}),
            vec![]
        )
        .is_err());
    let get_folder = json!({"id":a.key.id,"path":[".chat",folder_id],"name":"素材","folder":true});
    let get_file = json!({"id":a.key.id,"path":[".chat",file_id],"name":"封面.png","folder":false});
    let list = json!({"id":a.key.id,"path":[".chat",folder_id,"素材","分镜"]});
    let child = json!({"id":a.key.id,"path":[".chat",folder_id,"素材","分镜"],"name":"甲.txt","folder":false});
    assert_eq!(
        a.action("list", list.clone(), vec![])?["rows"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    link(&a, &b)?;
    a.flush_chat()?;
    link(&b, &a)?;
    let save = |n: &Arc<Lan>, payload: &Value, dir: &Path| {
        n.action("download", payload.clone(), vec![dir.into()])
    };
    let out = tempfile::tempdir()?;
    let preview = tempfile::tempdir()?;
    b.action("list", list.clone(), vec![])?;
    let route = vec![
        ".chat".to_owned(),
        file_id.as_str().unwrap().to_string(),
        "封面.png".to_owned(),
    ];
    b.attachment_save(
        &a.key.id,
        &route,
        preview.path(),
        false,
        b.epoch.load(SeqCst),
        false,
    )?;
    assert_eq!(fs::read(preview.path().join("封面.png"))?, bytes);
    assert_eq!(
        b.chat
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM replicas", [], |r| r.get::<_, i64>(0))?,
        0
    );
    assert!(!dirs[1].path().join("群文件副本").exists());
    save(&b, &get_folder, out.path())?;
    save(&b, &get_file, out.path())?;
    // User modifications must not propagate.
    fs::write(out.path().join("素材/分镜/甲.txt"), "个人修改")?;
    fs::remove_file(out.path().join("封面.png"))?;
    a.config.lock().unwrap().online = false;
    drop(b);
    let b = make(1)?;
    link(&b, &c)?;
    b.flush_chat()?;
    link(&c, &b)?;
    let quoted = c.action("chat_history", json!({"room":room,"target":reply}), vec![])?;
    assert_eq!(quoted.as_array().unwrap().len(), 1);
    assert_eq!(quoted[0]["text"], "请确认");
    assert_eq!(quoted[0]["quote"]["file"]["name"], "素材");
    assert_eq!(quoted[0]["quote"]["from"], a.key.id);
    assert_eq!(
        c.action("list", list.clone(), vec![])?["source"],
        "群成员副本"
    );
    let out = tempfile::tempdir()?;
    assert_eq!(save(&c, &get_file, out.path())?["source"], "群成员副本");
    assert_eq!(fs::read(out.path().join("封面.png"))?, bytes);
    assert_eq!(save(&c, &get_folder, out.path())?["source"], "群成员副本");
    assert_eq!(
        fs::read_to_string(out.path().join("素材/分镜/甲.txt"))?,
        "原始镜头"
    );
    assert!(out.path().join("素材/分镜/空文件夹").is_dir());
    assert!(save(&c, &get_folder, out.path()).is_err());
    link(&outsider, &b)?;
    assert!(outsider
        .remote(
            &b.key.id,
            json!({"op":"get","replica":true,"path":get_file["path"],"name":"封面.png"})
        )
        .is_err());
    assert!(outsider
        .remote(
            &b.key.id,
            json!({"op":"list","replica":true,"path":list["path"]})
        )
        .is_err());
    b.config.lock().unwrap().online = false;
    link(&c, &d)?;
    c.flush_chat()?;
    link(&d, &c)?;
    let out = tempfile::tempdir()?;
    save(&d, &child, out.path())?;
    assert_eq!(fs::read_to_string(out.path().join("甲.txt"))?, "原始镜头");
    // Corrupt bytes pass the transport checksum but fail original signature verification.
    let blob: String = c.chat.lock().unwrap().query_row(
        "SELECT blob FROM replicas WHERE id=?",
        [file_id.as_str().unwrap()],
        |r| r.get(0),
    )?;
    fs::write(dirs[2].path().join("群文件副本").join(blob), "changed")?;
    assert!(save(&d, &get_file, out.path()).is_err());
    assert!(!out.path().join("封面.png").exists());
    c.config.lock().unwrap().online = false;
    d.peers.lock().unwrap().clear();
    let out = tempfile::tempdir()?;
    assert_eq!(save(&d, &child, out.path())?["source"], "本机副本");
    assert!(save(&d, &get_folder, out.path()).is_err());
    assert!(!out.path().join("素材").exists());
    Ok(())
}

#[test]
fn task_delivery_checks_grants_revision_and_persists_attachment() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] = json!([{"id":"m1","name":"夏雨","group":"a0"}]);
    db["taskTypes"] = json!(["资产", "剪辑", "顺场", "混音"]);
    db["tasks"] = json!([
        {"id":"t1","assignee":"m1","pid":"p1","group":"a0","day":"2026-02-09","done":false,"notes":"布景","step":"首集","taskType":"顺场"},
        {"id":"t2","pid":"p1","group":"a0","day":"2026-02-12","done":false,"notes":"未授权"}
    ]);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    let clientdir = tempfile::tempdir()?;
    let client = node(clientdir.path())?;
    host.config.lock().unwrap().save(Contact {
        id: client.key.id.clone(),
        alias: "小夏".into(),
        member: "m1".into(),
        access: 0,
        inbox: false,
    })?;
    host.invite_action("add_members", &json!({"pid":"p1","members":["m1"]}))?;
    for n in [&client, &host] {
        n.config.lock().unwrap().online = true
    }
    chat_route(&client, &host)?;
    let view = || client.action("shared_view", json!({"id":host.key.id}), vec![]);
    let first = view()?;
    assert_eq!(first["mine"], json!(["t1"]));
    assert_eq!(store.load()?.db["taskTypes"][3], "混音");
    assert_eq!(first["db"]["tasks"][0]["taskType"], "顺场");
    assert!(client.action("shared_save",json!({"id":host.key.id,"pid":"p1","rev":first["rev"],"fields":{},"tasks":[{"id":"t1","done":true}]}),vec![]).is_err());
    let bytes = vec![7u8; wire::CHUNK * 2 + 4];
    let path = clientdir.path().join("样片.mov");
    fs::write(&path, &bytes)?;
    let submit = |task: &str, rev: &Value, attach: bool| {
        client.action("task_submit",json!({"id":host.key.id,"pid":"p1","task":task,"text":"校对稿","location":"","attach":attach,"rev":rev,"by":"伪造"}),if attach{vec![path.clone()]}else{vec![]})
    };
    assert!(submit("t2", &first["rev"], true).is_err());
    assert!(submit("t1", &json!("stale"), true).is_err());
    assert!(!home.path().join("任务交付").exists());
    submit("t1", &first["rev"], true)?;
    assert!(submit("t1", &view()?["rev"], false).is_err());
    let mut saved = store.load()?.db;
    let task = &mut saved["tasks"][0];
    assert_eq!(task["notes"], "布景");
    assert_eq!(task["done"], false);
    assert_eq!(task["submission"]["by"], "夏雨");
    let id = text(&task["submission"]["file"], "id")?;
    assert_eq!(
        fs::read(home.path().join("任务交付").join(id).join("样片.mov"))?,
        bytes
    );
    task["submission"]["feedback"] = json!("调整");
    store.commit(saved, None, None)?;
    assert!(submit("t1", &first["rev"], false).is_err());
    submit("t1", &view()?["rev"], false)?;
    let mut saved = store.load()?.db;
    assert!(saved["tasks"][0]["submission"]["feedback"].is_null());
    saved["tasks"][0]["done"] = json!(true);
    store.commit(saved, None, None)?;
    assert!(submit("t1", &view()?["rev"], false).is_err());
    host.action("task_submit",json!({"pid":"p1","task":"t2","rev":store.load()?.db["rev"],"text":"","location":"","attach":true}),vec![path])?;
    assert_eq!(
        store.load()?.db["tasks"][1]["submission"]["file"]["name"],
        "样片.mov"
    );
    let backup = tempfile::tempdir()?;
    let state = store.load()?;
    crate::write_snapshot(&state, backup.path(), Some(home.path()))?;
    let other = tempfile::tempdir()?;
    let other_host = node(other.path())?;
    let mut other_store = other_host.store.lock().unwrap();
    other_store.restore_checked(backup.path())?;
    let id = text(&state.db["tasks"][1]["submission"]["file"], "id")?;
    let file = Path::new("任务交付").join(id).join("样片.mov");
    assert_eq!(fs::read(other.path().join(&file))?, bytes);
    fs::write(backup.path().join(file), b"changed")?;
    assert!(other_store.restore_checked(backup.path()).is_err());
    Ok(())
}

#[test]
fn task_alerts_follow_grants_retry_and_open_by_workspace() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] = json!([{"id":"m1","group":"a0","name":"夏雨"},{"id":"m2","group":"a0","name":"方舟"},{"id":"m3","group":"a0","name":"周可"}]);
    db["tasks"] = json!([{"id":"t1","assignee":"m1","helpers":["m2"],"pid":"p1","group":"a0","day":"2026-01-01","step":"首集顺场","notes":"交付说明不要在消息中泄露","done":false}]);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    let a = tempfile::tempdir()?;
    let b = tempfile::tempdir()?;
    let c = tempfile::tempdir()?;
    let owner = node(a.path())?;
    let helper = node(b.path())?;
    let other = node(c.path())?;
    host.config.lock().unwrap().online = true;
    for (client, mid) in [(&owner, "m1"), (&helper, "m2"), (&other, "m3")] {
        client.config.lock().unwrap().online = true;
        host.config.lock().unwrap().save(Contact {
            id: client.key.id.clone(),
            alias: "设备".into(),
            member: mid.into(),
            access: 0,
            inbox: false,
        })?;
        chat_route(client, &host)?;
    }
    let inbox = |n: &Arc<Lan>| n.action("chat_task_inbox", json!({}), vec![]);
    host.deliver_alerts(&owner.key.id)?;
    assert!(inbox(&owner)?.as_array().unwrap().is_empty());
    host.invite_action(
        "add_members",
        &json!({"pid":"p1","members":["m1","m2","m3"]}),
    )?;
    // Host is not in this device's joined list yet. Verify the reverse handshake.
    chat_route(&host, &owner)?;
    host.deliver_alerts(&owner.key.id)?;
    let first = inbox(&owner)?;
    assert_eq!(first[0]["kind"], "assigned");
    assert_eq!(first[0]["host"], host.key.id);
    assert_eq!(first[0]["task"], "t1");
    assert_eq!(first[0]["pid"], "p1");
    assert_eq!(first[0]["detail"], "负责人");
    assert!(!first.to_string().contains("交付说明"));
    assert_eq!(owner.status()["taskInbox"]["unread"], 1);
    let mut edit = store.load()?.db;
    edit["tasks"][0]["notes"] = json!("仅备注");
    store.commit(edit, None, None)?;
    // Lost transport receipt, then replay. Inbox remains unique.
    rusqlite::Connection::open(store.path())?.execute("DELETE FROM task_ack", [])?;
    host.deliver_alerts(&owner.key.id)?;
    assert_eq!(inbox(&owner)?, first);
    owner.action("chat_task_read", json!({"seq":first[0]["seq"]}), vec![])?;
    assert_eq!(owner.status()["taskInbox"]["unread"], 0);
    chat_route(&host, &other)?;
    host.deliver_alerts(&other.key.id)?;
    assert_eq!(inbox(&other)?, json!([]));
    let submit = || -> Result<()> {
        let view = owner.action("shared_view", json!({"id":host.key.id}), vec![])?;
        owner.action("task_submit",json!({"id":host.key.id,"task":"t1","pid":"p1","rev":view["rev"],"text":"第一版","location":""}),vec![])?;
        host.deliver_alerts("")?;
        Ok(())
    };
    submit()?;
    let submitted = inbox(&host)?;
    assert_eq!(submitted[0]["kind"], "submitted");
    assert_eq!(submitted[0]["host"], "");
    assert_eq!(submitted[0]["detail"], "夏雨");
    let mut edit = store.load()?.db;
    edit["tasks"][0]["submission"]["feedback"] = json!("调整节奏");
    store.commit(edit, None, None)?;
    chat_route(&host, &owner)?;
    host.deliver_alerts(&owner.key.id)?;
    assert_eq!(inbox(&owner)?[0]["kind"], "returned");
    assert_eq!(inbox(&owner)?[0]["detail"], "调整节奏");
    submit()?;
    let mut edit = store.load()?.db;
    edit["tasks"][0]["done"] = json!(true);
    store.commit(edit, None, None)?;
    host.deliver_alerts(&owner.key.id)?;
    assert_eq!(inbox(&owner)?[0]["kind"], "approved");
    assert_eq!(inbox(&host)?.as_array().unwrap().len(), 2);
    // Mark only the first snapshot read, preserving a newer submission.
    host.action(
        "chat_task_read",
        json!({"all":true,"seq":submitted[0]["seq"]}),
        vec![],
    )?;
    assert_eq!(host.status()["taskInbox"]["unread"], 1);
    assert_eq!(
        host.action(
            "chat_task_inbox",
            json!({"query":"顺场","unread":true}),
            vec![]
        )?
        .as_array()
        .unwrap()
        .len(),
        1
    );
    assert_eq!(
        host.action("chat_task_inbox", json!({"query":"不存在"}), vec![])?,
        json!([])
    );
    // A second host process resumes the helper's missed messages after restart.
    let reopened = node(home.path())?;
    reopened.config.lock().unwrap().online = true;
    chat_route(&helper, &reopened)?;
    chat_route(&reopened, &helper)?;
    reopened.beacon(Ipv4Addr::LOCALHOST, helper.announcement(false)?.as_bytes())?;
    reopened.schedule_alerts();
    for _ in 0..100 {
        if helper.status()["taskInbox"]["unread"] == 3 {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let cards = inbox(&helper)?;
    assert_eq!(cards.as_array().unwrap().len(), 3);
    assert_eq!(cards[2]["detail"], "协作成员");
    assert_eq!(cards[1]["kind"], "returned");
    assert_eq!(cards[0]["kind"], "approved");
    // Remove the grant while a new task waits for delivery.
    let mut edit = store.load()?.db;
    edit["tasks"].as_array_mut().unwrap().push(json!({"id":"t2","pid":"p1","group":"a0","assignee":"m2","day":"2026-02-03","done":false,"notes":""}));
    store.commit(edit, None, None)?;
    let rights = helper.action("shared_view", json!({"id":reopened.key.id}), vec![])?["rights"]
        ["p1"]
        .clone();
    reopened.action(
        "batch_rights",
        json!({"member":"m2","projects":[{"id":"p1","before":rights}],"revoke":true}),
        vec![],
    )?;
    reopened.deliver_alerts(&helper.key.id)?;
    assert_eq!(inbox(&helper)?, cards);
    Ok(())
}

#[test]
fn task_alerts_only_follow_committed_role_changes() -> Result<()> {
    let (_home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] =
        json!([{"id":"m1","group":"a0","name":"小雨"},{"id":"m2","group":"a0","name":"小方"}]);
    db["tasks"] = json!([{"id":"t1","assignee":"m1","helpers":["m2"],"pid":"p1","group":"a0","day":"2026-01-01","done":false,"notes":""}]);
    store.commit(db, None, None)?;
    let db = rusqlite::Connection::open(store.path())?;
    let pending = || -> Result<Vec<String>> {
        let mut q = db.prepare(
            "SELECT recipient||'/'||(payload->>'detail') FROM task_events ORDER BY recipient",
        )?;
        let rows = q
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    };
    assert_eq!(pending()?, ["m1/负责人", "m2/协作成员"]);
    let mut edit = store.load()?.db;
    edit["tasks"][0]["assignee"] = json!("m2");
    edit["tasks"][0]["helpers"] = json!([]);
    db.execute_batch("CREATE TRIGGER simulated_failure BEFORE DELETE ON tasks BEGIN SELECT RAISE(ABORT,'rollback');END;")?;
    assert!(store.commit(edit.clone(), None, None).is_err());
    assert_eq!(pending()?, ["m1/负责人", "m2/协作成员"]);
    db.execute_batch("DROP TRIGGER simulated_failure")?;
    store.commit(edit, None, None)?;
    assert_eq!(pending()?, ["m2/负责人"]);
    Ok(())
}

#[test]
fn task_discussion_mentions_replies_media_and_revocation() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] =
        json!([{"id":"m1","group":"a0","name":"夏雨"},{"id":"m2","group":"a0","name":"方舟"}]);
    db["tasks"] = json!([{"id":"t1","assignee":"m1","pid":"p1","group":"a0","day":"2026-01-01","notes":"","done":false},{"id":"t2","assignee":"m2","pid":"p1","group":"a0","day":"2026-01-02","notes":"","done":false}]);
    store.commit(db, None, None)?;
    let rev = store.load()?.db["rev"].clone();
    let host = node(home.path())?;
    let dir = tempfile::tempdir()?;
    let client = node(dir.path())?;
    for n in [&host, &client] {
        n.config.lock().unwrap().online = true;
    }
    host.config.lock().unwrap().save(Contact {
        id: client.key.id.clone(),
        alias: "小夏".into(),
        member: "m1".into(),
        access: 0,
        inbox: false,
    })?;
    host.invite_action("add_members", &json!({"pid":"p1","members":["m1"]}))?;
    chat_route(&client, &host)?;
    chat_route(&host, &client)?;
    host.beacon(Ipv4Addr::LOCALHOST, client.announcement(false)?.as_bytes())?;
    let inbox = |n: &Arc<Lan>| n.action("chat_task_inbox", json!({}), vec![]);
    let scope = json!({"id":host.key.id,"pid":"p1","task":"t1"});
    let page = client.action("task_comments", scope.clone(), vec![])?;
    assert_eq!(page["me"], "m1");
    assert_eq!(page["canPost"], true);
    assert_eq!(page["people"].as_array().unwrap().len(), 2);
    let mut bad = scope.clone();
    bad["task"] = json!("t2");
    assert!(client.action("task_comments", bad, vec![]).is_err());
    let mut draft = json!({"id":host.key.id,"pid":"p1","task":"t1","author":"m2","text":"请看素材","token":Uuid::new_v4().to_string(),"mentions":["m2"],"reply":""});
    assert!(client
        .action("task_comment_post", draft.clone(), vec![])
        .is_err());
    draft["mentions"] = json!([""]);
    draft["attach"] = json!("folder");
    let src = dir.path().join("素材");
    fs::create_dir_all(src.join("一/空目录"))?;
    let data = vec![27u8; wire::CHUNK * 2 + 1];
    fs::write(src.join("一/图.png"), &data)?;
    let post = || client.action("task_comment_post", draft.clone(), vec![src.clone()]);
    let id = post()?["id"].clone();
    assert_eq!(post()?["duplicate"], true);
    host.deliver_alerts("")?;
    let cards = inbox(&host)?;
    assert_eq!(cards.as_array().unwrap().len(), 1);
    assert_eq!(cards[0]["kind"], "mention");
    assert_eq!(cards[0]["comment"], id);
    let mut reply = json!({"id":"","pid":"p1","task":"t2","text":"收到","token":Uuid::new_v4().to_string(),"mentions":[],"reply":id});
    assert!(host
        .action("task_comment_post", reply.clone(), vec![])
        .is_err());
    reply["task"] = json!("t1");
    let second = host.action("task_comment_post", reply.clone(), vec![])?;
    host.deliver_alerts(&client.key.id)?;
    assert_eq!(inbox(&client)?[0]["kind"], "reply");
    assert_eq!(inbox(&client)?[0]["comment"], second["id"]);
    let mut get = json!({"id":host.key.id,"pid":"p1","task":"t1","comment":id,"path":["素材","一"],"name":"图.png","folder":false});
    let out = tempfile::tempdir()?;
    let download =
        |v: Value| client.action("task_comment_download", v, vec![out.path().to_path_buf()]);
    assert_eq!(
        client.action("task_comment_files", get.clone(), vec![])?["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    download(get.clone())?;
    assert_eq!(fs::read(out.path().join("图.png"))?, data);
    assert!(download(get.clone()).is_err());
    get["path"] = json!(["素材", ".."]);
    assert!(client
        .action("task_comment_files", get.clone(), vec![])
        .is_err());
    get["path"] = json!([]);
    get["name"] = json!("素材");
    get["folder"] = json!(true);
    download(get.clone())?;
    assert!(out.path().join("素材/一/空目录").is_dir());
    let mut local_get = get.clone();
    local_get["id"] = json!("");
    let saved = tempfile::tempdir()?;
    host.action(
        "task_comment_download",
        local_get,
        vec![saved.path().to_owned()],
    )?;
    reply["token"] = json!(Uuid::new_v4().to_string());
    reply["reply"] = json!("");
    reply["attach"] = json!("file");
    reply["text"] = json!("");
    host.action("task_comment_post", reply, vec![src.join("一/图.png")])?;
    host.deliver_alerts(&client.key.id)?;
    assert_eq!(inbox(&client)?[0]["kind"], "comment");
    let page = client.action("task_comments", scope.clone(), vec![])?;
    assert_eq!(page["count"], 3);
    assert_eq!(page["items"][0]["author"], "m1");
    assert_eq!(page["items"][1]["quote"]["id"], id);
    assert_eq!(store.load()?.db["rev"], rev);
    let backup = tempfile::tempdir()?;
    crate::write_snapshot(&store.load()?, backup.path(), Some(home.path()))?;
    let target = tempfile::tempdir()?;
    let copy = node(target.path())?;
    copy.store.lock().unwrap().restore_checked(backup.path())?;
    let local = json!({"id":"","pid":"p1","task":"t1","focus":id});
    assert_eq!(
        copy.action("task_comments", local, vec![])?["items"],
        page["items"]
    );
    assert_eq!(
        fs::read(
            target
                .path()
                .join("任务讨论")
                .join(id.as_str().unwrap())
                .join("素材/一/图.png")
        )?,
        data
    );
    let rights =
        client.action("shared_view", json!({"id":host.key.id}), vec![])?["rights"]["p1"].clone();
    let mut readonly = rights.clone();
    readonly["report"] = json!(false);
    readonly["team"] = json!(true);
    host.action(
        "batch_rights",
        json!({"member":"m1","projects":[{"id":"p1","before":rights}],"rights":readonly}),
        vec![],
    )?;
    assert_eq!(
        client.action("task_comments", scope.clone(), vec![])?["canPost"],
        false
    );
    assert!(post().is_err());
    let team = json!({"id":"","pid":"p1","task":"t2","text":"麻烦核对","token":Uuid::new_v4().to_string(),"mentions":["m1"]});
    host.action("task_comment_post", team.clone(), vec![])?;
    host.schedule_alerts();
    for _ in 0..100 {
        if inbox(&client)?[0]["kind"] == "mention" {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(inbox(&client)?[0]["task"], "t2");
    assert_eq!(inbox(&client)?[0]["kind"], "mention");
    host.action(
        "batch_rights",
        json!({"member":"m1","projects":[{"id":"p1","before":readonly}],"revoke":true}),
        vec![],
    )?;
    let local = json!({"id":"","pid":"p1","task":"t1","focus":id});
    assert_eq!(
        host.action("task_comments", local.clone(), vec![])?["people"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for i in 0..41 {
        let post = json!({"id":"","pid":"p1","task":"t1","text":format!("第{i}条"),"token":Uuid::new_v4().to_string(),"mentions":[]});
        host.action("task_comment_post", post, vec![])?;
    }
    let earlier = host.action("task_comments", local, vec![])?;
    assert_eq!(earlier["offset"], 40);
    assert_eq!(earlier["items"][0]["id"], id);
    store.auto_backup(&store.load()?, true)?;
    let recent = store.snapshots()?.remove(0);
    let snapshot = home.path().join("自动备份").join(recent);
    assert!(!snapshot.join("任务讨论").exists());
    copy.store.lock().unwrap().restore_checked(&snapshot)?;
    assert_eq!(
        copy.action(
            "task_comments",
            json!({"id":"","pid":"p1","task":"t1"}),
            vec![]
        )?["count"],
        44
    );
    assert!(client.action("task_comments", scope, vec![]).is_err());
    let after = tempfile::tempdir()?;
    assert!(client
        .action(
            "task_comment_download",
            get,
            vec![after.path().to_path_buf()]
        )
        .is_err());
    Ok(())
}

#[test]
fn discussion_drop_stays_on_sender_until_host_download() -> Result<()> {
    let (home, mut store, mut db, _) = crate::tests::fixture()?;
    db["projects"][0]["dir"] = json!("d0");
    db["projects"][0]["stage"] = json!("active");
    db["members"] = json!([{"id":"m1","group":"a0","name":"林夕"}]);
    db["tasks"] = json!([{"id":"t1","assignee":"m1","pid":"p1","group":"a0","day":"2026-01-01","done":false,"notes":""}]);
    store.commit(db, None, None)?;
    let host = node(home.path())?;
    let dir = tempfile::tempdir()?;
    let client = node(dir.path())?;
    host.config.lock().unwrap().online = true;
    client.config.lock().unwrap().online = true;
    host.config.lock().unwrap().save(Contact {
        id: client.key.id.clone(),
        alias: "设备".into(),
        member: "m1".into(),
        access: 0,
        inbox: false,
    })?;
    host.invite_action("add_members", &json!({"pid":"p1","members":["m1"]}))?;
    chat_route(&client, &host)?;
    let original=host.action("task_comment_post",json!({"id":"","pid":"p1","task":"t1","token":Uuid::new_v4().to_string(),"text":"发一下素材","mentions":[]}),vec![])?;
    let source = tempfile::tempdir()?;
    let doc = source.path().join("场次.txt");
    let folder = source.path().join("参考");
    fs::create_dir_all(folder.join("图/空目录"))?;
    fs::write(folder.join("图/说明.md"), "说明")?;
    fs::write(&doc, "初版")?;
    let paths = vec![doc.clone(), folder.clone()];
    let guard = client::ChatDrop::default();
    let event = tauri::DragDropEvent::Drop {
        paths: paths.clone(),
        position: tauri::PhysicalPosition::new(30., 50.),
    };
    let mut payload = json!({"pid":"p1","task":"t1","id":host.key.id,"paths":paths,
        "tokens":[Uuid::new_v4().to_string(),Uuid::new_v4().to_string()],
        "text":"已核对","mentions":[""],"reply":original["id"]});
    assert!(client
        .action("task_comment_drop", payload.clone(), vec![])
        .is_err());
    guard.record(&event);
    assert!(guard.take(&json!({"paths":[doc]})).is_err());
    let send = |v: &Value| -> Result<Value> {
        guard.record(&event);
        let chosen = guard.take(v)?;
        assert!(guard.take(v).is_err());
        client.action("task_comment_drop", v.clone(), chosen)
    };
    let result = send(&payload)?;
    assert_eq!(result["count"], 2);
    assert_eq!(send(&payload)?, result);
    assert_eq!(fs::read_to_string(&doc)?, "初版");
    fs::write(&doc, "修改后")?;
    fs::remove_dir_all(folder)?;
    payload["tokens"] = json!([Uuid::new_v4().to_string(), Uuid::new_v4().to_string()]);
    let partial = send(&payload)?;
    assert_eq!(partial["count"], 1);
    assert!(partial["error"].as_str().unwrap().contains("参考"));
    client.config.lock().unwrap().online = false;
    let page = host.action(
        "task_comments",
        json!({"id":"","pid":"p1","task":"t1"}),
        vec![],
    )?;
    assert_eq!(page["count"], 4);
    assert!(!page.to_string().contains(source.path().to_str().unwrap()));
    let row = &page["items"][1];
    assert_eq!(row["quote"]["id"], original["id"]);
    assert_eq!(row["mentions"][0]["name"], "管理员");
    assert_eq!(row["text"], "已核对");
    let second = &page["items"][2];
    assert_eq!(second["id"], result["id"]);
    assert_eq!(second["text"], "");
    assert_eq!(second["mentions"], json!([]));
    let root = home.path().join("任务讨论");
    let backup = tempfile::tempdir()?;
    crate::write_snapshot(&store.load()?, backup.path(), Some(home.path()))?;
    assert!(!backup
        .path()
        .join("任务讨论")
        .join(text(row, "id")?)
        .exists());
    let get = json!({"id":"","pid":"p1","task":"t1","comment":row["id"],"path":[],"name":"场次.txt","folder":false});
    let save = |n: &Arc<Lan>, v: &Value| -> Result<String> {
        let dir = tempfile::tempdir()?;
        n.action(
            "task_comment_download",
            v.clone(),
            vec![dir.path().to_owned()],
        )?;
        Ok(fs::read_to_string(dir.path().join(text(v, "name")?))?)
    };
    chat_route(&host, &client)?;
    assert!(save(&host, &get).is_err());
    client.config.lock().unwrap().online = true;
    let viewer_home = tempfile::tempdir()?;
    let viewer = node(viewer_home.path())?;
    viewer.config.lock().unwrap().online = true;
    host.config.lock().unwrap().save(Contact {
        id: viewer.key.id.clone(),
        alias: "第二台".into(),
        member: "m1".into(),
        access: 0,
        inbox: false,
    })?;
    chat_route(&viewer, &host)?;
    viewer
        .test_routes
        .lock()
        .unwrap()
        .insert(host.key.id.clone(), viewer.test_port.load(SeqCst) as u16);
    chat_route(&viewer, &client)?;
    let mut remote = get.clone();
    remote["id"] = json!(host.key.id);
    assert_eq!(save(&viewer, &remote)?, "初版");
    let mut direct = remote.clone();
    direct["op"] = json!("task_source_get");
    direct["host"] = json!(host.key.id);
    direct["offer"] = row["file"]["offer"].clone();
    direct["task"] = json!("other");
    assert!(viewer.remote(&client.key.id, direct.clone()).is_err());
    direct["task"] = json!("t1");
    let grant = host
        .config
        .lock()
        .unwrap()
        .contacts
        .remove(&viewer.key.id)
        .unwrap();
    assert!(viewer.remote(&client.key.id, direct).is_err());
    host.config
        .lock()
        .unwrap()
        .contacts
        .insert(viewer.key.id.clone(), grant);
    let part = json!({"id":"","pid":"p1","task":"t1","comment":second["id"],"path":["参考","图"],"name":"说明.md","folder":false});
    assert_eq!(
        host.action("task_comment_files", part.clone(), vec![])?["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(!root.join(text(row, "id")?).exists());
    client.config.lock().unwrap().online = false;
    assert!(save(&viewer, &remote).is_err());
    client.config.lock().unwrap().online = true;
    assert_eq!(save(&host, &get)?, "初版");
    assert_eq!(save(&host, &part)?, "说明");
    client.config.lock().unwrap().online = false;
    assert_eq!(save(&viewer, &remote)?, "初版");
    assert_eq!(save(&host, &part)?, "说明");
    assert_eq!(
        host.action("task_comment_files", part.clone(), vec![])?["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut unkept = get.clone();
    unkept["comment"] = page["items"][3]["id"].clone();
    assert!(save(&host, &unkept).is_err());
    let backup = tempfile::tempdir()?;
    crate::write_snapshot(&store.load()?, backup.path(), Some(home.path()))?;
    let restored = tempfile::tempdir()?;
    let copy = node(restored.path())?;
    copy.store.lock().unwrap().restore_checked(backup.path())?;
    assert_eq!(save(&copy, &part)?, "说明");
    assert_eq!(save(&copy, &get)?, "初版");
    Ok(())
}

#[test]
fn chat_rooms_reuse_content_without_sharing_permissions() -> Result<()> {
    let home = tempfile::tempdir()?;
    let second = tempfile::tempdir()?;
    let third = tempfile::tempdir()?;
    let c = node(third.path())?;
    let source = tempfile::tempdir()?;
    let a = node(home.path())?;
    let b = node(second.path())?;
    chat_route(&a, &b)?;
    chat_route(&a, &c)?;
    let dm = a.action("chat_create", json!({"ids":[b.key.id],"title":""}), vec![])?;
    let group = a.action(
        "chat_create",
        json!({"ids":[b.key.id,c.key.id],"title":"制作组"}),
        vec![],
    )?;
    let folder = source.path().join("素材");
    fs::create_dir(&folder)?;
    let original = folder.join("分镜.txt");
    fs::write(&original, "初版")?;
    let file = a.action("chat_file", json!({"room":dm}), vec![original.clone()])?;
    let dir = a.action("chat_folder", json!({"room":group}), vec![folder])?;
    let shares = home.path().join("会话共享");
    let one = shares.join(file.as_str().unwrap()).join("分镜.txt");
    let two = shares.join(dir.as_str().unwrap()).join("素材/分镜.txt");
    assert!(same_file::is_same_file(&one, &two)?);
    assert!(!same_file::is_same_file(&original, &one)?);
    fs::write(original, "改稿")?;
    assert_eq!(fs::read_to_string(two)?, "初版");
    let route = |id: &Value| vec![".chat".into(), id.as_str().unwrap().into()];
    assert!(a.chat_dir(&c.key.id, &route(&file)).is_err());
    assert!(a.chat_dir(&c.key.id, &route(&dir)).is_ok());
    let author = &a.key.id;
    assert_eq!(a.cache_room(file.as_str().unwrap(), author)?.kind, "私聊");
    assert_eq!(a.cache_room(dir.as_str().unwrap(), author)?.title, "制作组");
    assert!(a.cache_room(dir.as_str().unwrap(), &b.key.id).is_err());
    Ok(())
}
