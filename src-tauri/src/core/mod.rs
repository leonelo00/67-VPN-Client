pub mod geo;
pub mod killswitch;
pub mod network;
pub mod runner;
pub mod system;
pub mod updater;
pub mod zapret;

pub use geo::*;
pub use killswitch::*;
pub use network::*;
pub use runner::*;
pub use system::*;
pub use updater::*;
pub use zapret::*;

use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::{Arc, Mutex};

pub fn app_root_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn copy_dir_no_overwrite(src: &Path, dst: &Path) {
    if !src.exists() {
        return;
    }
    let _ = std::fs::create_dir_all(dst);
    if let Ok(entries) = std::fs::read_dir(src) {
        for entry in entries.flatten() {
            let p = entry.path();
            let target = dst.join(entry.file_name());
            if p.is_dir() {
                copy_dir_no_overwrite(&p, &target);
            } else if !target.exists() {
                let _ = std::fs::copy(&p, &target);
            }
        }
    }
}

pub fn migrate_legacy_roaming() {
    let Some(base) = dirs::data_dir() else {
        return;
    };
    let legacy = base.join("67VPN");
    if !legacy.exists() {
        return;
    }
    let root = app_root_dir();

    let legacy_state = legacy.join("state.json");
    let data_dir = root.join("data");
    let new_state = data_dir.join("state.json");
    if legacy_state.exists() && !new_state.exists() {
        let _ = std::fs::create_dir_all(&data_dir);
        let _ = std::fs::copy(&legacy_state, &new_state);
    }

    copy_dir_no_overwrite(&legacy.join("geo"), &root.join("geo"));
    copy_dir_no_overwrite(&legacy.join("zapret"), &root.join("zapret"));
}

#[cfg(target_os = "windows")]
use std::os::windows::io::AsRawHandle;

pub fn graceful_stop_child(mut child: Child) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GenerateConsoleCtrlEvent(dw_ctrl_event: u32, dw_process_group_id: u32) -> i32;
        }
        let pid = child.id();
        unsafe {
            let _ = GenerateConsoleCtrlEvent(1, pid); // CTRL_BREAK_EVENT
        }
        for _ in 0..16 {
            std::thread::sleep(std::time::Duration::from_millis(25));
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(target_os = "windows")]
fn create_kill_on_close_job() -> usize {
    #[repr(C)]
    struct BasicLimitInfo {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }
    #[repr(C)]
    struct IoCounters {
        _data: [u64; 6],
    }
    #[repr(C)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *mut std::ffi::c_void, name: *const u16) -> *mut std::ffi::c_void;
        fn SetInformationJobObject(
            job: *mut std::ffi::c_void,
            class: u32,
            info: *const std::ffi::c_void,
            len: u32,
        ) -> i32;
    }
    unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: ExtendedLimitInfo = std::mem::zeroed();
        info.basic.limit_flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        SetInformationJobObject(
            job,
            9, // JobObjectExtendedLimitInformation
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<ExtendedLimitInfo>() as u32,
        );
        job as usize
    }
}

#[cfg(target_os = "windows")]
fn assign_child_to_job(job_handle: usize, child: &Child) {
    if job_handle == 0 {
        return;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AssignProcessToJobObject(
            job: *mut std::ffi::c_void,
            process: *mut std::ffi::c_void,
        ) -> i32;
    }
    unsafe {
        let _ = AssignProcessToJobObject(
            job_handle as *mut std::ffi::c_void,
            child.as_raw_handle() as *mut std::ffi::c_void,
        );
    }
}

#[cfg(target_os = "windows")]
fn set_job_kill_on_close(job_handle: usize, enable: bool) {
    if job_handle == 0 {
        return;
    }
    #[repr(C)]
    struct BasicLimitInfo {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }
    #[repr(C)]
    struct IoCounters {
        _data: [u64; 6],
    }
    #[repr(C)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetInformationJobObject(
            job: *mut std::ffi::c_void,
            class: u32,
            info: *const std::ffi::c_void,
            len: u32,
        ) -> i32;
    }
    unsafe {
        let mut info: ExtendedLimitInfo = std::mem::zeroed();
        info.basic.limit_flags = if enable { 0x2000 } else { 0 };
        let _ = SetInformationJobObject(
            job_handle as *mut std::ffi::c_void,
            9, // JobObjectExtendedLimitInformation
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<ExtendedLimitInfo>() as u32,
        );
    }
}

pub struct CoreManager {
    pub child: Option<Child>,
    pub aux_child: Option<Child>,
    pub logs: Vec<String>,
    pub max_logs: usize,
    pub active_core: Option<String>,
    pub last_traffic: (u64, u64),
    pub minimize_to_tray: bool,
    pub kill_on_exit: bool,
    pub job_handle: usize,
    pub wfp_engine: usize,
    pub pending_deep_link: Option<String>,
    pub zapret_child: Option<Child>,
    pub zapret_logs: Vec<String>,
    pub zapret_strategy: Option<String>,
}

impl CoreManager {
    pub fn new() -> Self {
        #[cfg(target_os = "windows")]
        let job_handle = create_kill_on_close_job();
        #[cfg(not(target_os = "windows"))]
        let job_handle = 0;
        Self {
            child: None,
            aux_child: None,
            logs: Vec::new(),
            max_logs: 2000,
            active_core: None,
            last_traffic: (0, 0),
            minimize_to_tray: true,
            kill_on_exit: true,
            job_handle,
            wfp_engine: 0,
            pending_deep_link: None,
            zapret_child: None,
            zapret_logs: Vec::new(),
            zapret_strategy: None,
        }
    }

    pub fn push_log(&mut self, line: String) {
        self.logs.push(line);
        let limit = self.max_logs.max(100);
        if self.logs.len() > limit {
            let drain_count = self.logs.len() - limit;
            self.logs.drain(0..drain_count);
        }
    }
}

pub type SharedCore = Arc<Mutex<CoreManager>>;

fn resolve_binary_path(core_name: &str) -> Result<PathBuf, String> {
    let exe_name = if core_name == "xray" {
        "xray.exe"
    } else {
        "sing-box.exe"
    };

    // 1. Check next to the running executable (release)
    if let Ok(exe_dir) = std::env::current_exe() {
        if let Some(parent) = exe_dir.parent() {
            let candidate = parent.join("binaries").join(exe_name);
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }

    // 2. Check src-tauri/binaries (dev mode)
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(exe_name);
    if dev_candidate.exists() {
        return Ok(dev_candidate);
    }

    Err(format!("Бинарник {} не найден", exe_name))
}
