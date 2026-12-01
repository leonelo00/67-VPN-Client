use std::path::PathBuf;
use std::time::Duration;

#[derive(serde::Serialize)]
pub struct GeoCacheInfo {
    pub dir: String,
    pub tags: Vec<String>,
    pub total_bytes: u64,
}

fn geo_cache_dir() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("67VPN").join("geo");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn read_cache_info() -> GeoCacheInfo {
    let dir = geo_cache_dir();
    let mut tags = Vec::new();
    let mut total_bytes: u64 = 0;

    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("srs") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    tags.push(stem.to_string());
                }
                if let Ok(meta) = entry.metadata() {
                    total_bytes += meta.len();
                }
            }
        }
    }
    tags.sort();
    GeoCacheInfo {
        dir: dir.to_string_lossy().to_string(),
        tags,
        total_bytes,
    }
}

#[tauri::command]
pub fn get_geo_cache_info() -> GeoCacheInfo {
    read_cache_info()
}

#[tauri::command]
pub fn clear_geo_cache() -> Result<GeoCacheInfo, String> {
    let dir = geo_cache_dir();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("srs") {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    Ok(read_cache_info())
}

fn urls_for_tag(tag: &str) -> Vec<String> {
    if let Some(name) = tag.strip_prefix("geosite-") {
        vec![
            format!("https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-{}.srs", name),
            format!("https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-{}.srs", name),
        ]
    } else if let Some(name) = tag.strip_prefix("geoip-") {
        vec![
            format!("https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-{}.srs", name),
            format!("https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-{}.srs", name),
        ]
    } else {
        Vec::new()
    }
}

#[tauri::command]
pub async fn sync_geo_rulesets(
    tags: Vec<String>,
    proxy_port: Option<u16>,
) -> Result<GeoCacheInfo, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")));

    if let Some(port) = proxy_port {
        if let Ok(proxy) = reqwest::Proxy::all(format!("socks5h://127.0.0.1:{}", port)) {
            builder = builder.proxy(proxy);
        }
    }

    let client = builder.build().map_err(|e| format!("Ошибка клиента: {}", e))?;
    let dir = geo_cache_dir();

    for tag in tags {
        let norm = tag
            .trim()
            .to_lowercase()
            .replace("geosite:", "geosite-")
            .replace("geoip:", "geoip-");
        let candidates = urls_for_tag(&norm);
        if candidates.is_empty() {
            continue;
        }
        for url in candidates {
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        if !bytes.is_empty() {
                            let target = dir.join(format!("{}.srs", norm));
                            let _ = std::fs::write(&target, &bytes);
                            break;
                        }
                    }
                }
            }
        }
    }

    Ok(read_cache_info())
}
