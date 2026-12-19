use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

#[tauri::command]
pub async fn ping_server(
    address: String,
    port: u16,
    timeout_ms: Option<u64>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(2000).clamp(300, 10000));
        let addr_str = format!("{}:{}", address, port);
        let socket_addr = addr_str
            .to_socket_addrs()
            .map_err(|e| format!("DNS error: {}", e))?
            .next()
            .ok_or_else(|| "No address resolved".to_string())?;

        let start = Instant::now();
        TcpStream::connect_timeout(&socket_addr, timeout)
            .map_err(|e| format!("Timeout: {}", e))?;
        Ok(start.elapsed().as_millis() as u64)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ping_url(
    url: String,
    proxy_port: Option<u16>,
    timeout_ms: Option<u64>,
    head_only: Option<bool>,
) -> Result<u64, String> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(3000).clamp(500, 15000));
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .user_agent(concat!("67VPN/", env!("CARGO_PKG_VERSION")));

    if let Some(port) = proxy_port {
        let proxy = reqwest::Proxy::all(format!("socks5h://127.0.0.1:{}", port))
            .map_err(|e| format!("Proxy error: {}", e))?;
        builder = builder.proxy(proxy);
    }

    let client = builder.build().map_err(|e| format!("Client error: {}", e))?;
    let start = Instant::now();
    let req = if head_only.unwrap_or(false) {
        client.head(&url)
    } else {
        client.get(&url)
    };
    let resp = req
        .send()
        .await
        .map_err(|_| "Timeout / Connection failed".to_string())?;
    let elapsed = start.elapsed().as_millis() as u64;
    if resp.status().as_u16() == 0 {
        return Err("No response".to_string());
    }
    Ok(elapsed.max(1))
}

#[tauri::command]
pub async fn ping_icmp(address: String, timeout_ms: Option<u64>) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            use std::ffi::c_void;
            let ms = timeout_ms.unwrap_or(2000).clamp(300, 10000) as u32;
            let addr_str = format!("{}:0", address);
            let ip_v4 = addr_str
                .to_socket_addrs()
                .map_err(|e| format!("DNS error: {}", e))?
                .find_map(|sa| match sa.ip() {
                    IpAddr::V4(v4) => Some(v4),
                    IpAddr::V6(_) => None,
                })
                .ok_or_else(|| "No IPv4 address resolved".to_string())?;

            #[repr(C)]
            struct IpOptionInformation {
                ttl: u8,
                tos: u8,
                flags: u8,
                options_size: u8,
                options_data: *mut u8,
            }
            #[repr(C)]
            struct IcmpEchoReply {
                address: u32,
                status: u32,
                round_trip_time: u32,
                data_size: u16,
                reserved: u16,
                data: *mut c_void,
                options: IpOptionInformation,
            }
            #[link(name = "iphlpapi")]
            unsafe extern "system" {
                fn IcmpCreateFile() -> *mut c_void;
                fn IcmpCloseHandle(icmp_handle: *mut c_void) -> i32;
                fn IcmpSendEcho(
                    icmp_handle: *mut c_void,
                    destination_address: u32,
                    request_data: *const u8,
                    request_size: u16,
                    request_options: *const IpOptionInformation,
                    reply_buffer: *mut u8,
                    reply_size: u32,
                    timeout: u32,
                ) -> u32;
            }

            const INVALID_HANDLE_VALUE: *mut c_void = usize::MAX as *mut c_void;
            unsafe {
                let handle = IcmpCreateFile();
                if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                    return Err("ICMP init failed".to_string());
                }
                let payload = b"67VPN_PING";
                let mut reply_buf = vec![0u8; std::mem::size_of::<IcmpEchoReply>() + payload.len() + 16];
                let dest = u32::from_ne_bytes(ip_v4.octets());
                let count = IcmpSendEcho(
                    handle,
                    dest,
                    payload.as_ptr(),
                    payload.len() as u16,
                    std::ptr::null(),
                    reply_buf.as_mut_ptr(),
                    reply_buf.len() as u32,
                    ms,
                );
                let _ = IcmpCloseHandle(handle);
                if count == 0 {
                    return Err("ICMP timeout".to_string());
                }
                let reply = &*(reply_buf.as_ptr() as *const IcmpEchoReply);
                if reply.status != 0 {
                    return Err(format!("ICMP error: {}", reply.status));
                }
                Ok((reply.round_trip_time as u64).max(1))
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (address, timeout_ms);
            Err("ICMP only supported on Windows".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
pub struct SubscriptionResponse {
    pub body: String,
    pub userinfo: Option<String>,
    pub profile_title: Option<String>,
    pub update_interval: Option<u32>,
    pub web_page_url: Option<String>,
    pub support_url: Option<String>,
    pub announce: Option<String>,
    pub announce_url: Option<String>,
    pub theme_color: Option<String>,
}

#[tauri::command]
pub async fn resolve_host_ips(host: String) -> Result<Vec<String>, String> {
    let trimmed = host.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.parse::<IpAddr>().is_ok() {
        return Ok(vec![trimmed]);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let addr_str = format!("{}:443", trimmed);
        let addrs = addr_str
            .to_socket_addrs()
            .map_err(|e| format!("DNS resolve error: {}", e))?;
        let mut ips = Vec::new();
        for sa in addrs {
            let ip = sa.ip().to_string();
            if !ips.contains(&ip) {
                ips.push(ip);
                if ips.len() >= 8 {
                    break;
                }
            }
        }
        Ok(ips)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clash_select_proxy(group: String, proxy: String) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:9090/proxies/{}", group);
    let resp = client
        .put(&url)
        .json(&serde_json::json!({ "name": proxy }))
        .send()
        .await
        .map_err(|e| format!("Clash API error: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Clash API HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

fn header_str(headers: &reqwest::header::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[tauri::command]
pub async fn fetch_subscription(
    url: String,
    user_agent: Option<String>,
    send_hwid: Option<bool>,
) -> Result<SubscriptionResponse, String> {
    let ua = user_agent
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| concat!("67VPN/", env!("CARGO_PKG_VERSION")).to_string());

    let send_with_client = |client: &reqwest::Client| {
        let mut req = client.get(&url);
        if send_hwid.unwrap_or(false) {
            let hwid = format!(
                "67vpn-{}",
                std::env::var("COMPUTERNAME").unwrap_or_else(|_| "win".to_string())
            );
            req = req.header("x-hwid", hwid);
        }
        req.send()
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(&ua)
        .build()
        .map_err(|e| format!("Ошибка загрузки подписки: {}", e))?;

    let resp = match send_with_client(&client).await {
        Ok(r) => r,
        Err(direct_err) => {
            // Fallback through local SOCKS5/HTTP proxy if active (e.g. TUN + FakeIP mode)
            if let Ok(proxy) = reqwest::Proxy::all("socks5h://127.0.0.1:10808") {
                if let Ok(proxy_client) = reqwest::Client::builder()
                    .timeout(Duration::from_secs(15))
                    .user_agent(&ua)
                    .proxy(proxy)
                    .build()
                {
                    send_with_client(&proxy_client)
                        .await
                        .map_err(|_| format!("Ошибка загрузки подписки: {}", direct_err))?
                } else {
                    return Err(format!("Ошибка загрузки подписки: {}", direct_err));
                }
            } else {
                return Err(format!("Ошибка загрузки подписки: {}", direct_err));
            }
        }
    };

    if !resp.status().is_success() {
        return Err(format!("Не удалось загрузить подписку (HTTP {})", resp.status().as_u16()));
    }

    let headers = resp.headers().clone();
    let userinfo = header_str(&headers, "subscription-userinfo");
    let profile_title = header_str(&headers, "profile-title");
    let update_interval = header_str(&headers, "profile-update-interval")
        .and_then(|s| s.parse::<u32>().ok());
    let web_page_url = header_str(&headers, "profile-web-page-url");
    let support_url = header_str(&headers, "support-url");
    let announce = header_str(&headers, "announce");
    let announce_url = header_str(&headers, "announce-url");
    let theme_color = header_str(&headers, "profile-color")
        .or_else(|| header_str(&headers, "x-theme-color"));

    let body = resp
        .text()
        .await
        .map_err(|e| format!("Ошибка чтения подписки: {}", e))?;

    Ok(SubscriptionResponse {
        body,
        userinfo,
        profile_title,
        update_interval,
        web_page_url,
        support_url,
        announce,
        announce_url,
        theme_color,
    })
}
