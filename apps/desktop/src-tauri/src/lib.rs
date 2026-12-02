mod commands;
mod service;
mod tray;

use service::Service;
use tauri::{Manager, RunEvent, WindowEvent};
use wa_storage::Store;

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::show(app)
        }))
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let store = Store::open(&directory.join("writeassist.db"))?;
            let has_runtime = !store.settings()?.language_tool_dir.trim().is_empty();
            let service = Service::new(store, &directory).map_err(|e| e.message)?;
            app.manage(service);
            tray::create(app.handle())?;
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
            tauri::async_runtime::block_on(handle.state::<Service>().stop_runtime());
        }
    });
}
