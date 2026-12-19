use std::path::PathBuf;
use std::time::Duration;

#[cfg(target_os = "windows")]
pub fn kill_processes_by_name(names: &[&str]) {
    use std::ffi::c_void;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
        fn TerminateProcess(h_process: *mut c_void, u_exit_code: u32) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    const TH32CS_SNAPPROCESS: u32 = 0x00000002;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const INVALID_HANDLE_VALUE: *mut c_void = usize::MAX as *mut c_void;

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry: ProcessEntry32W = std::mem::zeroed();
        entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(260);
                let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..len]).to_lowercase();
                if names.iter().any(|n| n.eq_ignore_ascii_case(&exe_name)) {
                    let proc_h = OpenProcess(PROCESS_TERMINATE, 0, entry.th32_process_id);
                    if !proc_h.is_null() {
                        let _ = TerminateProcess(proc_h, 1);
                        let _ = CloseHandle(proc_h);
                    }
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
}

#[tauri::command]
pub fn set_system_proxy(enable: bool, port: u16) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let settings = hkcu
            .open_subkey_with_flags(
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
                KEY_WRITE,
            )
            .map_err(|e| format!("Ошибка открытия реестра: {}", e))?;

        if enable {
            settings
                .set_value("ProxyEnable", &1u32)
                .map_err(|e| e.to_string())?;
            settings
                .set_value("ProxyServer", &format!("127.0.0.1:{}", port))
                .map_err(|e| e.to_string())?;
        } else {
            settings
                .set_value("ProxyEnable", &0u32)
                .map_err(|e| e.to_string())?;
        }

        #[link(name = "wininet")]
        unsafe extern "system" {
            fn InternetSetOptionW(
                hinternet: *mut std::ffi::c_void,
                dwoption: u32,
                lpbuffer: *mut std::ffi::c_void,
                dwbufferlength: u32,
            ) -> i32;
        }
        unsafe {
            InternetSetOptionW(std::ptr::null_mut(), 39, std::ptr::null_mut(), 0);
            InternetSetOptionW(std::ptr::null_mut(), 37, std::ptr::null_mut(), 0);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn read_clipboard() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;
        #[link(name = "user32")]
        unsafe extern "system" {
            fn OpenClipboard(h_wnd_new_owner: *mut c_void) -> i32;
            fn CloseClipboard() -> i32;
            fn GetClipboardData(u_format: u32) -> *mut c_void;
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GlobalLock(h_mem: *mut c_void) -> *const u16;
            fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        }
        const CF_UNICODETEXT: u32 = 13;
        unsafe {
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return Ok(String::new());
            }
            let mut result = String::new();
            let handle = GetClipboardData(CF_UNICODETEXT);
            if !handle.is_null() {
                let ptr = GlobalLock(handle);
                if !ptr.is_null() {
                    let mut len = 0usize;
                    while *ptr.add(len) != 0 {
                        len += 1;
                    }
                    let slice = std::slice::from_raw_parts(ptr, len);
                    result = String::from_utf16_lossy(slice).trim().to_string();
                    let _ = GlobalUnlock(handle);
                }
            }
            let _ = CloseClipboard();
            return Ok(result);
        }
    }
    #[cfg(not(target_os = "windows"))]
    Err("Unsupported OS".to_string())
}

fn state_file_path() -> PathBuf {
    let dir = super::app_root_dir().join("data");
    let _ = std::fs::create_dir_all(&dir);
    dir.join("state.json")
}

#[tauri::command]
pub fn save_state(data: String) -> Result<(), String> {
    let path = state_file_path();
    let tmp_path = path.with_extension("json.tmp");
    let bak_path = path.with_extension("json.bak");
    std::fs::write(&tmp_path, &data).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = std::fs::copy(&path, &bak_path);
    }
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&tmp_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_state() -> Result<String, String> {
    let path = state_file_path();
    let bak_path = path.with_extension("json.bak");
    if path.exists() {
        if let Ok(content) = std::fs::read_to_string(&path) {
            if !content.trim().is_empty() && serde_json::from_str::<serde_json::Value>(&content).is_ok() {
                return Ok(content);
            }
        }
    }
    if bak_path.exists() {
        if let Ok(bak_content) = std::fs::read_to_string(&bak_path) {
            if !bak_content.trim().is_empty() && serde_json::from_str::<serde_json::Value>(&bak_content).is_ok() {
                let _ = std::fs::write(&path, &bak_content);
                return Ok(bak_content);
            }
        }
    }
    Ok(String::new())
}

#[tauri::command]
pub fn set_autostart(enable: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let run_key = hkcu
            .open_subkey_with_flags(
                r"Software\Microsoft\Windows\CurrentVersion\Run",
                KEY_WRITE,
            )
            .map_err(|e| format!("Ошибка открытия реестра автозапуска: {}", e))?;

        if enable {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            run_key
                .set_value("67VPN", &format!("\"{}\"", exe.display()))
                .map_err(|e| e.to_string())?;
        } else {
            let _ = run_key.delete_value("67VPN");
        }
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct ProcessItem {
    pub name: String,
    pub path: String,
}

#[tauri::command]
pub async fn list_running_processes() -> Result<Vec<ProcessItem>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            use std::collections::HashSet;
            use std::ffi::c_void;

            #[repr(C)]
            struct ProcessEntry32W {
                dw_size: u32,
                cnt_usage: u32,
                th32_process_id: u32,
                th32_default_heap_id: usize,
                th32_module_id: u32,
                cnt_threads: u32,
                th32_parent_process_id: u32,
                pc_pri_class_base: i32,
                dw_flags: u32,
                sz_exe_file: [u16; 260],
            }

            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
                fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
                fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
                fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
                fn QueryFullProcessImageNameW(
                    h_process: *mut c_void,
                    dw_flags: u32,
                    lp_exe_name: *mut u16,
                    lpdw_size: *mut u32,
                ) -> i32;
                fn CloseHandle(h_object: *mut c_void) -> i32;
            }

            const TH32CS_SNAPPROCESS: u32 = 0x00000002;
            const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
            const INVALID_HANDLE_VALUE: *mut c_void = usize::MAX as *mut c_void;

            let mut res = Vec::new();
            let mut seen = HashSet::new();
            unsafe {
                let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
                if snap.is_null() || snap == INVALID_HANDLE_VALUE {
                    return Ok(res);
                }
                let mut entry: ProcessEntry32W = std::mem::zeroed();
                entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
                if Process32FirstW(snap, &mut entry) != 0 {
                    loop {
                        let len = entry.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(260);
                        let name = String::from_utf16_lossy(&entry.sz_exe_file[..len]);
                        let proc_h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32_process_id);
                        if !proc_h.is_null() {
                            let mut buf = [0u16; 1024];
                            let mut size = buf.len() as u32;
                            if QueryFullProcessImageNameW(proc_h, 0, buf.as_mut_ptr(), &mut size) != 0 {
                                let path = String::from_utf16_lossy(&buf[..size as usize]);
                                if !name.is_empty() && !path.is_empty() && seen.insert(path.to_lowercase()) {
                                    res.push(ProcessItem { name, path });
                                }
                            }
                            let _ = CloseHandle(proc_h);
                        }
                        if Process32NextW(snap, &mut entry) == 0 {
                            break;
                        }
                    }
                }
                let _ = CloseHandle(snap);
            }
            res.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            return Ok(res);
        }
        #[cfg(not(target_os = "windows"))]
        Ok(Vec::new())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pick_exe_file() -> Result<Option<ProcessItem>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;

        #[repr(C)]
        struct OpenFileNameW {
            l_struct_size: u32,
            hwnd_owner: *mut c_void,
            h_instance: *mut c_void,
            lpstr_filter: *const u16,
            lpstr_custom_filter: *mut u16,
            n_max_cust_filter: u32,
            n_filter_index: u32,
            lpstr_file: *mut u16,
            n_max_file: u32,
            lpstr_file_title: *mut u16,
            n_max_file_title: u32,
            lpstr_initial_dir: *const u16,
            lpstr_title: *const u16,
            flags: u32,
            n_file_offset: u16,
            n_file_extension: u16,
            lpstr_def_ext: *const u16,
            l_cust_data: usize,
            lpfn_hook: *mut c_void,
            lp_template_name: *const u16,
            pv_reserved: *mut c_void,
            dw_reserved: u32,
            flags_ex: u32,
        }

        #[link(name = "comdlg32")]
        unsafe extern "system" {
            fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        }

        const OFN_FILEMUSTEXIST: u32 = 0x00001000;
        const OFN_PATHMUSTEXIST: u32 = 0x00000800;
        const OFN_NOCHANGEDIR: u32 = 0x00000008;

        let filter: Vec<u16> = std::ffi::OsStr::new("Executable (*.exe)\0*.exe\0\0")
            .encode_wide()
            .collect();
        let mut file_buf = [0u16; 1024];

        unsafe {
            let mut ofn: OpenFileNameW = std::mem::zeroed();
            ofn.l_struct_size = std::mem::size_of::<OpenFileNameW>() as u32;
            ofn.lpstr_filter = filter.as_ptr();
            ofn.n_filter_index = 1;
            ofn.lpstr_file = file_buf.as_mut_ptr();
            ofn.n_max_file = file_buf.len() as u32;
            ofn.flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

            if GetOpenFileNameW(&mut ofn) != 0 {
                let len = file_buf.iter().position(|&c| c == 0).unwrap_or(0);
                let path = String::from_utf16_lossy(&file_buf[..len]);
                if !path.is_empty() {
                    let name = PathBuf::from(&path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("app.exe")
                        .to_string();
                    return Ok(Some(ProcessItem { name, path }));
                }
            }
        }
    }
    Ok(None)
}

#[tauri::command]
pub fn save_text_file(default_name: String, content: String) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;

        #[repr(C)]
        struct OpenFileNameW {
            l_struct_size: u32,
            hwnd_owner: *mut c_void,
            h_instance: *mut c_void,
            lpstr_filter: *const u16,
            lpstr_custom_filter: *mut u16,
            n_max_cust_filter: u32,
            n_filter_index: u32,
            lpstr_file: *mut u16,
            n_max_file: u32,
            lpstr_file_title: *mut u16,
            n_max_file_title: u32,
            lpstr_initial_dir: *const u16,
            lpstr_title: *const u16,
            flags: u32,
            n_file_offset: u16,
            n_file_extension: u16,
            lpstr_def_ext: *const u16,
            l_cust_data: usize,
            lpfn_hook: *mut c_void,
            lp_template_name: *const u16,
            pv_reserved: *mut c_void,
            dw_reserved: u32,
            flags_ex: u32,
        }

        #[link(name = "comdlg32")]
        unsafe extern "system" {
            fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        }

        const OFN_OVERWRITEPROMPT: u32 = 0x00000002;
        const OFN_PATHMUSTEXIST: u32 = 0x00000800;
        const OFN_NOCHANGEDIR: u32 = 0x00000008;

        let filter: Vec<u16> = std::ffi::OsStr::new("JSON (*.json)\0*.json\0All Files (*.*)\0*.*\0\0")
            .encode_wide()
            .collect();
        let def_ext: Vec<u16> = std::ffi::OsStr::new("json\0")
            .encode_wide()
            .collect();
        let mut file_buf = [0u16; 1024];
        let initial: Vec<u16> = std::ffi::OsStr::new(&default_name).encode_wide().collect();
        let copy_len = initial.len().min(file_buf.len().saturating_sub(1));
        file_buf[..copy_len].copy_from_slice(&initial[..copy_len]);

        unsafe {
            let mut ofn: OpenFileNameW = std::mem::zeroed();
            ofn.l_struct_size = std::mem::size_of::<OpenFileNameW>() as u32;
            ofn.lpstr_filter = filter.as_ptr();
            ofn.n_filter_index = 1;
            ofn.lpstr_file = file_buf.as_mut_ptr();
            ofn.n_max_file = file_buf.len() as u32;
            ofn.lpstr_def_ext = def_ext.as_ptr();
            ofn.flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

            if GetSaveFileNameW(&mut ofn) != 0 {
                let len = file_buf.iter().position(|&c| c == 0).unwrap_or(0);
                let path = String::from_utf16_lossy(&file_buf[..len]);
                if !path.is_empty() {
                    std::fs::write(&path, content).map_err(|e| format!("Ошибка записи: {}", e))?;
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

#[tauri::command]
pub async fn list_installed_apps() -> Result<Vec<ProcessItem>, String> {
    list_running_processes().await
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

#[tauri::command]
pub async fn send_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    _style: Option<String>,
) -> Result<(), String> {
    use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
    if let Some(win) = app.get_webview_window("notify") {
        let _ = win.show();
        let _ = app.emit_to("notify", "notify-data", serde_json::json!({ "title": title, "body": body }));
        return Ok(());
    }

    let url_str = format!(
        "index.html?notify=1&title={}&body={}",
        encode_uri_component(&title),
        encode_uri_component(&body)
    );
    let url = WebviewUrl::App(url_str.into());
    if let Ok(win) = WebviewWindowBuilder::new(&app, "notify", url)
        .title("67 VPN Notification")
        .inner_size(340.0, 88.0)
        .visible(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .build()
    {
        if let Ok(Some(monitor)) = win.primary_monitor() {
            let size = monitor.size();
            let scale = monitor.scale_factor();
            let w = (340.0 * scale) as i32;
            let h = (88.0 * scale) as i32;
            let x = size.width as i32 - w - (18.0 * scale) as i32;
            let y = size.height as i32 - h - (56.0 * scale) as i32;
            let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
        }
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(600));
            let _ = app_clone.emit_to(
                "notify",
                "notify-data",
                serde_json::json!({ "title": title, "body": body }),
            );
        });
    }
    Ok(())
}

#[tauri::command]
pub fn is_admin() -> bool {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn IsUserAnAdmin() -> i32;
        }
        return unsafe { IsUserAnAdmin() != 0 };
    }
    #[cfg(not(target_os = "windows"))]
    true
}

#[tauri::command]
pub fn restart_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        unsafe extern "system" {
            fn ShellExecuteW(
                hwnd: *mut c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> usize;
        }

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let op: Vec<u16> = std::ffi::OsStr::new("runas\0").encode_wide().collect();
        let file: Vec<u16> = exe
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if res <= 32 {
            return Err(format!("Не удалось перезапустить (код {})", res));
        }
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
pub fn register_deeplink_protocol() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_str = exe.to_string_lossy().to_string();

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (base_key, _) = hkcu
            .create_subkey(r"Software\Classes\vpn67")
            .map_err(|e| format!("Ошибка создания ключа протокола: {}", e))?;
        base_key
            .set_value("", &"URL:67 VPN Protocol")
            .map_err(|e| e.to_string())?;
        base_key
            .set_value("URL Protocol", &"")
            .map_err(|e| e.to_string())?;

        let (icon_key, _) = base_key
            .create_subkey("DefaultIcon")
            .map_err(|e| e.to_string())?;
        icon_key
            .set_value("", &format!("\"{}\",0", exe_str))
            .map_err(|e| e.to_string())?;

        let (cmd_key, _) = base_key
            .create_subkey(r"shell\open\command")
            .map_err(|e| e.to_string())?;
        cmd_key
            .set_value("", &format!("\"{}\" \"%1\"", exe_str))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn take_pending_deep_link(state: tauri::State<'_, super::SharedCore>) -> Option<String> {
    state
        .lock()
        .ok()
        .and_then(|mut mgr| mgr.pending_deep_link.take())
}
