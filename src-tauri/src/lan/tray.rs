use super::*;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle,
};

struct Service(MenuItem<tauri::Wry>);
pub fn reveal(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
pub fn refresh(app: &AppHandle) {
    let state = app.state::<Service>();
    let net = app.state::<App>().primary();
    let on = net.as_ref().is_ok_and(|n| n.online());
    let _ = state.0.set_enabled(net.is_ok());
    let _ = state.0.set_text(if on {
        "局域网在线 · 下线"
    } else {
        "局域网离线 · 上线"
    });
    if let Some(icon) = app.tray_by_id("studio") {
        let _ = icon.set_tooltip(Some(if on {
            "场记统筹 · 在线"
        } else {
            "场记统筹 · 离线"
        }));
    }
}
pub fn setup(app: &mut tauri::App) -> Result<()> {
    let network = app.state::<App>().primary();
    if let Err(reason) = &network {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_title(&format!(
                "场记统筹 · 局域网初始化失败 (LAN initialization failed) · {reason}"
            ));
        }
    }
    let show = MenuItem::with_id(app, "reveal", "打开场记统筹", true, None::<&str>)?;
    let toggle = MenuItem::with_id(
        app,
        "toggle",
        "局域网离线 · 上线",
        network.is_ok(),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "exit", "退出场记统筹", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &quit])?;
    if let Ok(net) = &network {
        if let Err(e) = net.resume() {
            net.event(format!("上线失败 · {e}"));
        }
    }
    app.manage(Service(toggle));
    if let Ok(net) = &network {
        let app = app.handle().clone();
        let hub = Arc::downgrade(&net.hub);
        thread::Builder::new()
            .name("chat-notices".into())
            .spawn(move || {
                use tauri_plugin_notification::NotificationExt;
                let mut revisions = HashMap::new();
                let mut task_seen = HashMap::new();
                let mut notified = HashMap::new();
                while let Some(hub) = hub.upgrade() {
                    thread::sleep(Duration::from_secs(2));
                    let Some(window) = app.get_webview_window("main") else {
                        break;
                    };
                    let mut total = 0;
                    let mut priority = 0;
                    let mut fresh = false;
                    let studios = hub.snapshot();
                    for net in &studios {
                        net.schedule_alerts();
                    }
                    if studios
                        .iter()
                        .all(|n| revisions.get(&n.key.id) == Some(&n.chat_revision.load(SeqCst)))
                    {
                        continue;
                    }
                    for net in studios {
                        revisions.insert(net.key.id.clone(), net.chat_revision.load(SeqCst));
                        let (count, _) = net.chat_counts();
                        let tasks = net.alert_summary();
                        total += count + tasks["unread"].as_i64().unwrap_or_default();
                        let latest = tasks["latest"].as_i64().unwrap_or_default();
                        let seen = task_seen.entry(net.key.id.clone()).or_insert(0);
                        if latest > *seen {
                            *seen = latest;
                            fresh = true;
                            priority = priority.max(3);
                        }

                        if count == 0 {
                            continue;
                        }
                        let notice = net.chat_notice();
                        let seq = notice["latest"].as_i64().unwrap_or_default();
                        let last = notified.entry(net.key.id.clone()).or_insert(0);
                        if seq > *last {
                            *last = seq;
                            fresh = true;
                            priority =
                                priority.max(notice["priority"].as_i64().unwrap_or_default());
                        }
                    }
                    #[cfg(target_os = "macos")]
                    let _ = window.set_badge_count((total > 0).then_some(total));
                    if !fresh
                        || (window.is_focused().unwrap_or(false)
                            && window.is_visible().unwrap_or(false))
                    {
                        continue;
                    }
                    let title = match priority {
                        3 => "场记统筹 · 任务通知",
                        2 => "有人给你发了钉提醒",
                        1 => "有人在会话中 @ 你",
                        _ => "场记统筹 · 新消息",
                    };
                    let _ = app
                        .notification()
                        .builder()
                        .title(title)
                        .body(format!("你有 {total} 条未读消息，打开场记统筹查看"))
                        .show();
                    if priority > 0 {
                        let _ = window
                            .request_user_attention(Some(tauri::UserAttentionType::Informational));
                    }
                }
            })?;
    }
    super::invite::listen(app.handle());
    TrayIconBuilder::with_id("studio")
        .icon(app.default_window_icon().context("缺少应用图标")?.clone())
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "reveal" => reveal(app),
            "toggle" => {
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(net) = app.state::<App>().primary() {
                        let name = net.config.lock().unwrap().name.clone();
                        if let Err(e) = net.profile(&name, !net.online()) {
                            net.event(format!("切换状态失败 · {e}"));
                            reveal(&app);
                        }
                    }
                    refresh(&app);
                });
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                reveal(tray.app_handle())
            }
        })
        .build(app)?;
    refresh(app.handle());
    Ok(())
}
pub fn close(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window
            .state::<App>()
            .primary()
            .as_ref()
            .is_ok_and(|net| net.online())
        {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}
