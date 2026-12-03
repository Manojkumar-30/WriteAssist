mod bridge;
mod commands;
mod service;
mod tray;

use service::Service;
use std::path::PathBuf;
use tauri::{Manager, RunEvent, WindowEvent};
use wa_bridge::session::{Session, data_directory_override};
use wa_storage::Store;

/// Passed when something other than the user starts the app: no window is shown.
const BACKGROUND: &str = "--background";

struct DataDirectory(PathBuf);

pub fn run() {
    let mut builder = tauri::Builder::default();
    // Isolated test instances must not hand over to the user's running app.
    if data_directory_override().is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == BACKGROUND) {
                tray::show(app)
            }
        }));
    }
    let app = builder
        .setup(|app| {
            let directory = match data_directory_override() {
                Some(directory) => directory,
                None => app.path().app_data_dir()?,
            };
            std::fs::create_dir_all(&directory)?;
            let store = Store::open(&directory.join("writeassist.db"))?;
            let has_runtime = !store.settings()?.language_tool_dir.trim().is_empty();
            let service = Service::new(store, &directory).map_err(|e| e.message)?;
            app.manage(service);
            tray::create(app.handle())?;
            bridge::start(app.handle().clone(), directory.clone());
            app.manage(DataDirectory(directory));
            if !std::env::args().any(|a| a == BACKGROUND) {
                tray::show(app.handle());
            }
            if has_runtime {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    // Failure is visible on the Overview and Help pages.
                    let _ = handle.state::<Service>().start_runtime().await;
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::analyse,
            commands::status,
            commands::get_settings,
            commands::save_settings,
            commands::set_paused,
            commands::start_runtime,
            commands::stop_runtime,
            commands::dictionary_list,
            commands::dictionary_add,
            commands::dictionary_remove,
            commands::ignored_list,
            commands::ignored_add,
            commands::ignored_remove,
            commands::policy,
            commands::block_add,
            commands::block_remove,
            commands::counters,
            commands::record,
        ])
        .build(tauri::generate_context!())
        .expect("WriteAssist could not start");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(directory) = handle.try_state::<DataDirectory>() {
                Session::remove(&directory.0);
            }
            tauri::async_runtime::block_on(handle.state::<Service>().stop_runtime());
        }
    });
}
