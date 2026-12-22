#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::DialogExt;

type Res<T> = Result<T, String>;
fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn folder(app: &AppHandle) -> Res<PathBuf> {
    let dir = app.path().app_data_dir().map_err(text)?.join("sheets");
    fs::create_dir_all(&dir).map_err(text)?;
    Ok(dir)
}

/// Ids are UUIDs made by the app. Anything else could name a file outside the folder.
fn file(app: &AppHandle, id: &str) -> Res<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("bad sheet id".into());
    }
    Ok(folder(app)?.join(format!("{id}.json")))
}

/// Writes beside the target and renames, so a crash never leaves half a sheet.
fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(tmp, path)
}

#[tauri::command]
fn load_sheets(app: AppHandle) -> Res<Vec<String>> {
    let mut out = vec![];
    for entry in fs::read_dir(folder(&app)?).map_err(text)?.flatten() {
        if entry.path().extension().is_some_and(|e| e == "json") {
            out.push(fs::read_to_string(entry.path()).map_err(text)?);
        }
    }
    Ok(out)
}

#[tauri::command]
fn save_sheet(app: AppHandle, id: String, json: String) -> Res<()> {
    write_whole(&file(&app, &id)?, json.as_bytes()).map_err(text)
}

#[tauri::command]
fn remove_sheet(app: AppHandle, id: String) -> Res<()> {
    match fs::remove_file(file(&app, &id)?) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(text(e)),
        _ => Ok(()),
    }
}

#[tauri::command]
async fn export_file(app: AppHandle, name: String, bytes: Vec<u8>) -> Res<()> {
    let ext = name.rsplit('.').next().unwrap_or("csv").to_string();
    let label = if ext == "xlsx" { "Excel" } else { "CSV" };
    let Some(path) = app.dialog().file().set_file_name(&name).add_filter(label, &[&ext]).blocking_save_file() else {
        return Ok(());
    };
    fs::write(path.into_path().map_err(text)?, bytes).map_err(text)
}

#[tauri::command]
fn open_link(url: String) -> Res<()> {
    if !["http://", "https://", "mailto:"].iter().any(|p| url.to_lowercase().starts_with(p)) {
        return Err("not a web link".into());
    }
    Command::new("/usr/bin/open").arg(url).spawn().map(|_| ()).map_err(text)
}

/// The system region, such as en_BR. The web view only reports the language.
#[tauri::command]
fn region() -> Res<String> {
    let out = Command::new("/usr/bin/defaults").args(["read", "-g", "AppleLocale"]).output().map_err(text)?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![load_sheets, save_sheet, remove_sheet, export_file, open_link, region])
        .on_window_event(|window, event| {
            // As in Notes, closing the window keeps the app running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("the app could not start")
        .run(|app, event| {
            if let RunEvent::Reopen { .. } = event {
                show(app);
            }
        });
}
