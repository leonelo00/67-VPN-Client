use super::{resolve_binary_path, CoreManager, SharedCore};

#[cfg(target_os = "windows")]
mod win_wfp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Guid {
        pub data1: u32,
        pub data2: u16,
        pub data3: u16,
        pub data4: [u8; 8],
    }

    #[repr(C)]
    struct FwpmDisplayData0 {
        name: *const u16,
        description: *const u16,
    }

    #[repr(C)]
    struct FwpmSession0 {
        session_key: Guid,
        display_data: FwpmDisplayData0,
        flags: u32,
        txn_wait_timeout_in_ms: u32,
        process_id: u32,
        sid: *mut c_void,
        username: *mut u16,
        kernel_mode: i32,
    }

    #[repr(C)]
    struct FwpByteBlob {
        size: u32,
        data: *mut u8,
    }

    #[repr(C)]
    struct FwpV4AddrAndMask {
        addr: u32,
        mask: u32,
    }

    #[repr(C)]
    struct FwpV6AddrAndMask {
        addr: [u8; 16],
        prefix_length: u8,
    }

    #[repr(C)]
    union FwpValueUnion {
        uint8: u8,
        uint16: u16,
        uint32: u32,
        byte_blob: *mut FwpByteBlob,
        v4_addr_mask: *mut FwpV4AddrAndMask,
        v6_addr_mask: *mut FwpV6AddrAndMask,
        ptr: *mut c_void,
    }

    #[repr(C)]
    struct FwpValue0 {
        r#type: u32,
        value: FwpValueUnion,
    }

    #[repr(C)]
    struct FwpmFilterCondition0 {
        field_key: Guid,
        match_type: u32,
        condition_value: FwpValue0,
    }

    #[repr(C)]
    struct FwpmAction0 {
        r#type: u32,
        filter_type: Guid,
    }

    #[repr(C)]
    struct FwpmFilter0 {
        filter_key: Guid,
        display_data: FwpmDisplayData0,
        flags: u32,
        provider_key: *const Guid,
        provider_data: FwpByteBlob,
        layer_key: Guid,
        sub_layer_key: Guid,
        weight: FwpValue0,
        num_filter_conditions: u32,
        filter_condition: *const FwpmFilterCondition0,
        action: FwpmAction0,
        raw_context: u64,
        reserved: *mut c_void,
        filter_id: u64,
        effective_weight: FwpValue0,
    }

    const RPC_C_AUTHN_WINNT: u32 = 10;
    const FWPM_SESSION_FLAG_DYNAMIC: u32 = 0x00000001;
    const FWP_UINT8: u32 = 1;
    const FWP_BYTE_BLOB_TYPE: u32 = 10;
    const FWP_V4_ADDR_MASK: u32 = 16;
    const FWP_V6_ADDR_MASK: u32 = 17;
    const FWP_MATCH_EQUAL: u32 = 0;
    const FWP_ACTION_BLOCK: u32 = 0x00001001;
    const FWP_ACTION_PERMIT: u32 = 0x00001002;

    const FWPM_CONDITION_IP_LOCAL_ADDRESS: Guid = Guid {
        data1: 0xd9ee00de,
        data2: 0xc1ef,
        data3: 0x4617,
        data4: [0xbf, 0xe3, 0xff, 0xd8, 0xf5, 0xa0, 0x89, 0x57],
    };
    const FWPM_LAYER_ALE_AUTH_CONNECT_V4: Guid = Guid {
        data1: 0xc38d57d1,
        data2: 0x05a7,
        data3: 0x4c33,
        data4: [0x90, 0x4f, 0x7f, 0xbc, 0xee, 0xe6, 0x0e, 0x82],
    };
    const FWPM_LAYER_ALE_AUTH_CONNECT_V6: Guid = Guid {
        data1: 0x4a72393b,
        data2: 0x319f,
        data3: 0x44bc,
        data4: [0x84, 0xc3, 0xba, 0x54, 0xdc, 0xb3, 0xb6, 0xb4],
    };
    const FWPM_CONDITION_IP_REMOTE_ADDRESS: Guid = Guid {
        data1: 0xb235ae9a,
        data2: 0x1d64,
        data3: 0x49b8,
        data4: [0xa4, 0x4c, 0x5f, 0xf3, 0xd9, 0x09, 0x50, 0x45],
    };
    const FWPM_CONDITION_ALE_APP_ID: Guid = Guid {
        data1: 0xd78e1e87,
        data2: 0x8644,
        data3: 0x4ea5,
        data4: [0x94, 0x37, 0xd8, 0x09, 0xec, 0xef, 0xc9, 0x71],
    };
    const ZERO_GUID: Guid = Guid {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };

    #[link(name = "fwpuclnt")]
    unsafe extern "system" {
        fn FwpmEngineOpen0(
            server_name: *const u16,
            authn_service: u32,
            auth_identity: *mut c_void,
            session: *const FwpmSession0,
            engine_handle: *mut *mut c_void,
        ) -> u32;
        fn FwpmEngineClose0(engine_handle: *mut c_void) -> u32;
        fn FwpmFilterAdd0(
            engine_handle: *mut c_void,
            filter: *const FwpmFilter0,
            sd: *mut c_void,
            id: *mut u64,
        ) -> u32;
        fn FwpmGetAppIdFromFileName0(
            file_name: *const u16,
            app_id: *mut *mut FwpByteBlob,
        ) -> u32;
        fn FwpmFreeMemory0(p: *mut *mut c_void);
    }

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn make_weight(w: u8) -> FwpValue0 {
        FwpValue0 {
            r#type: FWP_UINT8,
            value: FwpValueUnion { uint8: w },
        }
    }

    pub fn open_and_apply(allowed_exes: &[&Path]) -> Result<usize, String> {
        unsafe {
            let name_w = to_wide("67VPN Dynamic Kill Switch");
            let session = FwpmSession0 {
                session_key: ZERO_GUID,
                display_data: FwpmDisplayData0 {
                    name: name_w.as_ptr(),
                    description: std::ptr::null(),
                },
                flags: FWPM_SESSION_FLAG_DYNAMIC,
                txn_wait_timeout_in_ms: 0,
                process_id: 0,
                sid: std::ptr::null_mut(),
                username: std::ptr::null_mut(),
                kernel_mode: 0,
            };

            let mut engine: *mut c_void = std::ptr::null_mut();
            let res = FwpmEngineOpen0(
                std::ptr::null(),
                RPC_C_AUTHN_WINNT,
                std::ptr::null_mut(),
                &session,
                &mut engine,
            );
            if res != 0 || engine.is_null() {
                return Err(format!("WFP FwpmEngineOpen0 failed: 0x{:08x}", res));
            }

            let add_filter = |layer: Guid, action_type: u32, weight: u8, conds: &[FwpmFilterCondition0]| -> Result<(), String> {
                let f_name = to_wide("67VPN_KillSwitch_Rule");
                let filter = FwpmFilter0 {
                    filter_key: ZERO_GUID,
                    display_data: FwpmDisplayData0 {
                        name: f_name.as_ptr(),
                        description: std::ptr::null(),
                    },
                    flags: 0,
                    provider_key: std::ptr::null(),
                    provider_data: FwpByteBlob { size: 0, data: std::ptr::null_mut() },
                    layer_key: layer,
                    sub_layer_key: ZERO_GUID,
                    weight: make_weight(weight),
                    num_filter_conditions: conds.len() as u32,
                    filter_condition: if conds.is_empty() { std::ptr::null() } else { conds.as_ptr() },
                    action: FwpmAction0 {
                        r#type: action_type,
                        filter_type: ZERO_GUID,
                    },
                    raw_context: 0,
                    reserved: std::ptr::null_mut(),
                    filter_id: 0,
                    effective_weight: FwpValue0 { r#type: 0, value: FwpValueUnion { uint8: 0 } },
                };
                let mut fid: u64 = 0;
                let r = FwpmFilterAdd0(engine, &filter, std::ptr::null_mut(), &mut fid);
                if r != 0 {
                    return Err(format!("WFP FwpmFilterAdd0 failed: 0x{:08x}", r));
                }
                Ok(())
            };

            // 1. Permit loopback 127.0.0.0/8 on V4
            let mut lo_mask = FwpV4AddrAndMask {
                addr: 0x7F000000, // 127.0.0.0
                mask: 0xFF000000, // /8
            };
            let lo_cond = [FwpmFilterCondition0 {
                field_key: FWPM_CONDITION_IP_REMOTE_ADDRESS,
                match_type: FWP_MATCH_EQUAL,
                condition_value: FwpValue0 {
                    r#type: FWP_V4_ADDR_MASK,
                    value: FwpValueUnion { v4_addr_mask: &mut lo_mask },
                },
            }];
            if let Err(e) = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWP_ACTION_PERMIT, 10, &lo_cond) {
                let _ = FwpmEngineClose0(engine);
                return Err(e);
            }

            // 1b. Permit IPv6 loopback ::1/128 on V6
            let mut lo6_mask = FwpV6AddrAndMask {
                addr: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                prefix_length: 128,
            };
            let lo6_cond = [FwpmFilterCondition0 {
                field_key: FWPM_CONDITION_IP_REMOTE_ADDRESS,
                match_type: FWP_MATCH_EQUAL,
                condition_value: FwpValue0 {
                    r#type: FWP_V6_ADDR_MASK,
                    value: FwpValueUnion { v6_addr_mask: &mut lo6_mask },
                },
            }];
            let _ = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWP_ACTION_PERMIT, 10, &lo6_cond);

            // 1c. Permit outbound traffic originating from TUN subnet 172.26.0.0/30
            let mut tun_local_mask = FwpV4AddrAndMask {
                addr: 0xAC1A0000, // 172.26.0.0
                mask: 0xFFFFFFFC, // /30
            };
            let tun_cond = [FwpmFilterCondition0 {
                field_key: FWPM_CONDITION_IP_LOCAL_ADDRESS,
                match_type: FWP_MATCH_EQUAL,
                condition_value: FwpValue0 {
                    r#type: FWP_V4_ADDR_MASK,
                    value: FwpValueUnion { v4_addr_mask: &mut tun_local_mask },
                },
            }];
            let _ = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWP_ACTION_PERMIT, 10, &tun_cond);

            // 2. Permit VPN core binaries (xray.exe, sing-box.exe) on V4 & V6
            for path in allowed_exes {
                if let Some(p_str) = path.to_str() {
                    let wide_path = to_wide(p_str);
                    let mut app_id: *mut FwpByteBlob = std::ptr::null_mut();
                    if FwpmGetAppIdFromFileName0(wide_path.as_ptr(), &mut app_id) == 0 && !app_id.is_null() {
                        let app_cond = [FwpmFilterCondition0 {
                            field_key: FWPM_CONDITION_ALE_APP_ID,
                            match_type: FWP_MATCH_EQUAL,
                            condition_value: FwpValue0 {
                                r#type: FWP_BYTE_BLOB_TYPE,
                                value: FwpValueUnion { byte_blob: app_id },
                            },
                        }];
                        let _ = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWP_ACTION_PERMIT, 10, &app_cond);
                        let _ = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWP_ACTION_PERMIT, 10, &app_cond);
                        FwpmFreeMemory0(&mut app_id as *mut *mut FwpByteBlob as *mut *mut c_void);
                    }
                }
            }

            // 3. Block all other outbound IPv4 & IPv6 connections (lower weight = 1)
            if let Err(e) = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWP_ACTION_BLOCK, 1, &[]) {
                let _ = FwpmEngineClose0(engine);
                return Err(e);
            }
            let _ = add_filter(FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWP_ACTION_BLOCK, 1, &[]);

            Ok(engine as usize)
        }
    }

    pub fn close(engine_handle: usize) {
        if engine_handle != 0 {
            unsafe {
                let _ = FwpmEngineClose0(engine_handle as *mut c_void);
            }
        }
    }
}

pub fn disable_kill_switch_handle(mgr: &mut CoreManager) {
    #[cfg(target_os = "windows")]
    if mgr.wfp_engine != 0 {
        win_wfp::close(mgr.wfp_engine);
        mgr.wfp_engine = 0;
    }
}

#[tauri::command]
pub fn set_kill_switch(state: tauri::State<'_, SharedCore>, enable: bool) -> Result<(), String> {
    let mut mgr = state.lock().map_err(|e| e.to_string())?;
    disable_kill_switch_handle(&mut mgr);
    #[cfg(target_os = "windows")]
    if enable {
        let mut allowed = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            allowed.push(exe);
        }
        if let Ok(p) = resolve_binary_path("xray") {
            allowed.push(p);
        }
        if let Ok(p) = resolve_binary_path("sing-box") {
            allowed.push(p);
        }
        let refs: Vec<&std::path::Path> = allowed.iter().map(|p| p.as_path()).collect();
        mgr.wfp_engine = win_wfp::open_and_apply(&refs)?;
    }
    Ok(())
}
