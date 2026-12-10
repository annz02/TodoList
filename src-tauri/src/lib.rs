use std::sync::Arc;
use tauri::{Emitter, Manager};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

mod update;
use update::UpdateState;

mod search;



#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[tauri::command]
fn save_todos(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("todos.json");
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(path, data).map_err(|e| e.to_string())
}

const LEGACY_STICKY_NOTE_COLORS: [&str; 5] = ["green", "pink", "sand", "blue", "amber"];

fn migrate_legacy_sticky_todos(data: &str) -> String {
    let Ok(mut todos) = serde_json::from_str::<serde_json::Value>(data) else {
        return data.to_string();
    };
    let Some(items) = todos.as_array_mut() else {
        return data.to_string();
    };

    let mut changed = false;
    for item in items {
        let Some(object) = item.as_object_mut() else {
            continue;
        };
        let is_legacy_sticky_note = match (
            object.get("color").and_then(serde_json::Value::as_str),
            object.get("category").and_then(serde_json::Value::as_str),
        ) {
            (Some(color), Some(category)) => {
                color == category
                    && LEGACY_STICKY_NOTE_COLORS
                        .iter()
                        .any(|candidate| *candidate == color)
                    && object.contains_key("startTime")
            }
            _ => false,
        };

        if is_legacy_sticky_note {
            object.remove("category");
            changed = true;
        }
    }

    if changed {
        serde_json::to_string(&todos).unwrap_or_else(|_| data.to_string())
    } else {
        data.to_string()
    }
}

#[tauri::command]
fn load_todos(app: tauri::AppHandle) -> Result<String, String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("todos.json");
    let data = std::fs::read_to_string(&path).unwrap_or_else(|_| "[]".to_string());
    let migrated = migrate_legacy_sticky_todos(&data);
    if migrated != data {
        let _ = std::fs::write(&path, &migrated);
    }
    Ok(migrated)
}

/// Read a text file, falling back to `fallback` when it does not exist yet.
/// Extracted so the missing-file behaviour is unit-testable.
fn read_text_or(path: &std::path::Path, fallback: &str) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|_| fallback.to_string())
}

#[tauri::command]
fn save_notes(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("notes.json");
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(path, data).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_notes(app: tauri::AppHandle) -> Result<String, String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("notes.json");
    Ok(read_text_or(&path, "[]"))
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("settings.json");
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(path, data).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<String, String> {
    let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("settings.json");
    std::fs::read_to_string(path).or_else(|_| Ok("{}".to_string()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DockAnchor {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
}

/// Work-area rect (taskbar excluded) of the monitor the sticky window is on,
/// in physical pixels, plus the scale factor needed to convert logical->physical.
#[tauri::command]
fn get_dock_anchor(window: tauri::Window) -> Result<DockAnchor, String> {
    let mon = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "no monitor available".to_string())?;
    let wa = mon.work_area();
    Ok(DockAnchor {
        x: wa.position.x,
        y: wa.position.y,
        width: wa.size.width,
        height: wa.size.height,
        scale_factor: mon.scale_factor(),
    })
}

/// Reposition and resize the window as one physical geometry update so the
/// right edge stays pinned without an intermediate size/position frame.
#[tauri::command]
fn apply_dock_geometry(window: tauri::Window, x: i32, y: i32, width: u32, height: u32) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
        };

        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        unsafe {
            SetWindowPos(
                hwnd,
                None,
                x,
                y,
                width as i32,
                height as i32,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            )
        }
        .map_err(|e| e.to_string())?;

        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        window
            .set_size(tauri::PhysicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// Physical REST pose: a tall, very narrow strip flush to the work-area's right
/// edge (exclusive of the Windows taskbar), vertically centered on it.
fn rest_dock_geometry(anchor: &DockAnchor, rest_w_px: u32) -> (i32, i32, u32, u32) {
    const EDGE_GAP_PX: i32 = 0;
    let right_phys = anchor.x + anchor.width as i32 - EDGE_GAP_PX;
    let x = right_phys - rest_w_px as i32;
    // Centered vertically with a small top/bottom breathing gap.
    let gap = 4_i32;
    let y = anchor.y + gap;
    let h = (anchor.height as i64 - 2 * gap as i64).max(0) as u32;
    (x, y, rest_w_px, h)
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);

    if !visible || minimized {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    } else if focused {
        let _ = window.hide();
    } else {
        let _ = window.set_focus();
    }
}

fn apply_sticky_visibility(app: &tauri::AppHandle, visible: bool) -> Result<bool, String> {
    let window = app
        .get_webview_window("sticky")
        .ok_or_else(|| "sticky window not found".to_string())?;

    if visible {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
    } else {
        window.hide().map_err(|e| e.to_string())?;
        // Keep the hidden webview in its compact pose so every show starts collapsed.
        let _ = app.emit("collapse-sticky-state", ());
    }

    let _ = app.emit("sticky-visibility-changed", visible);
    Ok(visible)
}

#[tauri::command]
fn toggle_sticky_window(app: tauri::AppHandle) -> Result<bool, String> {
    let window = app
        .get_webview_window("sticky")
        .ok_or_else(|| "sticky window not found".to_string())?;
    let next_vis = !window.is_visible().unwrap_or(false);
    apply_sticky_visibility(&app, next_vis)
}

#[tauri::command]
fn set_sticky_visible(app: tauri::AppHandle, visible: bool) -> Result<bool, String> {
    apply_sticky_visibility(&app, visible)
}

#[tauri::command]
fn get_sticky_visible(app: tauri::AppHandle) -> Result<bool, String> {
    if let Some(w) = app.get_webview_window("sticky") {
        Ok(w.is_visible().unwrap_or(false))
    } else {
        Ok(false)
    }
}


#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GitCommitResult {
    author_filtered: bool,
    commits: String,
}

#[tauri::command]
fn get_git_commits(repo_path: String, date_str: String) -> Result<GitCommitResult, String> {
    let trimmed_path = repo_path.trim();
    if trimmed_path.is_empty() {
        return Ok(GitCommitResult { author_filtered: true, commits: String::new() });
    }

    let path = std::path::Path::new(trimmed_path);
    if !path.exists() || !path.is_dir() {
        return Err(format!("Git 路径不存在或不是有效的目录: {}", trimmed_path));
    }

    // 1. 自动获取当前用户在该仓库/全局 Git 配置中的 user.email 或 user.name
    let author_email_output = std::process::Command::new("git")
        .current_dir(path)
        .args(&["config", "user.email"])
        .output();

    let author_name_output = std::process::Command::new("git")
        .current_dir(path)
        .args(&["config", "user.name"])
        .output();

    let mut author_arg: Option<String> = None;

    if let Ok(out) = author_email_output {
        if out.status.success() {
            let email = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !email.is_empty() {
                author_arg = Some(email);
            }
        }
    }

    if author_arg.is_none() {
        if let Ok(out) = author_name_output {
            if out.status.success() {
                let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !name.is_empty() {
                    author_arg = Some(name);
                }
            }
        }
    }

    let since = format!("{} 00:00:00", date_str);
    let until = format!("{} 23:59:59", date_str);

    // 1. 尝试带 author 过滤获取 git log
    if let Some(author) = &author_arg {
        let output = std::process::Command::new("git")
            .current_dir(path)
            .args(&[
                "log",
                &format!("--since={}", since),
                &format!("--until={}", until),
                &format!("--author={}", author),
                "--pretty=format:- %s (%h)",
                "--no-merges",
            ])
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let commits = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !commits.is_empty() {
                    return Ok(GitCommitResult { author_filtered: true, commits });
                }
            }
        }
    }

    // 2. 回退机制：若 author 过滤无匹配（或未设 author），不带 --author 检索当天所有提交
    let output = std::process::Command::new("git")
        .current_dir(path)
        .args(&[
            "log",
            &format!("--since={}", since),
            &format!("--until={}", until),
            "--pretty=format:- %s (%h)",
            "--no-merges",
        ])
        .output()
        .map_err(|e| format!("无法执行 git 命令: {}", e))?;

    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Git 命令未成功执行: {}", err_msg.trim()));
    }

    let commits = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok(GitCommitResult { author_filtered: false, commits })
}

#[tauri::command]
fn select_folder() -> Option<String> {
    let folder = rfd::FileDialog::new().pick_folder();
    folder.map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    // Only allow http/https links. This keeps the raw URL out of shell context
    // (cmd /c start, xdg-open, open) and prevents opening local files/危 schemes.
    let lower = url.trim().to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("仅允许打开 http/https 链接".into());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/c", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
fn open_path_in_explorer(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".into());
    }
    let p = std::path::Path::new(trimmed);
    if !p.exists() {
        return Err(format!("路径不存在: {}", trimmed));
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .creation_flags(CREATE_NO_WINDOW)
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
fn open_path_in_editor(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".into());
    }
    let p = std::path::Path::new(trimmed);
    if !p.exists() {
        return Err(format!("路径不存在: {}", trimmed));
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/c", "code", trimmed])
            .spawn()
            .map_err(|e| format!("无法启动 VS Code，请确认已安装并加入 PATH: {}", e))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("code")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法启动 VS Code: {}", e))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("code")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法启动 VS Code: {}", e))?;
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(target_os = "windows")]
  {
    std::env::set_var(
      "WEBVIEW2_ADDITIONAL_BROWSER_ARGS",
      "--disable-gpu-shader-disk-cache --disable-component-update --enable-features=MemorySaverMode --num-raster-threads=1",
    );
  }

  tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      show_main_window(app);
    }))
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .on_window_event(|window, event| {
      if window.label() == "main" {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
          api.prevent_close();
          let _ = window.hide();
        }
      }
    })
    .invoke_handler(tauri::generate_handler![
        save_todos, load_todos, save_notes, load_notes, save_settings, load_settings,
        get_dock_anchor, apply_dock_geometry,
        toggle_sticky_window, set_sticky_visible, get_sticky_visible,
        get_git_commits, select_folder, open_url,
        open_path_in_explorer, open_path_in_editor,
        search::web_search,
        search::fetch_webpage,
        search::ai_chat_proxy,
        update::get_update_state,
        update::check_for_updates,
        update::install_update,
        update::set_update_debug_state
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      let update_state = Arc::new(UpdateState::new(
        app.package_info().version.to_string(),
      ));
      app.manage(update_state.clone());
      update::spawn_startup_check(app.handle().clone(), update_state);

      // Desktop sticky-note window showing free-form notes, docked to the right edge
      // of the work area. Created eager, then snapped to the REST pose immediately
      // so it never flashes at the origin. Its frontend (StickyNote.vue) re-derives
      // the same pose on mount and animates rest→fan→open via apply_dock_geometry.
      const REST_W_PX: u32 = 8;
      let sticky = tauri::WebviewWindowBuilder::new(
        app,
        "sticky",
        tauri::WebviewUrl::App("sticky.html".into()),
      )
      .title("桌面便笺")
      .inner_size(8.0, 600.0)
      .resizable(false)
      .decorations(false)
      .always_on_top(true)
      .transparent(true)
      .shadow(false)
      .skip_taskbar(true)
      .focused(false)
      .build()?;

      if let Some(anchor) = sticky.current_monitor().ok().flatten() {
        let wa = anchor.work_area();
        let dock = DockAnchor {
          x: wa.position.x,
          y: wa.position.y,
          width: wa.size.width,
          height: wa.size.height,
          scale_factor: anchor.scale_factor(),
        };
        let (x, y, w, h) = rest_dock_geometry(&dock, REST_W_PX);
        let _ = sticky.set_position(tauri::PhysicalPosition::new(x, y));
        let _ = sticky.set_size(tauri::PhysicalSize::new(w, h));
      }

      // System tray: left click controls the main app; the note dock remains
      // available from the context menu.
      let menu = Menu::with_items(
        app,
        &[
          &MenuItem::with_id(app, "show-main", "显示主界面", true, None::<&str>)?,
          &MenuItem::with_id(app, "toggle", "显示 / 隐藏便笺", true, None::<&str>)?,
          &PredefinedMenuItem::separator(app)?,
          &MenuItem::with_id(app, "quit", "退出 Todolist", true, None::<&str>)?,
        ],
      )?;
      let tray_icon = app
        .default_window_icon()
        .cloned()
        .expect("bundle icon should be set for the tray");
      let _tray = TrayIconBuilder::with_id("sticky-tray")
        .icon(tray_icon)
        .tooltip("Todolist")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
          "show-main" => show_main_window(app),
          "toggle" => {
            if let Some(w) = app.get_webview_window("sticky") {
              let next_vis = !w.is_visible().unwrap_or(false);
              let _ = apply_sticky_visibility(app, next_vis);
            }
          }
          "quit" => app.exit(0),
          _ => {}
        })
        .on_tray_icon_event(|tray, event| {
          if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
          } = event
          {
            toggle_main_window(tray.app_handle());
          }
        })
        .build(app)?;

      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::migrate_legacy_sticky_todos;
    use serde_json::json;

    #[test]
    fn migrates_legacy_sticky_note_category_once() {
        let data = json!([{
            "id": "1",
            "title": "手持式开发",
            "color": "green",
            "category": "green",
            "startTime": "2026-12-01T02:55:34.040Z",
            "completed": false,
            "timeText": "10:55"
        }])
        .to_string();

        let migrated = migrate_legacy_sticky_todos(&data);
        let todos: serde_json::Value = serde_json::from_str(&migrated).unwrap();
        assert!(todos[0].get("category").is_none());
        assert_eq!(todos[0]["color"], "green");
        assert_eq!(todos[0]["startTime"], "2026-12-01T02:55:34.040Z");
        assert_eq!(migrate_legacy_sticky_todos(&migrated), migrated);
    }

    #[test]
    fn preserves_explicit_categories() {
        let data = json!([
            {
                "id": "1",
                "title": "普通任务",
                "color": "green",
                "category": "工作",
                "startTime": "2026-12-01T10:00"
            },
            {
                "id": "2",
                "title": "其他颜色任务",
                "color": "red",
                "category": "red",
                "startTime": "2026-12-01T11:00"
            }
        ])
        .to_string();

        assert_eq!(migrate_legacy_sticky_todos(&data), data);
    }
}

#[cfg(test)]
mod note_storage_tests {
    use super::read_text_or;

    #[test]
    fn notes_file_missing_returns_empty_array() {
        let path = std::env::temp_dir().join("todolist-missing-notes-test.json");
        let _ = std::fs::remove_file(&path);
        assert_eq!(read_text_or(&path, "[]"), "[]");
    }

    #[test]
    fn notes_file_roundtrip_preserves_unicode_and_newlines() {
        let path = std::env::temp_dir().join("todolist-notes-roundtrip-test.json");
        let payload = "[{\"id\":\"1\",\"title\":\"会议记录\",\"content\":\"第一行\\n第二行\"}]";
        std::fs::write(&path, payload).unwrap();
        let loaded = read_text_or(&path, "[]");
        let _ = std::fs::remove_file(&path);
        assert_eq!(loaded, payload);
    }
}
