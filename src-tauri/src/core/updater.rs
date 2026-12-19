use super::{disable_kill_switch_handle, set_system_proxy, SharedCore};
use futures_util::StreamExt;
use std::io::Write;
use std::time::Duration;
use tauri::Emitter;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches('v');
    let mut parts = clean.split('.');
    let parse_num = |s: Option<&str>| -> u32 {
        s.unwrap_or("0")
            .split('-')
            .next()
            .unwrap_or("0")
            .parse::<u32>()
            .unwrap_or(0)
    };
    (
        parse_num(parts.next()),
        parse_num(parts.next()),
        parse_num(parts.next()),
    )
}

#[derive(serde::Serialize)]
pub struct UpdateInfo {
    pub has_update: bool,
    pub latest_version: String,
    pub url: String,
    pub changelog: String,
    pub is_prerelease: bool,
}

#[tauri::command]
pub async fn check_github_update(
    repo: String,
    current_version: String,
    include_prerelease: Option<bool>,
) -> Result<UpdateInfo, String> {
    let clean_repo = repo.trim().trim_matches('/');
    if clean_repo.is_empty() || !clean_repo.contains('/') {
        return Err("Укажите репозиторий в формате owner/repo".to_string());
    }
    let use_pre = include_prerelease.unwrap_or(false);
    let api_url = if use_pre {
        format!("https://api.github.com/repos/{}/releases?per_page=1", clean_repo)
    } else {
        format!("https://api.github.com/repos/{}/releases/latest", clean_repo)
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Ошибка сети: {}", e))?;

    let resp = client
        .get(&api_url)
        .send()
        .await
        .map_err(|e| format!("Ошибка сети: {}", e))?;

    if !resp.status().is_success() {
        return Err("Не удалось проверить обновления".to_string());
    }

    let parsed: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "Некорректный ответ GitHub API".to_string())?;

    let json = if use_pre {
        parsed
            .as_array()
            .and_then(|a| a.first())
            .cloned()
            .ok_or_else(|| "Релизы не найдены".to_string())?
    } else {
        parsed
    };

    let is_prerelease = json.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false);
    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();
    if tag.is_empty() {
        return Err("Релизы не найдены".to_string());
    }

    let arch_tag = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "x86",
        other => other,
    };

    let exe_url = json
        .get("assets")
        .and_then(|a| a.as_array())
        .and_then(|arr| {
            arr.iter()
                .find_map(|item| {
                    let name = item.get("name").and_then(|n| n.as_str()).unwrap_or("").to_lowercase();
                    if name.ends_with(".exe") && name.contains(arch_tag) {
                        item.get("browser_download_url").and_then(|u| u.as_str()).map(|s| s.to_string())
                    } else {
                        None
                    }
                })
                .or_else(|| {
                    arr.iter().find_map(|item| {
                        let name = item.get("name").and_then(|n| n.as_str()).unwrap_or("").to_lowercase();
                        if name.ends_with(".exe") {
                            item.get("browser_download_url").and_then(|u| u.as_str()).map(|s| s.to_string())
                        } else {
                            None
                        }
                    })
                })
        })
        .unwrap_or_default();

    let changelog = json
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("Описание изменений отсутствует.")
        .to_string();

    let cur = current_version.trim_start_matches('v');
    let has_update = parse_semver(&tag) > parse_semver(cur);

    Ok(UpdateInfo {
        has_update,
        latest_version: tag,
        url: exe_url,
        changelog,
        is_prerelease,
    })
}

#[tauri::command]
pub async fn download_and_run_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, SharedCore>,
    url: String,
) -> Result<(), String> {
    if !url.ends_with(".exe") {
        return Err("NOT_EXE".to_string());
    }
    let tmp_exe = std::env::temp_dir().join("67VPN_Setup.exe");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Ошибка загрузки: {}", e))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки: {}", e))?;

    if !resp.status().is_success() {
        return Err("Не удалось скачать обновление".to_string());
    }

    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(&tmp_exe)
        .map_err(|e| format!("Не удалось создать файл: {}", e))?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_percent: u8 = 0;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Ошибка загрузки: {}", e))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Ошибка записи: {}", e))?;
        downloaded += chunk.len() as u64;
        if total > 0 {
            let pct = ((downloaded * 100) / total).min(100) as u8;
            if pct != last_percent {
                last_percent = pct;
                let _ = app.emit("update-download-progress", serde_json::json!({ "percent": pct }));
            }
        }
    }
    let _ = file.flush();
    drop(file);
    let _ = app.emit("update-download-progress", serde_json::json!({ "percent": 100 }));

    let _ = set_system_proxy(false, 10808);
    if let Ok(mut mgr) = state.lock() {
        disable_kill_switch_handle(&mut mgr);
        if let Some(child) = mgr.child.take() {
            crate::core::graceful_stop_child(child);
        }
        if let Some(aux) = mgr.aux_child.take() {
            crate::core::graceful_stop_child(aux);
        }
        if let Some(mut zapret) = mgr.zapret_child.take() {
            let _ = zapret.kill();
            let _ = zapret.wait();
        }
        mgr.active_core = None;
    }

    #[cfg(target_os = "windows")]
    {
        let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let install_dir = current_exe
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let bat_path = std::env::temp_dir().join("67vpn_update.bat");
        let bat_content = format!(
            "@echo off\r\ntimeout /t 2 /nobreak >nul\r\n\"{}\" /S /D={}\r\nstart \"\" \"{}\"\r\ndel \"%~f0\"\r\n",
            tmp_exe.display(),
            install_dir,
            current_exe.display()
        );
        std::fs::write(&bat_path, bat_content).map_err(|e| e.to_string())?;
        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/C", &bat_path.to_string_lossy()])
            .creation_flags(0x08000000);
        cmd.spawn()
            .map_err(|e| format!("Не удалось запустить установщик: {}", e))?;
    }

    app.exit(0);
    Ok(())
}
