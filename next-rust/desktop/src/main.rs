#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod packaged_core;
use tauri::Manager;

fn show_startup_alert(message: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv\ndisplay alert \"1Paper\" message (item 1 of argv) as critical\nend run",
                message,
            ])
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:ONEPAPER_ERR, '1Paper', 'OK', 'Error') | Out-Null",
            ])
            .env("ONEPAPER_ERR", message)
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    eprintln!("1Paper startup error: {message}");
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let resource_dir = app.path().resource_dir().ok();
            let app_data_dir = app.path().app_data_dir().ok();
            let download_dir = app.path().download_dir().ok().map(|d| d.join("1Paper"));
            let url = match packaged_core::PackagedCore::start(
                resource_dir,
                app_data_dir,
                download_dir,
            ) {
                Ok(core) => {
                    let url = core.1.clone();
                    app.manage(core);
                    url
                }
                Err(error) => {
                    show_startup_alert(&error.to_string());
                    return Err(error);
                }
            };
            let origin = url.origin();
            let builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(url),
            )
            .title("1Paper")
            .inner_size(1240.0, 860.0)
            .min_inner_size(800.0, 600.0)
            .on_navigation(move |target| target.origin() == origin);
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
            builder.build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(core) = window.app_handle().try_state::<packaged_core::PackagedCore>() {
                    core.stop();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("1Paper 桌面窗口启动失败；请使用 scripts/desktop-local.sh 启动完整服务")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                if let Some(core) = app.try_state::<packaged_core::PackagedCore>() {
                    core.stop();
                }
            }
        });
}
