use crate::service::Service;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

struct Items {
    pause: MenuItem<Wry>,
    engine: MenuItem<Wry>,
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn update(app: &AppHandle, paused: bool, engine_ready: Option<bool>) {
    let Some(items) = app.try_state::<Items>() else {
        return;
    };
    let label = if paused {
        "Resume checking"
    } else {
        "Pause checking"
    };
    let _ = items.pause.set_text(label);
    if let Some(ready) = engine_ready {
        let text = if ready {
            "Grammar engine: ready"
        } else {
            "Grammar engine: not available"
        };
        let _ = items.engine.set_text(text);
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let item = |id, text, enabled| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let open = item("open", "Open WriteAssist", true)?;
    let pause = item("pause", "Pause checking", true)?;
    let settings = item("settings", "Settings", true)?;
    let engine = item("engine", "Grammar engine: checking…", false)?;
    let exit = item("exit", "Exit", true)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &pause, &settings, &separator, &engine, &exit])?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("WriteAssist")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "pause" => {
                let service = app.state::<Service>();
                let paused = !service.paused();
                service.set_paused(paused);
                update(app, paused, None);
                let _ = app.emit("paused-changed", paused);
            }
            "settings" => {
                show(app);
                let _ = app.emit("open-settings", ());
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Items { pause, engine });
    Ok(())
}
