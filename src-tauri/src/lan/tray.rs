use super::*;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle,
};

pub struct Service(pub Response<Arc<Lan>>, MenuItem<tauri::Wry>);
pub fn reveal(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
pub fn refresh(app: &AppHandle) {
    let state = app.state::<Service>();
    let on = state.0.as_ref().is_ok_and(|n| n.online());
    let _ = state.1.set_text(if on {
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
pub fn setup(app: &mut tauri::App, home: PathBuf, store: Arc<Mutex<Store>>) -> Result<()> {
    let network = Lan::new(home, store).map_err(msg);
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
        super::invite::listen(app.handle(), net);
        let (name, resume) = {
            let mut cfg = net.config.lock().unwrap();
            let old = cfg.online;
            cfg.online = false;
            (cfg.name.clone(), old)
        };
        if resume {
            if let Err(e) = net.profile(&name, true) {
                net.event(format!("上线失败 · {e}"));
            }
        }
    }
    app.manage(Service(network, toggle));
    TrayIconBuilder::with_id("studio")
        .icon(app.default_window_icon().context("缺少应用图标")?.clone())
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "reveal" => reveal(app),
            "toggle" => {
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(net) = &app.state::<Service>().0 {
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
            .state::<Service>()
            .0
            .as_ref()
            .is_ok_and(|net| net.online())
        {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}
