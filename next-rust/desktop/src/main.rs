#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod packaged_core;
use tauri::Manager;
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            match packaged_core::PackagedCore::start() {
                Ok(core) => { app.manage(core); }
                Err(error) => {
                    let _ = std::process::Command::new("/usr/bin/osascript")
                        .args(["-e", "on run argv\ndisplay alert \"1Paper Preview\" message (item 1 of argv) as critical\nend run", &error.to_string()]).status();
                    return Err(error);
                }
            }
            let url = url::Url::parse("http://127.0.0.1:47831/")?;
            let origin = url.origin();
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("1Paper")
                .inner_size(1240.0, 860.0)
                .min_inner_size(800.0, 600.0)
                .on_navigation(move |target| target.origin() == origin)
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(core) = window.app_handle().try_state::<packaged_core::PackagedCore>() { core.stop(); }
            }
        })
        .build(tauri::generate_context!())
        .expect("1Paper 桌面窗口启动失败；请使用 scripts/desktop-local.sh 启动完整服务")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                if let Some(core) = app.try_state::<packaged_core::PackagedCore>() { core.stop(); }
            }
        });
}
