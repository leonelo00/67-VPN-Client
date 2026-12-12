use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use super::{assign_child_to_job, SharedCore};

#[derive(serde::Serialize)]
pub struct ZapretStatus {
    pub installed: bool,
    pub running: bool,
    pub dir: String,
    pub version: Option<String>,
    pub engine: Option<String>,
    pub incompatible_warning: Option<String>,
    pub active_strategy: Option<String>,
    pub strategies: Vec<String>,
    pub lists: Vec<String>,
}

fn default_zapret_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("67VPN")
        .join("zapret")
}

fn resolve_zapret_dir(custom_dir: Option<String>) -> PathBuf {
    if let Some(d) = custom_dir {
        let trimmed = d.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    default_zapret_dir()
}

fn detect_engine(dir: &Path) -> Option<(&'static str, PathBuf)> {
    let winws2 = dir.join("bin").join("winws2.exe");
    if winws2.exists() {
        return Some(("winws2", winws2));
    }
    let winws1 = dir.join("bin").join("winws.exe");
    if winws1.exists() {
        return Some(("winws", winws1));
    }
    None
}

fn push_zapret_log(state: &SharedCore, line: String) {
    if let Ok(mut mgr) = state.lock() {
        mgr.zapret_logs.push(line);
        if mgr.zapret_logs.len() > 500 {
            let drain = mgr.zapret_logs.len() - 500;
            mgr.zapret_logs.drain(0..drain);
        }
    }
}

#[tauri::command]
pub fn get_zapret_status(
    state: tauri::State<'_, SharedCore>,
    custom_dir: Option<String>,
) -> ZapretStatus {
    let dir = resolve_zapret_dir(custom_dir);
    let engine_info = detect_engine(&dir);
    let installed = engine_info.is_some();
    let engine = engine_info.map(|(e, _)| e.to_string());

    let version = fs::read_to_string(dir.join(".version"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let incompatible_warning = match engine.as_deref() {
        Some("winws") => Some(
            "Обнаружена устаревшая сборка Zapret 1.x (winws.exe). Рекомендуется обновить сборку до Flowseal 2.0+ (winws2.exe)."
                .to_string(),
        ),
        _ => None,
    };

    let mut strategies = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    let lower = name.to_lowercase();
                    if lower.ends_with(".bat")
                        && lower != "service.bat"
                        && lower != "check_updates.bat"
                    {
                        if let Ok(content) = fs::read_to_string(&path) {
                            let cl = content.to_lowercase();
                            if cl.contains("winws2.exe") || cl.contains("winws.exe") {
                                strategies.push(name.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    strategies.sort();

    let mut lists = Vec::new();
    if let Ok(entries) = fs::read_dir(dir.join("lists")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.to_lowercase().ends_with(".txt") {
                        lists.push(name.to_string());
                    }
                }
            }
        }
    }
    lists.sort();

    let (running, active_strategy) = if let Ok(mut mgr) = state.lock() {
        let is_alive = if let Some(ref mut child) = mgr.zapret_child {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    mgr.zapret_child = None;
                    mgr.zapret_strategy = None;
                    false
                }
            }
        } else {
            false
        };
        (
            is_alive,
            if is_alive {
                mgr.zapret_strategy.clone()
            } else {
                None
            },
        )
    } else {
        (false, None)
    };

    ZapretStatus {
        installed,
        running,
        dir: dir.to_string_lossy().to_string(),
        version,
        engine,
        incompatible_warning,
        active_strategy,
        strategies,
        lists,
    }
}

#[tauri::command]
pub async fn download_zapret_bundle(
    state: tauri::State<'_, SharedCore>,
    custom_dir: Option<String>,
) -> Result<String, String> {
    let dir = resolve_zapret_dir(custom_dir);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;

    let rel: serde_json::Value = client
        .get("https://api.github.com/repos/Flowseal/zapret-discord-youtube/releases/latest")
        .send()
        .await
        .map_err(|e| format!("Ошибка запроса GitHub: {}", e))?
        .json()
        .await
        .map_err(|e| format!("Ошибка чтения ответа GitHub: {}", e))?;

    let tag_name = rel["tag_name"]
        .as_str()
        .ok_or_else(|| "Не найдена версия релиза".to_string())?
        .to_string();

    let zip_url = rel["assets"]
        .as_array()
        .and_then(|arr| {
            arr.iter().find_map(|a| {
                let name = a["name"].as_str()?;
                if name.to_lowercase().ends_with(".zip") {
                    a["browser_download_url"].as_str().map(|s| s.to_string())
                } else {
                    None
                }
            })
        })
        .ok_or_else(|| "В релизе не найден .zip архив".to_string())?;

    let bytes = client
        .get(&zip_url)
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки архива: {}", e))?
        .bytes()
        .await
        .map_err(|e| format!("Ошибка чтения архива: {}", e))?;

    stop_zapret_inner(&state);

    let dir_clone = dir.clone();
    let tag_clone = tag_name.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let lists_dir = dir_clone.join("lists");
        let mut user_backups: HashMap<String, Vec<u8>> = HashMap::new();
        if let Ok(entries) = fs::read_dir(&lists_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.to_lowercase().ends_with("-user.txt") {
                        if let Ok(data) = fs::read(&p) {
                            user_backups.insert(name.to_string(), data);
                        }
                    }
                }
            }
        }

        fs::create_dir_all(&dir_clone).map_err(|e| e.to_string())?;
        let zip_path = dir_clone.join("_bundle.zip");
        let extract_dir = dir_clone.join("_extract");
        let _ = fs::remove_dir_all(&extract_dir);
        fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;
        fs::write(&zip_path, &bytes).map_err(|e| format!("Не удалось сохранить архив: {}", e))?;

        let mut tar_cmd = Command::new("tar");
        tar_cmd
            .args([
                "-xf",
                &zip_path.to_string_lossy(),
                "-C",
                &extract_dir.to_string_lossy(),
            ]);
        #[cfg(target_os = "windows")]
        tar_cmd.creation_flags(0x08000000);
        let status = tar_cmd
            .status()
            .map_err(|e| format!("Ошибка запуска tar: {}", e))?;
        let _ = fs::remove_file(&zip_path);
        if !status.success() {
            let _ = fs::remove_dir_all(&extract_dir);
            return Err("Не удалось распаковать архив сборки".to_string());
        }

        let mut top_entries = Vec::new();
        if let Ok(rd) = fs::read_dir(&extract_dir) {
            for e in rd.flatten() {
                top_entries.push(e.path());
            }
        }
        let src_root = if top_entries.len() == 1 && top_entries[0].is_dir() {
            top_entries[0].clone()
        } else {
            extract_dir.clone()
        };

        fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
            fs::create_dir_all(dst).map_err(|e| e.to_string())?;
            for entry in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
                let p = entry.path();
                let target = dst.join(entry.file_name());
                if p.is_dir() {
                    copy_dir_all(&p, &target)?;
                } else {
                    fs::copy(&p, &target)
                        .map_err(|e| format!("Ошибка копирования {}: {}", p.display(), e))?;
                }
            }
            Ok(())
        }
        copy_dir_all(&src_root, &dir_clone)?;
        let _ = fs::remove_dir_all(&extract_dir);

        fs::create_dir_all(&lists_dir).map_err(|e| e.to_string())?;
        let ipset_all = lists_dir.join("ipset-all.txt");
        if let Ok(meta) = fs::metadata(&ipset_all) {
            if meta.len() > 64 {
                let _ = fs::copy(&ipset_all, lists_dir.join("ipset-all.txt.backup"));
            }
        }
        for (name, data) in user_backups {
            let _ = fs::write(lists_dir.join(name), data);
        }
        for def_user in [
            "list-general-user.txt",
            "list-exclude-user.txt",
            "ipset-exclude-user.txt",
        ] {
            let p = lists_dir.join(def_user);
            if !p.exists() {
                let initial = if def_user == "ipset-exclude-user.txt" {
                    "203.0.113.113/32\n"
                } else {
                    ""
                };
                let _ = fs::write(p, initial);
            }
        }

        fs::write(dir_clone.join(".version"), &tag_clone).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tag_name)
}

#[tauri::command]
pub async fn update_zapret_ipset(custom_dir: Option<String>) -> Result<usize, String> {
    let dir = resolve_zapret_dir(custom_dir);
    let lists_dir = dir.join("lists");
    fs::create_dir_all(&lists_dir).map_err(|e| e.to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;

    let urls = [
        "https://raw.githubusercontent.com/Flowseal/zapret-discord-youtube/main/.service/ipset-service.txt",
        "https://raw.githubusercontent.com/Flowseal/zapret-discord-youtube/main/lists/ipset-all.txt",
    ];

    let mut content = None;
    for url in urls {
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    if !text.trim().is_empty() {
                        content = Some(text);
                        break;
                    }
                }
            }
        }
    }

    let text = content.ok_or_else(|| "Не удалось скачать ipset-all.txt с GitHub".to_string())?;
    let lines = text.lines().filter(|l| !l.trim().is_empty()).count();
    fs::write(lists_dir.join("ipset-all.txt"), &text).map_err(|e| e.to_string())?;
    fs::write(lists_dir.join("ipset-all.txt.backup"), &text).map_err(|e| e.to_string())?;
    Ok(lines)
}

fn apply_ipset_mode(dir: &Path, mode: &str) {
    let lists_dir = dir.join("lists");
    let target = lists_dir.join("ipset-all.txt");
    let backup = lists_dir.join("ipset-all.txt.backup");
    match mode {
        "none" => {
            if target.exists() && !backup.exists() {
                if let Ok(cur) = fs::read(&target) {
                    if cur.len() > 64 {
                        let _ = fs::write(&backup, cur);
                    }
                }
            }
            let _ = fs::write(&target, "203.0.113.113/32\n");
        }
        "any" => {
            if target.exists() && !backup.exists() {
                if let Ok(cur) = fs::read(&target) {
                    if cur.len() > 64 {
                        let _ = fs::write(&backup, cur);
                    }
                }
            }
            let _ = fs::write(&target, "");
        }
        _ => {
            if backup.exists() {
                if let Ok(data) = fs::read(&backup) {
                    let _ = fs::write(&target, data);
                }
            }
        }
    }
}

fn split_windows_args(cmd_line: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in cmd_line.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    args
}

fn parse_bat_args(
    bat_content: &str,
    dir: &Path,
    game_filter: &str,
    youtube_ws: bool,
) -> Result<Vec<String>, String> {
    let mut joined = String::new();
    let mut buf = String::new();
    let mut continuing = false;
    for raw_line in bat_content.lines() {
        let trimmed = raw_line.trim_end();
        if continuing && trimmed.is_empty() {
            continue;
        }
        if let Some(stripped) = trimmed.strip_suffix('^') {
            buf.push_str(stripped);
            buf.push(' ');
            continuing = true;
        } else {
            buf.push_str(trimmed);
            joined.push_str(&buf);
            joined.push('\n');
            buf.clear();
            continuing = false;
        }
    }
    if !buf.is_empty() {
        joined.push_str(&buf);
    }

    let winws_line = joined
        .lines()
        .find(|l| {
            let ll = l.to_lowercase();
            ll.contains("winws2.exe") || ll.contains("winws.exe")
        })
        .ok_or_else(|| "В .bat файле не найдена команда запуска winws".to_string())?;

    let pos = winws_line
        .to_lowercase()
        .find("winws2.exe")
        .map(|i| i + "winws2.exe".len())
        .or_else(|| {
            winws_line
                .to_lowercase()
                .find("winws.exe")
                .map(|i| i + "winws.exe".len())
        })
        .unwrap_or(0);

    let mut args_str = winws_line[pos..].trim().trim_start_matches('"').trim().to_string();

    let bin_dir = format!("{}\\", dir.join("bin").to_string_lossy());
    let lists_dir = format!("{}\\", dir.join("lists").to_string_lossy());
    let lua_dir = format!("{}\\", dir.join("lua").to_string_lossy());

    let (gf_tcp, gf_udp) = match game_filter {
        "all" => ("1024-65535", "1024-65535"),
        "tcp" => ("1024-65535", "12"),
        "udp" => ("12", "1024-65535"),
        _ => ("12", "12"),
    };

    let (yt_opts, yt_prof) = if youtube_ws {
        (
            "--wf-tcp-out=443",
            "--name=\"Youtube WS\" --filter-tcp=443 --hostlist=\"%LISTS%list-google.txt\" --payload=tls_client_hello --lua-desync=multisplit:pos=1:seqovl=681:seqovl_pattern=tls_google:ip_id=zero --new",
        )
    } else {
        ("", "")
    };

    args_str = args_str
        .replace("%YoutubeWSOptions%", yt_opts)
        .replace("%YoutubeWSProfile%", yt_prof)
        .replace("%BIN%", &bin_dir)
        .replace("%LISTS%", &lists_dir)
        .replace("%LUA%", &lua_dir)
        .replace("%GameFilterTCP%", gf_tcp)
        .replace("%GameFilterUDP%", gf_udp)
        .replace("%GameFilter%", if game_filter == "off" { "12" } else { "1024-65535" });

    Ok(split_windows_args(&args_str))
}

#[tauri::command]
pub fn start_zapret(
    state: tauri::State<'_, SharedCore>,
    custom_dir: Option<String>,
    strategy: String,
    game_filter: Option<String>,
    ipset_mode: Option<String>,
    youtube_ws: Option<bool>,
) -> Result<(), String> {
    let dir = resolve_zapret_dir(custom_dir);
    let (_, exe_path) =
        detect_engine(&dir).ok_or_else(|| "Сборка Zapret не установлена".to_string())?;

    if strategy.contains('/')
        || strategy.contains('\\')
        || strategy.contains("..")
        || !strategy.to_lowercase().ends_with(".bat")
    {
        return Err("Некорректное имя файла стратегии".to_string());
    }

    let bat_path = dir.join(&strategy);
    if !bat_path.exists() {
        return Err(format!("Стратегия {} не найдена", strategy));
    }

    let bat_content = fs::read_to_string(&bat_path)
        .map_err(|e| format!("Не удалось прочитать {}: {}", strategy, e))?;

    apply_ipset_mode(&dir, ipset_mode.as_deref().unwrap_or("loaded"));

    let args = parse_bat_args(
        &bat_content,
        &dir,
        game_filter.as_deref().unwrap_or("off"),
        youtube_ws.unwrap_or(false),
    )?;

    stop_zapret_inner(&state);

    let mut cmd = Command::new(&exe_path);
    cmd.args(&args)
        .current_dir(dir.join("bin"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не удалось запустить {}: {}", exe_path.display(), e))?;

    if let Ok(mgr) = state.lock() {
        if mgr.kill_on_exit {
            assign_child_to_job(mgr.job_handle, &child);
        }
    }

    push_zapret_log(
        &state,
        format!("[Zapret] Запущен {} ({})", strategy, exe_path.display()),
    );

    if let Some(stdout) = child.stdout.take() {
        let state_arc = Arc::clone(&state);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                push_zapret_log(&state_arc, line);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let state_arc = Arc::clone(&state);
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                push_zapret_log(&state_arc, format!("[err] {}", line));
            }
        });
    }

    if let Ok(mut mgr) = state.lock() {
        mgr.zapret_child = Some(child);
        mgr.zapret_strategy = Some(strategy);
    }

    Ok(())
}

fn stop_zapret_inner(state: &SharedCore) {
    if let Ok(mut mgr) = state.lock() {
        if let Some(mut child) = mgr.zapret_child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        mgr.zapret_strategy = None;
    }
}

#[tauri::command]
pub fn stop_zapret(state: tauri::State<'_, SharedCore>) -> Result<(), String> {
    stop_zapret_inner(&state);
    push_zapret_log(&state, "[Zapret] Остановлен".to_string());
    Ok(())
}

#[tauri::command]
pub fn get_zapret_logs(state: tauri::State<'_, SharedCore>) -> Vec<String> {
    state
        .lock()
        .map(|m| m.zapret_logs.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn clear_zapret_logs(state: tauri::State<'_, SharedCore>) {
    if let Ok(mut mgr) = state.lock() {
        mgr.zapret_logs.clear();
    }
}

fn validate_list_filename(filename: &str) -> Result<(), String> {
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || !filename.to_lowercase().ends_with(".txt")
    {
        return Err("Некорректное имя файла списка".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn read_zapret_list(
    custom_dir: Option<String>,
    filename: String,
) -> Result<String, String> {
    validate_list_filename(&filename)?;
    let path = resolve_zapret_dir(custom_dir).join("lists").join(&filename);
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(&path).map_err(|e| format!("Ошибка чтения {}: {}", filename, e))
}

#[tauri::command]
pub fn write_zapret_list(
    custom_dir: Option<String>,
    filename: String,
    content: String,
) -> Result<(), String> {
    validate_list_filename(&filename)?;
    let lists_dir = resolve_zapret_dir(custom_dir).join("lists");
    fs::create_dir_all(&lists_dir).map_err(|e| e.to_string())?;
    fs::write(lists_dir.join(&filename), content)
        .map_err(|e| format!("Ошибка записи {}: {}", filename, e))
}

#[tauri::command]
pub fn read_zapret_targets(custom_dir: Option<String>) -> Vec<String> {
    let dir = resolve_zapret_dir(custom_dir);
    let path = dir.join("utils").join("targets.txt");
    let mut urls = Vec::new();
    if let Ok(content) = fs::read_to_string(&path) {
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if let Some(pos) = trimmed.find("https://").or_else(|| trimmed.find("http://")) {
                let raw = trimmed[pos..].trim().trim_matches('"');
                let url = raw.split_whitespace().next().unwrap_or("").to_string();
                if !url.is_empty() && !urls.contains(&url) {
                    urls.push(url);
                    if urls.len() >= 10 {
                        break;
                    }
                }
            }
        }
    }
    if urls.is_empty() {
        vec![
            "https://discord.com/api/v10/gateway".to_string(),
            "https://www.youtube.com/generate_204".to_string(),
            "https://www.cloudflare.com/cdn-cgi/trace".to_string(),
        ]
    } else {
        urls
    }
}

#[tauri::command]
pub fn open_zapret_folder(custom_dir: Option<String>) -> Result<(), String> {
    let dir = resolve_zapret_dir(custom_dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
