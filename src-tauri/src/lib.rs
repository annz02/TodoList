use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

mod update;
use update::UpdateState;

mod search;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static STORAGE_LOCK: Mutex<()> = Mutex::new(());
static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn acquire_storage_lock() -> std::sync::MutexGuard<'static, ()> {
    STORAGE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Atomically write `data` to `path` by writing to a sibling temporary file,
/// flushing to disk, and renaming into place.
fn atomic_write(path: &Path, data: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析目标文件父目录".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {}", e))?;

    let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let tmp_path = parent.join(format!("{}.tmp.{}.{}", file_name, std::process::id(), seq));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp_path)?;
        file.write_all(data.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败: {}", e));
    }

    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("原子替换文件失败: {}", e));
    }

    Ok(())
}

/// Load a JSON file safely:
/// - `NotFound` returns `default_json`
/// - Corrupt JSON is backed up to `<file>.corrupt.<ts>.bak` and returns `Err` so callers never silently overwrite user data
/// - Other IO errors return `Err`
fn load_json_file(path: &Path, default_json: &str) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(content) => {
            if serde_json::from_str::<serde_json::Value>(&content).is_ok() {
                Ok(content)
            } else {
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                let file_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("data.json");
                let backup_path = path.with_file_name(format!("{}.corrupt.{}.bak", file_name, ts));
                let _ = std::fs::copy(path, &backup_path);
                Err(format!(
                    "数据文件 {} 格式损坏，已自动备份至 {}",
                    file_name,
                    backup_path.display()
                ))
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(default_json.to_string()),
        Err(e) => Err(format!("读取数据文件失败: {}", e)),
    }
}

fn save_json_file(path: &Path, data: &str) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(data)
        .map_err(|e| format!("拒绝写入非法 JSON 数据: {}", e))?;
    atomic_write(path, data)
}

fn data_file_path(app: &tauri::AppHandle, filename: &str) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join(filename))
}

async fn run_storage_task<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = acquire_storage_lock();
        f()
    })
    .await
    .map_err(|e| format!("后台存储任务执行失败: {}", e))?
}

#[tauri::command]
async fn save_todos(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = data_file_path(&app, "todos.json")?;
    run_storage_task(move || save_json_file(&path, &data)).await
}

/// Atomically append a single Todo JSON object to todos.json under the storage lock.
/// Prevents lost-update races when the sticky window converts a note into a todo.
#[tauri::command]
async fn append_todo(app: tauri::AppHandle, todo_json: String) -> Result<(), String> {
    let path = data_file_path(&app, "todos.json")?;
    run_storage_task(move || {
        let new_todo: serde_json::Value = serde_json::from_str(&todo_json)
            .map_err(|e| format!("待办 JSON 格式无效: {}", e))?;
        let raw = load_json_file(&path, "[]")?;
        let mut todos: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| format!("解析已有待办列表失败: {}", e))?;
        let arr = todos
            .as_array_mut()
            .ok_or_else(|| "todos.json 根节点不是数组".to_string())?;
        arr.push(new_todo);
        let serialized = serde_json::to_string(&todos).map_err(|e| e.to_string())?;
        atomic_write(&path, &serialized)
    })
    .await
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
async fn load_todos(app: tauri::AppHandle) -> Result<String, String> {
    let path = data_file_path(&app, "todos.json")?;
    run_storage_task(move || {
        let data = load_json_file(&path, "[]")?;
        let migrated = migrate_legacy_sticky_todos(&data);
        if migrated != data {
            let _ = atomic_write(&path, &migrated);
        }
        Ok(migrated)
    })
    .await
}

#[tauri::command]
async fn save_notes(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = data_file_path(&app, "notes.json")?;
    run_storage_task(move || save_json_file(&path, &data)).await
}

#[tauri::command]
async fn load_notes(app: tauri::AppHandle) -> Result<String, String> {
    let path = data_file_path(&app, "notes.json")?;
    run_storage_task(move || load_json_file(&path, "[]")).await
}

#[tauri::command]
async fn save_settings(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = data_file_path(&app, "settings.json")?;
    run_storage_task(move || {
        // Merge into existing settings object so independent callers (theme vs update toggle)
        // do not clobber each other's keys.
        let incoming: serde_json::Value = serde_json::from_str(&data)
            .map_err(|e| format!("设置 JSON 格式无效: {}", e))?;
        let mut base = match load_json_file(&path, "{}") {
            Ok(raw) => serde_json::from_str::<serde_json::Value>(&raw)
                .unwrap_or_else(|_| serde_json::json!({})),
            Err(_) => serde_json::json!({}),
        };
        if let (Some(base_obj), Some(inc_obj)) = (base.as_object_mut(), incoming.as_object()) {
            for (k, v) in inc_obj {
                base_obj.insert(k.clone(), v.clone());
            }
            let merged = serde_json::to_string(&base).map_err(|e| e.to_string())?;
            atomic_write(&path, &merged)
        } else {
            save_json_file(&path, &data)
        }
    })
    .await
}

#[tauri::command]
async fn load_settings(app: tauri::AppHandle) -> Result<String, String> {
    let path = data_file_path(&app, "settings.json")?;
    run_storage_task(move || load_json_file(&path, "{}")).await
}

#[tauri::command]
async fn save_ai_config(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = data_file_path(&app, "ai_config.json")?;
    run_storage_task(move || save_json_file(&path, &data)).await
}

#[tauri::command]
async fn load_ai_config(app: tauri::AppHandle) -> Result<String, String> {
    let path = data_file_path(&app, "ai_config.json")?;
    run_storage_task(move || load_json_file(&path, "{}")).await
}

#[tauri::command]
async fn save_conversations(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = data_file_path(&app, "conversations.json")?;
    run_storage_task(move || save_json_file(&path, &data)).await
}

#[tauri::command]
async fn load_conversations(app: tauri::AppHandle) -> Result<String, String> {
    let path = data_file_path(&app, "conversations.json")?;
    run_storage_task(move || load_json_file(&path, "{}")).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportBackupSummary {
    todos_count: usize,
    notes_count: usize,
}

/// Package todos, notes, and UI settings into a portable backup JSON payload.
/// Deliberately excludes `ai_config.json` so plaintext API keys are never leaked.
fn build_backup_payload(
    todos_raw: &str,
    notes_raw: &str,
    settings_raw: &str,
) -> Result<String, String> {
    let todos: serde_json::Value =
        serde_json::from_str(todos_raw).map_err(|e| format!("解析待办数据失败: {}", e))?;
    let notes: serde_json::Value =
        serde_json::from_str(notes_raw).map_err(|e| format!("解析便笺数据失败: {}", e))?;
    let settings: serde_json::Value =
        serde_json::from_str(settings_raw).map_err(|e| format!("解析设置数据失败: {}", e))?;

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let bundle = serde_json::json!({
        "format": "todolist-backup",
        "version": 1,
        "exportedAtEpoch": ts,
        "todos": todos,
        "notes": notes,
        "settings": settings,
    });
    serde_json::to_string_pretty(&bundle).map_err(|e| format!("序列化备份文件失败: {}", e))
}

fn parse_backup_payload(raw: &str) -> Result<(String, String, Option<String>, usize, usize), String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("备份文件不是有效的 JSON: {}", e))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "备份文件根节点必须是 JSON 对象".to_string())?;

    let todos_val = obj
        .get("todos")
        .ok_or_else(|| "备份文件缺少 todos 字段".to_string())?;
    let todos_arr = todos_val
        .as_array()
        .ok_or_else(|| "备份文件中的 todos 必须是数组".to_string())?;

    let notes_val = obj
        .get("notes")
        .ok_or_else(|| "备份文件缺少 notes 字段".to_string())?;
    let notes_arr = notes_val
        .as_array()
        .ok_or_else(|| "备份文件中的 notes 必须是数组".to_string())?;

    let settings_str = match obj.get("settings") {
        Some(s) if s.is_object() => Some(serde_json::to_string(s).map_err(|e| e.to_string())?),
        Some(_) => return Err("备份文件中的 settings 必须是对象".to_string()),
        None => None,
    };

    let todos_str = serde_json::to_string(todos_val).map_err(|e| e.to_string())?;
    let notes_str = serde_json::to_string(notes_val).map_err(|e| e.to_string())?;
    Ok((
        todos_str,
        notes_str,
        settings_str,
        todos_arr.len(),
        notes_arr.len(),
    ))
}

#[tauri::command]
async fn export_backup(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let payload = run_storage_task(move || {
        let todos = load_json_file(&dir.join("todos.json"), "[]")?;
        let notes = load_json_file(&dir.join("notes.json"), "[]")?;
        let settings = load_json_file(&dir.join("settings.json"), "{}")?;
        build_backup_payload(&todos, &notes, &settings)
    })
    .await?;

    let target = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("Todolist 备份文件 (JSON)", &["json"])
            .set_file_name("todolist-backup.json")
            .save_file()
    })
    .await
    .map_err(|e| format!("打开保存对话框失败: {}", e))?;

    let Some(dest_path) = target else {
        return Ok(None);
    };

    let dest_display = dest_path.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || atomic_write(&dest_path, &payload))
        .await
        .map_err(|e| format!("写入备份文件失败: {}", e))??;

    Ok(Some(dest_display))
}

#[tauri::command]
async fn import_backup(app: tauri::AppHandle) -> Result<Option<ImportBackupSummary>, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("Todolist 备份文件 (JSON)", &["json"])
            .pick_file()
    })
    .await
    .map_err(|e| format!("打开文件对话框失败: {}", e))?;

    let Some(src_path) = picked else {
        return Ok(None);
    };

    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let summary = run_storage_task(move || {
        let raw = std::fs::read_to_string(&src_path)
            .map_err(|e| format!("读取备份文件失败: {}", e))?;
        let (todos_str, notes_str, settings_opt, todos_count, notes_count) =
            parse_backup_payload(&raw)?;

        // Snapshot current local files before overwriting so recovery is always possible
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        for name in ["todos.json", "notes.json", "settings.json"] {
            let cur = dir.join(name);
            if cur.exists() {
                let bak = dir.join(format!("{}.pre-import.{}.bak", name, ts));
                let _ = std::fs::copy(&cur, &bak);
            }
        }

        atomic_write(&dir.join("todos.json"), &todos_str)?;
        atomic_write(&dir.join("notes.json"), &notes_str)?;
        if let Some(settings_str) = settings_opt {
            atomic_write(&dir.join("settings.json"), &settings_str)?;
        }

        Ok(ImportBackupSummary {
            todos_count,
            notes_count,
        })
    })
    .await?;

    // Notify both main and sticky windows to reload restored data
    let _ = app.emit("todos-changed", serde_json::json!({ "source": "backup" }));
    let _ = app.emit("notes-changed", serde_json::json!({ "source": "backup" }));
    Ok(Some(summary))
}

#[tauri::command]
fn open_data_dir(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .creation_flags(CREATE_NO_WINDOW)
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("无法打开数据目录: {}", e))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("无法打开数据目录: {}", e))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("无法打开数据目录: {}", e))?;
        Ok(())
    }
}

fn should_auto_check_update(app: &tauri::AppHandle) -> bool {
    let _guard = acquire_storage_lock();
    let Ok(path) = data_file_path(app, "settings.json") else {
        return true;
    };
    let Ok(raw) = load_json_file(&path, "{}") else {
        return true;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return true;
    };
    val.get("autoCheckUpdate")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true)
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

#[tauri::command]
fn update_tray_tooltip(app: tauri::AppHandle, tooltip: String) -> Result<(), String> {
    let sanitized: String = tooltip
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let text = if sanitized.trim().is_empty() {
        "Todolist".to_string()
    } else {
        sanitized.trim().to_string()
    };
    if let Some(tray) = app.tray_by_id("sticky-tray") {
        tray.set_tooltip(Some(text)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GitCommitResult {
    author_filtered: bool,
    commits: String,
}

fn is_valid_yyyy_mm_dd(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let Ok(year) = s[0..4].parse::<u32>() else {
        return false;
    };
    let Ok(month) = s[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = s[8..10].parse::<u32>() else {
        return false;
    };
    (1970..=2100).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day)
}

fn resolve_git_date_bounds(
    date_str: Option<&str>,
    start_date: Option<&str>,
    end_date: Option<&str>,
) -> Result<(String, String, bool), String> {
    let s_opt = start_date.map(str::trim).filter(|s| !s.is_empty());
    let e_opt = end_date.map(str::trim).filter(|s| !s.is_empty());
    let d_opt = date_str.map(str::trim).filter(|s| !s.is_empty());

    let (start, end) = match (s_opt, e_opt, d_opt) {
        (Some(s), Some(e), _) => (s.to_string(), e.to_string()),
        (Some(s), None, _) => (s.to_string(), s.to_string()),
        (None, Some(e), _) => (e.to_string(), e.to_string()),
        (None, None, Some(d)) => (d.to_string(), d.to_string()),
        (None, None, None) => return Err("缺少查询日期参数（需提供 dateStr 或 startDate/endDate）".into()),
    };

    if !is_valid_yyyy_mm_dd(&start) {
        return Err(format!("开始日期格式无效（应为 YYYY-MM-DD）: {}", start));
    }
    if !is_valid_yyyy_mm_dd(&end) {
        return Err(format!("结束日期格式无效（应为 YYYY-MM-DD）: {}", end));
    }
    if start > end {
        return Err(format!("开始日期 ({}) 不能晚于结束日期 ({})", start, end));
    }

    let is_range = start != end;
    Ok((start, end, is_range))
}

fn new_git_command(cwd: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(cwd);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[tauri::command]
async fn get_git_commits(
    repo_path: String,
    date_str: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
) -> Result<GitCommitResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed_path = repo_path.trim();
        if trimmed_path.is_empty() {
            return Ok(GitCommitResult {
                author_filtered: true,
                commits: String::new(),
            });
        }

        let (start, end, is_range) = resolve_git_date_bounds(
            date_str.as_deref(),
            start_date.as_deref(),
            end_date.as_deref(),
        )?;

        let path = Path::new(trimmed_path);
        if !path.exists() || !path.is_dir() {
            return Err(format!("Git 路径不存在或不是有效的目录: {}", trimmed_path));
        }

        // 1. 自动获取当前用户在该仓库/全局 Git 配置中的 user.email 或 user.name
        let author_email_output = new_git_command(path)
            .args(["config", "user.email"])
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
            let author_name_output = new_git_command(path)
                .args(["config", "user.name"])
                .output();
            if let Ok(out) = author_name_output {
                if out.status.success() {
                    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !name.is_empty() {
                        author_arg = Some(name);
                    }
                }
            }
        }

        let since = format!("{} 00:00:00", start);
        let until = format!("{} 23:59:59", end);
        let pretty = if is_range {
            "--pretty=format:- [%ad] %s (%h)"
        } else {
            "--pretty=format:- %s (%h)"
        };

        // 2. 尝试带 author 过滤获取 git log
        if let Some(author) = &author_arg {
            let mut args = vec![
                "log".to_string(),
                format!("--since={}", since),
                format!("--until={}", until),
                format!("--author={}", author),
                pretty.to_string(),
                "--no-merges".to_string(),
            ];
            if is_range {
                args.push("--date=short".to_string());
            }

            let output = new_git_command(path).args(&args).output();
            if let Ok(out) = output {
                if out.status.success() {
                    let commits = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !commits.is_empty() {
                        return Ok(GitCommitResult {
                            author_filtered: true,
                            commits,
                        });
                    }
                }
            }
        }

        // 3. 回退机制：若 author 过滤无匹配（或未设 author），不带 --author 检索该时段所有提交
        let mut fallback_args = vec![
            "log".to_string(),
            format!("--since={}", since),
            format!("--until={}", until),
            pretty.to_string(),
            "--no-merges".to_string(),
        ];
        if is_range {
            fallback_args.push("--date=short".to_string());
        }

        let output = new_git_command(path)
            .args(&fallback_args)
            .output()
            .map_err(|e| format!("无法执行 git 命令: {}", e))?;

        if !output.status.success() {
            let err_msg = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Git 命令未成功执行: {}", err_msg.trim()));
        }

        let commits = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(GitCommitResult {
            author_filtered: false,
            commits,
        })
    })
    .await
    .map_err(|e| format!("后台任务执行失败: {}", e))?
}

#[tauri::command]
async fn select_folder() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let folder = rfd::FileDialog::new().pick_folder();
        folder.map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

/// Strictly validate and canonicalize an http/https URL before handing it to the OS.
fn validate_external_http_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("链接包含非法控制字符或为空".into());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("链接格式无效: {}", e))?;
    if !(parsed.scheme() == "http" || parsed.scheme() == "https") {
        return Err("仅允许打开 http/https 链接".into());
    }
    if parsed.host_str().is_none() {
        return Err("链接缺少有效主机名".into());
    }
    Ok(parsed.to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let safe_url = validate_external_http_url(&url)?;

    #[cfg(target_os = "windows")]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = "open\0".encode_utf16().collect();
        let target: Vec<u16> = safe_url.encode_utf16().chain(std::iter::once(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op.as_ptr()),
                PCWSTR(target.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            return Err(format!("无法调用系统浏览器打开链接 (code {})", res.0 as isize));
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn find_vscode_executable() -> Option<PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let exe = dir.join("Code.exe");
            if exe.is_file() {
                return Some(exe);
            }
            let cmd = dir.join("code.cmd");
            if cmd.is_file() {
                if let Some(parent) = dir.parent() {
                    let sibling_exe = parent.join("Code.exe");
                    if sibling_exe.is_file() {
                        return Some(sibling_exe);
                    }
                }
            }
        }
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let user_exe = PathBuf::from(local_app_data)
            .join("Programs")
            .join("Microsoft VS Code")
            .join("Code.exe");
        if user_exe.is_file() {
            return Some(user_exe);
        }
    }
    if let Ok(program_files) = std::env::var("ProgramFiles") {
        let sys_exe = PathBuf::from(program_files)
            .join("Microsoft VS Code")
            .join("Code.exe");
        if sys_exe.is_file() {
            return Some(sys_exe);
        }
    }
    None
}

#[tauri::command]
fn open_path_in_editor(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("路径不能为空或包含非法字符".into());
    }
    let p = Path::new(trimmed);
    if !p.exists() {
        return Err(format!("路径不存在: {}", trimmed));
    }
    let canonical = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    #[cfg(target_os = "windows")]
    let target_str = {
        let s = canonical.to_string_lossy().to_string();
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    };
    #[cfg(not(target_os = "windows"))]
    let target_str = canonical.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        if let Some(vscode_exe) = find_vscode_executable() {
            std::process::Command::new(vscode_exe)
                .creation_flags(CREATE_NO_WINDOW)
                .arg(&target_str)
                .spawn()
                .map_err(|e| format!("无法启动 VS Code: {}", e))?;
            return Ok(());
        }
        Err("未找到 VS Code（Code.exe），请确认已安装 VS Code".into())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("code")
            .arg(&target_str)
            .spawn()
            .map_err(|e| format!("无法启动 VS Code: {}", e))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("code")
            .arg(&target_str)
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
            save_todos,
            append_todo,
            load_todos,
            save_notes,
            load_notes,
            save_settings,
            load_settings,
            save_ai_config,
            load_ai_config,
            save_conversations,
            load_conversations,
            export_backup,
            import_backup,
            open_data_dir,
            get_dock_anchor,
            apply_dock_geometry,
            set_sticky_visible,
            get_sticky_visible,
            update_tray_tooltip,
            get_git_commits,
            select_folder,
            open_url,
            open_path_in_editor,
            search::web_search,
            search::fetch_webpage,
            search::ai_chat_proxy,
            update::get_update_state,
            update::check_for_updates,
            update::install_update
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
            if should_auto_check_update(app.handle()) {
                update::spawn_startup_check(app.handle().clone(), update_state);
            }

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
    use super::{
        atomic_write, build_backup_payload, is_valid_yyyy_mm_dd, load_json_file,
        migrate_legacy_sticky_todos, parse_backup_payload, resolve_git_date_bounds,
        validate_external_http_url,
    };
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

    #[test]
    fn validates_external_http_urls() {
        assert!(validate_external_http_url("https://example.com/a?b=1&c=2").is_ok());
        assert!(validate_external_http_url("http://example.com").is_ok());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
        assert!(validate_external_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_http_url("https://example.com/\r\ncalc").is_err());
        assert!(validate_external_http_url("").is_err());
    }

    #[test]
    fn validates_git_date_format() {
        assert!(is_valid_yyyy_mm_dd("2026-12-30"));
        assert!(!is_valid_yyyy_mm_dd("2026-13-01"));
        assert!(!is_valid_yyyy_mm_dd("2026-12-30 --exec=calc"));
        assert!(!is_valid_yyyy_mm_dd("today"));
    }

    #[test]
    fn resolves_git_date_bounds_for_single_and_range() {
        let single = resolve_git_date_bounds(Some("2026-12-30"), None, None).unwrap();
        assert_eq!(single, ("2026-12-30".into(), "2026-12-30".into(), false));

        let range = resolve_git_date_bounds(None, Some("2026-12-24"), Some("2026-12-30")).unwrap();
        assert_eq!(range, ("2026-12-24".into(), "2026-12-30".into(), true));

        let same_range = resolve_git_date_bounds(None, Some("2026-12-30"), Some("2026-12-30")).unwrap();
        assert_eq!(same_range, ("2026-12-30".into(), "2026-12-30".into(), false));

        assert!(resolve_git_date_bounds(None, Some("2026-12-30"), Some("2026-12-24")).is_err());
        assert!(resolve_git_date_bounds(None, None, None).is_err());
    }

    #[test]
    fn atomic_write_and_corrupt_backup_work() {
        let dir = std::env::temp_dir().join(format!("todolist-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("notes.json");

        assert_eq!(load_json_file(&path, "[]").unwrap(), "[]");

        let payload = "[{\"id\":\"1\",\"title\":\"会议记录\",\"content\":\"第一行\\n第二行\"}]";
        atomic_write(&path, payload).unwrap();
        assert_eq!(load_json_file(&path, "[]").unwrap(), payload);

        let payload2 = "[{\"id\":\"2\",\"title\":\"更新\"}]";
        atomic_write(&path, payload2).unwrap();
        assert_eq!(load_json_file(&path, "[]").unwrap(), payload2);

        std::fs::write(&path, "{broken json").unwrap();
        let err = load_json_file(&path, "[]").unwrap_err();
        assert!(err.contains("已自动备份"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_roundtrip_and_validation() {
        let payload = build_backup_payload(
            "[{\"id\":\"t1\",\"title\":\"Task 1\"}]",
            "[{\"id\":\"n1\",\"title\":\"Note 1\"}]",
            "{\"themeMode\":\"dark\"}",
        )
        .unwrap();
        assert!(!payload.contains("apiKey"));

        let (todos, notes, settings, tc, nc) = parse_backup_payload(&payload).unwrap();
        assert_eq!(tc, 1);
        assert_eq!(nc, 1);
        assert!(todos.contains("Task 1"));
        assert!(notes.contains("Note 1"));
        assert!(settings.unwrap().contains("dark"));

        assert!(parse_backup_payload("{\"todos\":\"not-array\",\"notes\":[]}").is_err());
        assert!(parse_backup_payload("{\"todos\":[]}").is_err());
    }
}
