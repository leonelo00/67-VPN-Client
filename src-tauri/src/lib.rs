mod core;

use core::{
    clash_select_proxy, clear_geo_cache, clear_logs, clear_zapret_logs, connect_vpn,
    disable_kill_switch_handle, disconnect_vpn, download_and_run_update, download_zapret_bundle,
    fetch_subscription, get_geo_cache_info, get_logs, get_traffic_stats, get_zapret_logs,
    get_zapret_status, check_github_update, is_admin, is_core_running, list_installed_apps,
    list_running_processes, load_state, open_zapret_folder, pick_exe_file, ping_icmp,
    ping_server, ping_url, read_clipboard, read_zapret_list, read_zapret_targets, register_deeplink_protocol,
    resolve_host_ips, restart_as_admin, save_state, save_text_file, send_notification,
    set_autostart, set_kill_on_exit, set_kill_switch, set_log_limit, set_minimize_to_tray,
    set_system_proxy, start_zapret, stop_zapret, sync_geo_rulesets, take_pending_deep_link,
    update_zapret_ipset, write_zapret_list, CoreManager, SharedCore,
};
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};

#[derive(serde::Deserialize)]
pub struct TrayServerItem {
    pub id: String,
    pub name: String,
}

fn build_tray_menu(
    app: &AppHandle,
    connected: bool,
    servers: &[TrayServerItem],
    selected_id: &str,
) -> tauri::Result<Menu<tauri::Wry>> {
    let toggle_label = if connected {
        "Отключиться"
    } else {
        "Подключиться"
    };
    let toggle_item = MenuItem::with_id(app, "toggle_connect", toggle_label, true, None::<&str>)?;
    let reconnect_item =
        MenuItem::with_id(app, "reconnect", "Переподключиться", connected, None::<&str>)?;

    let mut srv_items: Vec<MenuItem<tauri::Wry>> = Vec::new();
    for s in servers {
        let prefix = if s.id == selected_id { "● " } else { "   " };
        let item = MenuItem::with_id(
            app,
            format!("srv:{}", s.id),
            format!("{}{}", prefix, s.name),
            true,
            None::<&str>,
        )?;
        srv_items.push(item);
    }
    let srv_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = srv_items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();
    let servers_submenu = Submenu::with_items(app, "Сервера", true, &srv_refs)?;

    let sep = PredefinedMenuItem::separator(app)?;
    let show_item = MenuItem::with_id(app, "show", "Показать окно", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &toggle_item,
            &reconnect_item,
            &servers_submenu,
            &sep,
            &show_item,
            &quit_item,
        ],
    )
}

#[tauri::command]
fn update_tray_menu(
    app: AppHandle,
    connected: bool,
    servers: Vec<TrayServerItem>,
    selected_id: String,
) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let menu = build_tray_menu(&app, connected, &servers, &selected_id)
            .map_err(|e| e.to_string())?;
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let core_state: SharedCore = Arc::new(Mutex::new(CoreManager::new()));
    let core_for_exit = Arc::clone(&core_state);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(uri) = args.iter().find(|a| a.to_lowercase().starts_with("vpn67://")) {
                let _ = app.emit("deep-link", uri.clone());
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .manage(core_state)
        .setup(|app| {
            let _ = register_deeplink_protocol();
            if let Some(uri) = std::env::args().find(|a| a.to_lowercase().starts_with("vpn67://")) {
                if let Some(state) = app.try_state::<SharedCore>() {
                    if let Ok(mut mgr) = state.lock() {
                        mgr.pending_deep_link = Some(uri);
                    }
                }
            }
            let menu = build_tray_menu(app.handle(), false, &[], "")?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("67 VPN")
                .on_menu_event(move |app, event| {
                    let id = event.id.as_ref();
                    if id == "show" {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    } else if id == "quit" {
                        app.exit(0);
                    } else if id == "toggle_connect" || id == "reconnect" || id.starts_with("srv:") {
                        let _ = app.emit("tray-action", id.to_string());
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;

            #[cfg(target_os = "windows")]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.with_webview(|wv| unsafe {
                    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                    use windows_core::Interface;
                    if let Ok(core) = wv.controller().CoreWebView2() {
                        if let Ok(settings) = core.Settings() {
                            if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
                            }
                            let _ = settings.SetAreDefaultContextMenusEnabled(false);
                            let _ = settings.SetAreDevToolsEnabled(false);
                        }
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let min_to_tray = window
                    .try_state::<SharedCore>()
                    .and_then(|s| s.lock().ok().map(|m| m.minimize_to_tray))
                    .unwrap_or(true);
                if min_to_tray && window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ping_server,
            ping_url,
            ping_icmp,
            connect_vpn,
            disconnect_vpn,
            get_logs,
            set_system_proxy,
            fetch_subscription,
            read_clipboard,
            save_state,
            load_state,
            update_tray_menu,
            get_traffic_stats,
            clear_logs,
            set_autostart,
            list_running_processes,
            list_installed_apps,
            pick_exe_file,
            is_admin,
            is_core_running,
            set_kill_on_exit,
            set_kill_switch,
            set_log_limit,
            set_minimize_to_tray,
            send_notification,
            restart_as_admin,
            check_github_update,
            download_and_run_update,
            get_geo_cache_info,
            sync_geo_rulesets,
            clear_geo_cache,
            save_text_file,
            resolve_host_ips,
            clash_select_proxy,
            register_deeplink_protocol,
            take_pending_deep_link,
            get_zapret_status,
            download_zapret_bundle,
            update_zapret_ipset,
            start_zapret,
            stop_zapret,
            get_zapret_logs,
            clear_zapret_logs,
            read_zapret_list,
            write_zapret_list,
            read_zapret_targets,
            open_zapret_folder
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = set_system_proxy(false, 10808);
                if let Ok(mut mgr) = core_for_exit.lock() {
                    disable_kill_switch_handle(&mut mgr);
                    if mgr.kill_on_exit {
                        if let Some(mut child) = mgr.child.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                        if let Some(mut aux) = mgr.aux_child.take() {
                            let _ = aux.kill();
                            let _ = aux.wait();
                        }
                        if let Some(mut zapret) = mgr.zapret_child.take() {
                            let _ = zapret.kill();
                            let _ = zapret.wait();
                        }
                    }
                }
            }
        });
}
