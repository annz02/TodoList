use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use reqwest::header::{ACCEPT, USER_AGENT};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::UpdaterExt;

// ── Constants ────────────────────────────────────────────────────────────

const GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/annz02/TodoList/releases?per_page=100";
const GITHUB_RELEASES_ACCEPT: &str = "application/vnd.github+json";
const GITHUB_RELEASES_USER_AGENT: &str = "todolist-updater";
const EMPTY_RELEASE_NOTES_TEXT: &str = "No release notes were provided for this version.";

pub(crate) const UPDATE_STATUS_EVENT: &str = "update-status";

// ── State types ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateStatus {
    pub(crate) status: String,
    pub(crate) current_version: String,
    pub(crate) latest_version: Option<String>,
    pub(crate) body: Option<String>,
    pub(crate) published_at: Option<String>,
    pub(crate) downloaded_bytes: Option<u64>,
    pub(crate) content_length: Option<u64>,
    pub(crate) error: Option<String>,
}

impl UpdateStatus {
    fn idle(current_version: String) -> Self {
        Self {
            status: "idle".into(),
            current_version,
            latest_version: None,
            body: None,
            published_at: None,
            downloaded_bytes: None,
            content_length: None,
            error: None,
        }
    }
}

pub(crate) struct UpdateState {
    pub(crate) status: std::sync::Mutex<UpdateStatus>,
    pub(crate) pending: std::sync::Mutex<Option<tauri_plugin_updater::Update>>,
}

impl UpdateState {
    pub(crate) fn new(current_version: String) -> Self {
        Self {
            status: std::sync::Mutex::new(UpdateStatus::idle(current_version)),
            pending: std::sync::Mutex::new(None),
        }
    }
}

fn lock_unpoisoned<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ── Internal helpers ──────────────────────────────────────────────────────

#[derive(Clone, Copy)]
enum CheckSource {
    Startup,
    Manual,
}

#[derive(Debug, Clone, Deserialize)]
struct GithubRelease {
    tag_name: String,
    body: Option<String>,
    draft: bool,
}

fn emit_status(app: &AppHandle, state: &Arc<UpdateState>, next: UpdateStatus) -> UpdateStatus {
    *lock_unpoisoned(&state.status) = next.clone();
    let _ = app.emit(UPDATE_STATUS_EVENT, &next);
    next
}

fn version_of(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn parse_release_version(raw: &str) -> Option<Version> {
    Version::parse(raw.trim().trim_start_matches('v')).ok()
}

fn release_notes_section(version: &str, body: Option<&str>) -> String {
    let content = body
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(EMPTY_RELEASE_NOTES_TEXT);
    format!("## {version}\n\n{content}")
}

fn build_aggregated_release_notes(
    current_version: &str,
    latest_version: &str,
    latest_body: Option<&str>,
    releases: &[GithubRelease],
) -> Option<String> {
    let current = parse_release_version(current_version)?;
    let latest = parse_release_version(latest_version)?;
    let mut matched = releases
        .iter()
        .filter(|release| !release.draft)
        .filter_map(|release| {
            let version = parse_release_version(&release.tag_name)?;
            if version <= current || version > latest {
                return None;
            }
            Some((version, release))
        })
        .collect::<Vec<_>>();

    matched.sort_by(|left, right| right.0.cmp(&left.0));

    if matched.is_empty() {
        return latest_body
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| release_notes_section(latest_version, Some(value)));
    }

    let notes = matched
        .into_iter()
        .map(|(_, release)| release_notes_section(&release.tag_name, release.body.as_deref()))
        .collect::<Vec<_>>()
        .join("\n\n---\n\n");

    Some(notes)
}

fn normalize_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let parsed = tauri::Url::parse(&candidate).ok()?;
    match parsed.scheme() {
        "http" | "https" => parsed
            .host_str()
            .map(|_| parsed.to_string().trim_end_matches('/').to_string()),
        _ => None,
    }
}

/// Parse Windows `Internet Settings\ProxyServer` string, which may be:
/// - `"127.0.0.1:7890"` or `"http://127.0.0.1:7890"`
/// - `"http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892"`
fn parse_windows_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return normalize_proxy_url(trimmed);
    }

    let mut https_entry: Option<&str> = None;
    let mut http_entry: Option<&str> = None;
    for part in trimmed.split(';') {
        let part = part.trim();
        let Some((scheme, addr)) = part.split_once('=') else {
            continue;
        };
        let addr = addr.trim();
        if addr.is_empty() {
            continue;
        }
        match scheme.trim().to_ascii_lowercase().as_str() {
            "https" => https_entry = Some(addr),
            "http" => http_entry = Some(addr),
            _ => {}
        }
    }
    https_entry
        .and_then(normalize_proxy_url)
        .or_else(|| http_entry.and_then(normalize_proxy_url))
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_scutil_proxy(output: &str) -> Option<String> {
    let mut https_enable = false;
    let mut https_host = String::new();
    let mut https_port = String::new();
    let mut http_enable = false;
    let mut http_host = String::new();
    let mut http_port = String::new();

    for line in output.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPSEnable" => https_enable = val == "1",
            "HTTPSProxy" => https_host = val.to_string(),
            "HTTPSPort" => https_port = val.to_string(),
            "HTTPEnable" => http_enable = val == "1",
            "HTTPProxy" => http_host = val.to_string(),
            "HTTPPort" => http_port = val.to_string(),
            _ => {}
        }
    }

    if https_enable && !https_host.is_empty() && !https_port.is_empty() {
        return normalize_proxy_url(&format!("{https_host}:{https_port}"));
    }
    if http_enable && !http_host.is_empty() && !http_port.is_empty() {
        return normalize_proxy_url(&format!("{http_host}:{http_port}"));
    }
    None
}

#[cfg(target_os = "windows")]
fn read_windows_system_proxy() -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD,
        REG_SZ, REG_VALUE_TYPE,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\0"
        .encode_utf16()
        .collect();
    let mut hkey = HKEY::default();
    let opened = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
    };
    if opened.is_err() {
        return None;
    }

    let result = (|| -> Option<String> {
        let enable_name: Vec<u16> = "ProxyEnable\0".encode_utf16().collect();
        let mut val_type = REG_VALUE_TYPE::default();
        let mut enable_val: u32 = 0;
        let mut enable_len = std::mem::size_of::<u32>() as u32;
        let q1 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(enable_name.as_ptr()),
                None,
                Some(&mut val_type),
                Some(&mut enable_val as *mut u32 as *mut u8),
                Some(&mut enable_len),
            )
        };
        if q1.is_err() || val_type != REG_DWORD || enable_val == 0 {
            return None;
        }

        let server_name: Vec<u16> = "ProxyServer\0".encode_utf16().collect();
        let mut server_type = REG_VALUE_TYPE::default();
        let mut byte_len: u32 = 0;
        let q2 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(server_name.as_ptr()),
                None,
                Some(&mut server_type),
                None,
                Some(&mut byte_len),
            )
        };
        if q2.is_err() || server_type != REG_SZ || byte_len == 0 || byte_len > 8192 {
            return None;
        }

        let mut buf = vec![0u16; (byte_len as usize + 1) / 2];
        let q3 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(server_name.as_ptr()),
                None,
                Some(&mut server_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut byte_len),
            )
        };
        if q3.is_err() {
            return None;
        }
        let nul_pos = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let server_str = String::from_utf16_lossy(&buf[..nul_pos]);
        parse_windows_proxy_server(&server_str)
    })();

    unsafe {
        let _ = RegCloseKey(hkey);
    }
    result
}

/// Detect active HTTP/HTTPS proxy from environment variables or OS system proxy settings
/// so `tauri-plugin-updater` and release-notes fetches work without requiring TUN mode.
fn detect_system_proxy() -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(val) = std::env::var(key) {
            if let Some(url) = normalize_proxy_url(&val) {
                return Some(url);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(url) = read_windows_system_proxy() {
            return Some(url);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("scutil").arg("--proxy").output() {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(url) = parse_macos_scutil_proxy(&text) {
                    return Some(url);
                }
            }
        }
    }

    None
}

async fn fetch_aggregated_release_notes(
    current_version: &str,
    latest_version: &str,
    latest_body: Option<&str>,
) -> Result<Option<String>> {
    let mut client_builder = reqwest::Client::builder().timeout(Duration::from_secs(10));
    if let Some(proxy_str) = detect_system_proxy() {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_str) {
            client_builder = client_builder.proxy(proxy);
        }
    }
    let client = client_builder.build()?;
    let releases = client
        .get(GITHUB_RELEASES_API_URL)
        .header(ACCEPT, GITHUB_RELEASES_ACCEPT)
        .header(USER_AGENT, GITHUB_RELEASES_USER_AGENT)
        .send()
        .await?
        .error_for_status()?
        .json::<Vec<GithubRelease>>()
        .await?;

    Ok(build_aggregated_release_notes(
        current_version,
        latest_version,
        latest_body,
        &releases,
    ))
}

// ── Public API ────────────────────────────────────────────────────────────

pub(crate) fn spawn_startup_check(app: AppHandle, state: Arc<UpdateState>) {
    tauri::async_runtime::spawn(async move {
        let _ = check_for_updates_inner(app, state, CheckSource::Startup, false).await;
    });
}

async fn check_for_updates_inner(
    app: AppHandle,
    state: Arc<UpdateState>,
    source: CheckSource,
    force: bool,
) -> Result<UpdateStatus> {
    // Idempotent guard
    let current = lock_unpoisoned(&state.status).clone();
    if !force && matches!(current.status.as_str(), "checking" | "downloading") {
        return Ok(current);
    }

    emit_status(
        &app,
        &state,
        UpdateStatus {
            status: "checking".into(),
            current_version: version_of(&app),
            latest_version: None,
            body: None,
            published_at: None,
            downloaded_bytes: None,
            content_length: None,
            error: None,
        },
    );

    let mut updater_builder = app.updater_builder();
    if let Some(proxy_str) = detect_system_proxy() {
        if let Ok(proxy_url) = tauri::Url::parse(&proxy_str) {
            updater_builder = updater_builder.proxy(proxy_url);
        }
    }
    let result = updater_builder.build()?.check().await;

    match result {
        Ok(Some(update)) => {
            let aggregated_body = match fetch_aggregated_release_notes(
                &version_of(&app),
                &update.version,
                update.body.as_deref(),
            )
            .await
            {
                Ok(body) => body.or_else(|| update.body.clone()),
                Err(error) => {
                    eprintln!("update release notes fetch error: {error}");
                    update.body.clone()
                }
            };
            let next = UpdateStatus {
                status: "available".into(),
                current_version: version_of(&app),
                latest_version: Some(update.version.clone()),
                body: aggregated_body,
                published_at: update.date.as_ref().map(ToString::to_string),
                downloaded_bytes: None,
                content_length: None,
                error: None,
            };
            *lock_unpoisoned(&state.pending) = Some(update);
            Ok(emit_status(&app, &state, next))
        }
        Ok(None) => {
            *lock_unpoisoned(&state.pending) = None;
            Ok(emit_status(
                &app,
                &state,
                UpdateStatus {
                    status: "up_to_date".into(),
                    current_version: version_of(&app),
                    latest_version: None,
                    body: None,
                    published_at: None,
                    downloaded_bytes: None,
                    content_length: None,
                    error: None,
                },
            ))
        }
        Err(error) => {
            *lock_unpoisoned(&state.pending) = None;
            // Startup check: silent fallback to idle, don't bother the user
            if matches!(source, CheckSource::Startup) {
                return Ok(emit_status(
                    &app,
                    &state,
                    UpdateStatus::idle(version_of(&app)),
                ));
            }
            Ok(emit_status(
                &app,
                &state,
                UpdateStatus {
                    status: "error".into(),
                    current_version: version_of(&app),
                    latest_version: None,
                    body: None,
                    published_at: None,
                    downloaded_bytes: None,
                    content_length: None,
                    error: Some(error.to_string()),
                },
            ))
        }
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────

#[tauri::command]
pub(crate) fn get_update_state(
    state: State<'_, Arc<UpdateState>>,
) -> Result<UpdateStatus, String> {
    Ok(lock_unpoisoned(&state.status).clone())
}

#[tauri::command]
pub(crate) async fn check_for_updates(
    app: AppHandle,
    state: State<'_, Arc<UpdateState>>,
) -> Result<UpdateStatus, String> {
    check_for_updates_inner(app, state.inner().clone(), CheckSource::Manual, false)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn install_update(
    app: AppHandle,
    state: State<'_, Arc<UpdateState>>,
) -> Result<UpdateStatus, String> {
    let upd_state = state.inner().clone();

    let pending = lock_unpoisoned(&upd_state.pending)
        .take()
        .ok_or_else(|| "No update is ready to install".to_string())?;

    let mut next = lock_unpoisoned(&upd_state.status).clone();
    if next.latest_version.is_none() {
        next.latest_version = Some(pending.version.clone());
    }
    // Preserve aggregated release notes when already present on state
    if next.body.is_none() {
        next.body = pending.body.clone();
    }
    if next.published_at.is_none() {
        next.published_at = pending.date.as_ref().map(ToString::to_string);
    }
    next.status = "downloading".into();
    next.error = None;
    next.downloaded_bytes = Some(0);
    next.content_length = None;
    emit_status(&app, &upd_state, next.clone());

    let app_for_progress = app.clone();
    let state_for_progress = upd_state.clone();
    let latest_version = next
        .latest_version
        .clone()
        .unwrap_or_else(|| pending.version.clone());
    let published_at = next.published_at.clone();
    let aggregated_body = next.body.clone();

    let downloaded_counter = Arc::new(AtomicU64::new(0));
    let total_counter = Arc::new(AtomicU64::new(0));
    let dl_ref = downloaded_counter.clone();
    let total_ref = total_counter.clone();

    if let Err(error) = pending
        .download_and_install(
            move |chunk_length, content_length| {
                let total_dl = dl_ref.fetch_add(chunk_length as u64, Ordering::Relaxed)
                    + chunk_length as u64;
                if let Some(len) = content_length {
                    total_ref.store(len as u64, Ordering::Relaxed);
                }
                let recorded_total = total_ref.load(Ordering::Relaxed);
                let progress = UpdateStatus {
                    status: "downloading".into(),
                    current_version: version_of(&app_for_progress),
                    latest_version: Some(latest_version.clone()),
                    body: aggregated_body.clone(),
                    published_at: published_at.clone(),
                    downloaded_bytes: Some(total_dl),
                    content_length: (recorded_total > 0).then_some(recorded_total),
                    error: None,
                };
                emit_status(&app_for_progress, &state_for_progress, progress);
            },
            || {},
        )
        .await
    {
        eprintln!("update install error: {error}");
        // Keep pending update so the user can retry without re-checking, and surface the real error.
        *lock_unpoisoned(&upd_state.pending) = Some(pending);
        let failed_status = UpdateStatus {
            status: "error".into(),
            current_version: version_of(&app),
            latest_version: next.latest_version,
            body: next.body,
            published_at: next.published_at,
            downloaded_bytes: None,
            content_length: None,
            error: Some(format!("下载或安装更新失败: {error}")),
        };
        return Ok(emit_status(&app, &upd_state, failed_status));
    }

    let final_dl = downloaded_counter.load(Ordering::Relaxed);
    let final_total = total_counter.load(Ordering::Relaxed);
    let downloaded_status = UpdateStatus {
        status: "downloaded".into(),
        current_version: version_of(&app),
        latest_version: next.latest_version,
        body: next.body,
        published_at: next.published_at,
        downloaded_bytes: Some(final_dl),
        content_length: (final_total > 0).then_some(final_total).or(Some(final_dl)),
        error: None,
    };

    // Windows: installer needs UAC, let user restart manually.
    // macOS / Linux: auto restart after download.
    #[cfg(windows)]
    {
        return Ok(emit_status(&app, &upd_state, downloaded_status));
    }
    #[cfg(not(windows))]
    {
        emit_status(&app, &upd_state, downloaded_status);
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_aggregated_release_notes, parse_macos_scutil_proxy, parse_windows_proxy_server,
        GithubRelease,
    };

    #[test]
    fn parses_windows_and_macos_system_proxies() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892")
                .as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert!(parse_windows_proxy_server("socks=127.0.0.1:7892").is_none());
        assert!(parse_windows_proxy_server("").is_none());

        let scutil = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7891\n  HTTPSProxy : 127.0.0.1\n}\n";
        assert_eq!(
            parse_macos_scutil_proxy(scutil).as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert!(parse_macos_scutil_proxy("HTTPSEnable : 0\nHTTPEnable : 0\n").is_none());
    }

    #[test]
    fn aggregates_release_notes_between_current_and_latest() {
        let releases = vec![
            GithubRelease {
                tag_name: "v0.1.26".into(),
                body: Some("Latest patch".into()),
                draft: false,
            },
            GithubRelease {
                tag_name: "v0.1.25".into(),
                body: Some("Current version".into()),
                draft: false,
            },
        ];

        let notes =
            build_aggregated_release_notes("0.1.24", "0.1.26", None, &releases)
                .expect("aggregated notes");

        assert!(notes.contains("## v0.1.26"));
        assert!(notes.contains("## v0.1.25"));
    }

    #[test]
    fn skips_draft_releases() {
        let releases = vec![
            GithubRelease {
                tag_name: "v0.1.26".into(),
                body: Some("Draft release".into()),
                draft: true,
            },
            GithubRelease {
                tag_name: "v0.1.25".into(),
                body: Some("Released version".into()),
                draft: false,
            },
        ];

        let notes =
            build_aggregated_release_notes("0.1.24", "0.1.26", None, &releases)
                .expect("aggregated notes");

        assert!(notes.contains("## v0.1.25"));
        assert!(!notes.contains("## v0.1.26"));
    }

    #[test]
    fn falls_back_to_latest_body_when_no_matching_releases() {
        let releases = vec![GithubRelease {
            tag_name: "v0.1.23".into(),
            body: Some("Older version".into()),
            draft: false,
        }];

        let notes = build_aggregated_release_notes(
            "0.1.24",
            "0.1.26",
            Some("Latest release notes"),
            &releases,
        )
        .expect("fallback notes");

        assert!(notes.contains("## 0.1.26"));
        assert!(notes.contains("Latest release notes"));
    }
}
