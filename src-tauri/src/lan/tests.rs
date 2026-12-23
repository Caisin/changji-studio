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
        1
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
    assert_eq!(tasks(&a.key.id)?["stats"]["completed"], 1);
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
    assert_eq!(tasks(&b.key.id)?["stats"]["completed"], 1);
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
    assert_eq!(tasks(&a.key.id)?["stats"]["completed"], 1);
    assert_eq!(tasks(&b.key.id)?["stats"]["completed"], 1);
    primary.profile("主机", false)?;
    Ok(())
}
