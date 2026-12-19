import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Shield,
  Server,
  BarChart3,
  Terminal,
  Settings,
  Globe,
  Wifi,
  ArrowUp,
  ArrowDown,
  Clock,
  Activity,
  Minus,
  Square,
  X,
  Zap,
} from "lucide-react";
import { ServersPage } from "./components/ServersPage";
import { ZapretPage } from "./components/ZapretPage";
import { FlagText } from "./components/FlagText";
import { LogsPage } from "./components/LogsPage";
import { StatsPage, SpeedPoint } from "./components/StatsPage";
import {
  SettingsPage,
  AppSettings,
  defaultSettings,
} from "./components/SettingsPage";
import { SubscriptionGroup, ServerNode } from "./utils/parser";
import {
  buildCoreConfig,
  buildSingBoxTunBridgeConfig,
  GeoCacheInfo,
} from "./utils/configBuilder";
import { APP_VERSION } from "./version";
import { MarkdownText } from "./components/MarkdownText";
import logoImg from "./assets/logo.jpg";
import "./App.css";

type TabId = "home" | "servers" | "zapret" | "stats" | "logs" | "settings";
type ProxyMode = "tun" | "proxy";

export function App() {
  const isNotifyWindow =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("notify") === "1";

  if (isNotifyWindow) {
    return <NotifyPopup />;
  }

  return <MainApp />;
}

function NotifyPopup() {
  const params = new URLSearchParams(window.location.search);
  const [data, setData] = useState<{ title: string; body: string }>({
    title: params.get("title") || "67 VPN",
    body: params.get("body") || "",
  });

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    let timer: ReturnType<typeof setTimeout>;
    const hideLater = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        getCurrentWindow().hide().catch(() => {});
      }, 3600);
    };
    hideLater();
    const unlisten = listen<{ title: string; body: string }>("notify-data", (e) => {
      setData(e.payload);
      getCurrentWindow().show().catch(() => {});
      hideLater();
    });
    return () => {
      clearTimeout(timer);
      unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        padding: 12,
        background: "rgba(12, 16, 26, 0.92)",
        backdropFilter: "blur(20px)",
        border: "1px solid rgba(52, 211, 153, 0.35)",
        borderRadius: 14,
        display: "flex",
        alignItems: "center",
        gap: 12,
        color: "#f8fafc",
        boxSizing: "border-box",
        cursor: "pointer",
      }}
      onClick={() => getCurrentWindow().hide().catch(() => {})}
    >
      <div
        style={{
          width: 38,
          height: 38,
          borderRadius: 10,
          background: "rgba(52, 211, 153, 0.14)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Shield size={20} color="#34d399" />
      </div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 700, fontSize: 13.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {data.title}
        </div>
        <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {data.body}
        </div>
      </div>
    </div>
  );
}

function MainApp() {
  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<ProxyMode>("tun");
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const core = settings.core;
  const [seconds, setSeconds] = useState(0);
  const [speedUp, setSpeedUp] = useState(0);
  const [speedDown, setSpeedDown] = useState(0);
  const [maxUp, setMaxUp] = useState(0);
  const [maxDown, setMaxDown] = useState(0);
  const [sessionBytes, setSessionBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [speedHistory, setSpeedHistory] = useState<SpeedPoint[]>([]);
  const [groups, setGroups] = useState<SubscriptionGroup[]>([
    {
      id: "demo-sub",
      name: "Demo Подписка",
      updatedAt: "только что",
      trafficUsed: "4.8 TB",
      trafficTotal: "∞",
      servers: [
        {
          id: "demo-1",
          name: "🇫🇮 Finland #1",
          protocol: "VLESS",
          security: "REALITY",
          address: "fi.example.com",
          port: 443,
          ping: 31,
          rawUri: "",
        },
        {
          id: "demo-2",
          name: "🇩🇪 Germany #2",
          protocol: "HY2",
          security: "QUIC",
          address: "de.example.com",
          port: 443,
          ping: 44,
          rawUri: "",
        },
      ],
    },
  ]);
  const [selectedServer, setSelectedServer] = useState<ServerNode>(
    groups[0]?.servers[0] || {
      id: "",
      name: "Сервер не выбран",
      protocol: "VLESS",
      address: "",
      port: 443,
      rawUri: "",
    }
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [updateModal, setUpdateModal] = useState<{
    version: string;
    url: string;
    changelog: string;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [serverDropdownOpen, setServerDropdownOpen] = useState(false);
  const [zapretRunning, setZapretRunning] = useState(false);
  const zapretAutoStartedRef = useRef(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };
  const notifyUser = (
    kind: "watchdog" | "sub" | "expire" | "killswitch" | "connect",
    title: string,
    body: string
  ) => {
    if (settings.notificationsEnabled === false) return;
    if (kind === "watchdog" && settings.notifyWatchdog === false) return;
    if (kind === "sub" && settings.notifySubUpdate === false) return;
    if (kind === "expire" && settings.notifySubExpire === false) return;
    if (kind === "killswitch" && settings.notifyKillSwitch === false) return;
    if (kind === "connect" && !settings.notifyConnect) return;
    invoke("send_notification", {
      title,
      body,
      style: settings.notificationStyle || "custom",
    }).catch(() => {});
  };
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!loaded || zapretAutoStartedRef.current) return;
    zapretAutoStartedRef.current = true;
    if (!settings.zapretAutoStart) return;
    (async () => {
      const elevated = await invoke<boolean>("is_admin").catch(() => false);
      if (!elevated) return;
      try {
        await invoke("start_zapret", {
          customDir: null,
          strategy: settings.zapretStrategy || "general.bat",
          gameFilter: settings.zapretGameFilter || "off",
          ipsetMode: settings.zapretIpsetMode || "loaded",
          youtubeWs: !!settings.zapretYoutubeWs,
        });
        setZapretRunning(true);
      } catch {
        // ignore autostart error
      }
    })();
  }, [loaded]);

  useEffect(() => {
    if (!zapretRunning) return;
    const id = setInterval(() => {
      invoke<{ running: boolean }>("get_zapret_status", { customDir: null })
        .then((s) => {
          if (!s.running) setZapretRunning(false);
        })
        .catch(() => {});
    }, 5000);
    return () => clearInterval(id);
  }, [zapretRunning]);

  useEffect(() => {
    invoke<string>("load_state")
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.groups) && parsed.groups.length > 0) {
            setGroups(parsed.groups);
          }
          if (parsed.selectedServer) setSelectedServer(parsed.selectedServer);
          if (parsed.mode) setMode(parsed.mode);
          if (parsed.settings) {
            const merged = { ...defaultSettings, ...parsed.settings };
            setSettings(structuredClone(merged));
            invoke("set_log_limit", { limit: merged.logLimit || 2000 }).catch(() => {});
            invoke("set_minimize_to_tray", { enable: merged.minimizeToTray !== false }).catch(() => {});
            invoke("set_kill_on_exit", { enable: merged.killChildrenOnExit !== false }).catch(() => {});
            if (merged.startMinimized) {
              getCurrentWindow().hide().catch(() => {});
            } else {
              getCurrentWindow().show().catch(() => {});
            }
            invoke<{
              has_update: boolean;
              latest_version: string;
              url: string;
              changelog: string;
              is_prerelease: boolean;
            }>("check_github_update", {
              repo: "leonelo00/67-VPN-Client",
              currentVersion: APP_VERSION,
              includePrerelease: !!merged.includePrerelease,
            })
              .then((res) => {
                if (res.has_update && res.url) {
                  setUpdateModal({
                    version: res.latest_version,
                    url: res.url,
                    changelog: res.changelog,
                  });
                }
              })
              .catch(() => {});
          } else {
            getCurrentWindow().show().catch(() => {});
            invoke<{
              has_update: boolean;
              latest_version: string;
              url: string;
              changelog: string;
              is_prerelease: boolean;
            }>("check_github_update", {
              repo: "leonelo00/67-VPN-Client",
              currentVersion: APP_VERSION,
              includePrerelease: false,
            })
              .then((res) => {
                if (res.has_update && res.url) {
                  setUpdateModal({
                    version: res.latest_version,
                    url: res.url,
                    changelog: res.changelog,
                  });
                }
              })
              .catch(() => {});
          }
          if (typeof parsed.totalBytes === "number") setTotalBytes(parsed.totalBytes);
        }
      })
      .catch(() => {
        getCurrentWindow().show().catch(() => {});
      })
      .finally(async () => {
        const running = await invoke<boolean>("is_core_running", {
          localPort: settings.localPort,
        }).catch(() => false);
        if (running) setConnected(true);
        setLoaded(true);
      });
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const payload = JSON.stringify({ groups, selectedServer, mode, settings, totalBytes });
    invoke("save_state", { data: payload }).catch(() => {});
  }, [groups, selectedServer, mode, settings, loaded]);

  useEffect(() => {
    if (!loaded) return;
    const allServers = groups.flatMap((g) =>
      g.servers.map((s) => ({ id: s.id, name: s.name }))
    );
    invoke("update_tray_menu", {
      connected,
      servers: allServers,
      selectedId: selectedServer.id,
    }).catch(() => {});
  }, [groups, selectedServer, connected, loaded]);

  const trayHandlerRef = useRef<(action: string) => void>(() => {});
  trayHandlerRef.current = (action: string) => {
    if (action === "toggle_connect") {
      handleToggleConnect();
    } else if (action === "reconnect") {
      if (connected) {
        disconnectServer().then(() => connectServer());
      }
    } else if (action.startsWith("srv:")) {
      const srvId = action.slice(4);
      const found = groups
        .flatMap((g) => g.servers)
        .find((s) => s.id === srvId);
      if (found) setSelectedServer(found);
    }
  };

  const pendingReconnectRef = useRef(false);
  useEffect(() => {
    if (!pendingReconnectRef.current) return;
    pendingReconnectRef.current = false;
    if (connected) {
      disconnectServer().then(() => connectServer());
    }
  }, [mode, settings]);

  const startupDoneRef = useRef(false);
  useEffect(() => {
    if (!loaded || startupDoneRef.current) return;
    startupDoneRef.current = true;
    if (settings.autoConnect && selectedServer.rawUri && !connected) {
      connectServer();
    }
    if (settings.subUpdateOnStart) {
      const withUrl = groups.filter((g) => g.url);
      if (withUrl.length > 0) {
        Promise.all(
          withUrl.map(async (g) => {
            try {
              const res = await invoke<import("./utils/parser").SubscriptionFetchResult>(
                "fetch_subscription",
                {
                  url: g.url,
                  userAgent: settings.subUserAgent || null,
                  sendHwid: !!settings.subSendHwid,
                }
              );
              const { parseSubscriptionResponse } = await import("./utils/parser");
              const { servers: parsed, meta } = parseSubscriptionResponse(res, g.name);
              if (parsed.length > 0) {
                return { ...g, ...meta, updatedAt: "только что", servers: parsed };
              }
            } catch {}
            return g;
          })
        ).then((updated) => {
          setGroups((prev) =>
            prev.map((g) => updated.find((u) => u.id === g.id) || g)
          );
          notifyUser("sub", "Подписки обновлены", `Обновлено групп: ${withUrl.length}`);
        });
      }
    }
  }, [loaded]);

  useEffect(() => {
    if (!loaded || settings.subAutoUpdate === false) return;
    const ms = Math.max(1, settings.subUpdateHours || 6) * 3600 * 1000;
    const id = setInterval(async () => {
      const withUrl = groups.filter((g) => g.url);
      for (const g of withUrl) {
        try {
          const res = await invoke<import("./utils/parser").SubscriptionFetchResult>(
            "fetch_subscription",
            {
              url: g.url,
              userAgent: settings.subUserAgent || null,
              sendHwid: !!settings.subSendHwid,
            }
          );
          const { parseSubscriptionResponse } = await import("./utils/parser");
          const { servers: parsed, meta } = parseSubscriptionResponse(res, g.name);
          if (parsed.length > 0) {
            setGroups((prev) =>
              prev.map((x) => {
                if (x.id !== g.id) return x;
                const favIds = new Set(x.servers.filter((s) => s.favorite).map((s) => s.id));
                const favUris = new Set(
                  x.servers.filter((s) => s.favorite && s.rawUri).map((s) => s.rawUri)
                );
                const mergedServers = parsed.map((s) =>
                  favIds.has(s.id) || (s.rawUri && favUris.has(s.rawUri))
                    ? { ...s, favorite: true }
                    : s
                );
                return { ...x, ...meta, updatedAt: "только что", servers: mergedServers };
              })
            );
          }
        } catch {}
      }
    }, ms);
    return () => clearInterval(id);
  }, [loaded, settings.subAutoUpdate, settings.subUpdateHours]);

  const handleDeepLinkRef = useRef<(uri: string) => void>(() => {});
  handleDeepLinkRef.current = async (rawUri: string) => {
    try {
      const url = new URL(rawUri);
      const action = (url.hostname || url.pathname.replace(/^\/+/, "")).toLowerCase();
      if (action === "sub" || action === "import" || action === "install-config") {
        const subUrl = url.searchParams.get("url");
        if (!subUrl) return;
        const customName = url.searchParams.get("name") || undefined;
        const res = await invoke<import("./utils/parser").SubscriptionFetchResult>(
          "fetch_subscription",
          {
            url: subUrl,
            userAgent: settings.subUserAgent || null,
            sendHwid: !!settings.subSendHwid,
          }
        );
        const { parseSubscriptionResponse } = await import("./utils/parser");
        const { servers: parsed, meta } = parseSubscriptionResponse(res, customName || "Подписка");
        if (parsed.length > 0) {
          setGroups((prev) => {
            const existing = prev.find((g) => g.url === subUrl);
            if (existing) {
              return prev.map((g) =>
                g.id === existing.id
                  ? { ...g, ...meta, updatedAt: "только что", servers: parsed }
                  : g
              );
            }
            return [
              ...prev,
              {
                id: crypto.randomUUID(),
                name: meta.name || customName || "Подписка",
                url: subUrl,
                updatedAt: "только что",
                ...meta,
                servers: parsed,
              },
            ];
          });
          setActiveTab("servers");
          showToast(`Подписка импортирована (${parsed.length} серверов)`);
          notifyUser("sub", "Подписка импортирована", `${meta.name || customName || "67 VPN"}`);
        }
      } else if (action === "add" || action === "server") {
        const link = url.searchParams.get("link") || url.searchParams.get("uri");
        if (!link) return;
        const { parseProxyUri } = await import("./utils/parser");
        const node = parseProxyUri(link);
        if (node) {
          setGroups((prev) => {
            const manual = prev.find((g) => g.id === "manual" || !g.url);
            if (manual) {
              return prev.map((g) =>
                g.id === manual.id ? { ...g, servers: [...g.servers, node] } : g
              );
            }
            return [
              ...prev,
              { id: "manual", name: "Мои серверы", updatedAt: "только что", servers: [node] },
            ];
          });
          setSelectedServer(node);
          setActiveTab("servers");
          showToast(`Добавлен сервер: ${node.name}`);
        }
      } else if (action === "routing") {
        const data = url.searchParams.get("data");
        if (!data) return;
        const { importRoutingProfile } = await import("./utils/routingProfiles");
        const profile = importRoutingProfile(data);
        setSettings((prev) => ({
          ...prev,
          routingProfiles: [...(prev.routingProfiles || []), profile],
          activeProfileId: profile.id,
        }));
        setActiveTab("settings");
        showToast(`Импортирован профиль: ${profile.name}`);
      }
    } catch {
      showToast("Некорректная ссылка vpn67://");
    }
  };

  useEffect(() => {
    if (!loaded) return;
    invoke<string | null>("take_pending_deep_link")
      .then((uri) => {
        if (uri) handleDeepLinkRef.current(uri);
      })
      .catch(() => {});
    const unlisten = listen<string>("deep-link", (event) => {
      handleDeepLinkRef.current(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [loaded]);

  useEffect(() => {
    const unlisten = listen<string>("tray-action", (event) => {
      trayHandlerRef.current(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (activeTab !== "logs") return;
    const fetchLogs = () => {
      invoke<string[]>("get_logs")
        .then(setLogs)
        .catch(() => {});
    };
    fetchLogs();
    const id = setInterval(fetchLogs, 1000);
    return () => clearInterval(id);
  }, [activeTab]);

  const activeCoreRef = useRef<"sing-box" | "xray">("sing-box");
  const healthFailCountRef = useRef(0);
  const isDisconnectingRef = useRef(false);

  const connectServer = async (overrideServer?: ServerNode) => {
    isDisconnectingRef.current = false;
    const targetServer = overrideServer || selectedServer;
    setConnectError(null);
    const isXhttp = targetServer.transport === "XHTTP";
    const chosenCore =
      core === "auto"
        ? isXhttp
          ? "xray"
          : mode === "tun" || targetServer.protocol === "HY2"
          ? "sing-box"
          : "xray"
        : core;

    if (settings.zapretStopOnVpn) {
      await invoke("stop_zapret").catch(() => {});
      setZapretRunning(false);
    }

    if (chosenCore === "sing-box" && isXhttp) {
      setConnectError(
        "sing-box не поддерживает транспорт XHTTP. Выберите режим «Прокси» (Xray-core)."
      );
      return;
    }

    try {
      if (mode === "tun" && connected) {
        await invoke("disconnect_vpn").catch(() => {});
      }
      const geoCache = await invoke<GeoCacheInfo>("get_geo_cache_info").catch(() => undefined);
      const rawServerIps =
        mode === "tun"
          ? await invoke<string[]>("resolve_host_ips", {
              host: targetServer.address,
            }).catch(() => [])
          : [];
      const serverIps = rawServerIps.filter(
        (ip) => !ip.startsWith("198.18.") && !ip.startsWith("198.19.")
      );
      const allServers = groups.flatMap((g) => g.servers);
      const configJson = buildCoreConfig(
        chosenCore,
        targetServer,
        mode,
        settings,
        geoCache,
        serverIps,
        allServers
      );
      const useTunBridge = chosenCore === "xray" && mode === "tun";
      await invoke("connect_vpn", {
        core: chosenCore,
        configJson,
        auxCore: useTunBridge ? "sing-box" : null,
        auxConfigJson: useTunBridge
          ? buildSingBoxTunBridgeConfig(settings, targetServer.address, geoCache, serverIps)
          : null,
        killOnExit: settings.killChildrenOnExit !== false,
      });
      activeCoreRef.current = chosenCore;
      healthFailCountRef.current = 0;
      if (mode === "proxy") {
        const httpPort =
          chosenCore === "xray" ? settings.localPort + 1 : settings.localPort;
        await invoke("set_system_proxy", {
          enable: true,
          port: httpPort,
        }).catch(() => {});
      }
      if (settings.killSwitch) {
        await invoke("set_kill_switch", { enable: true }).catch(() => {});
        notifyUser("killswitch", "Kill Switch активен", "Трафик вне VPN заблокирован");
      }
      setConnected(true);
      showToast(`Подключено (${chosenCore})`);
      notifyUser("connect", "67 VPN подключён", `${targetServer.name} (${chosenCore})`);
    } catch (err) {
      const msg = String(err);
      if (
        mode === "tun" &&
        (msg.includes("Access is denied") || msg.includes("Отказано в доступе"))
      ) {
        setAdminModalOpen(true);
      } else {
        setConnectError(msg);
      }
      setConnected(false);
    }
  };

  const disconnectServer = async () => {
    isDisconnectingRef.current = true;
    setConnectError(null);
    await invoke("set_system_proxy", {
      enable: false,
      port: settings.localPort,
    }).catch(() => {});
    await invoke("disconnect_vpn").catch(() => {});
    if (settings.killSwitch) {
      await invoke("set_kill_switch", { enable: false }).catch(() => {});
    }
    setConnected(false);
    showToast("VPN отключён");
    notifyUser("connect", "67 VPN отключён", "Соединение остановлено");
  };

  const handleToggleConnect = async () => {
    if (connected) {
      await disconnectServer();
    } else {
      if (mode === "tun") {
        const elevated = await invoke<boolean>("is_admin").catch(() => true);
        if (!elevated) {
          setAdminModalOpen(true);
          return;
        }
      }
      await connectServer();
    }
  };

  const handleCheckConnection = async () => {
    try {
      const method = settings.pingMethod || "tcp";
      const timeoutMs = settings.pingTimeoutMs || 2000;
      const ms =
        (method === "http_head" || method === "http_get" || (connected && method === "tcp"))
          ? await invoke<number>("ping_url", {
              url: settings.pingUrl || "https://www.gstatic.com/generate_204",
              proxyPort: settings.localPort,
              timeoutMs,
              headOnly: method === "http_head",
            })
          : method === "icmp"
          ? await invoke<number>("ping_icmp", {
              address: selectedServer.address,
              timeoutMs,
            })
          : await invoke<number>("ping_server", {
              address: selectedServer.address,
              port: selectedServer.port,
              timeoutMs,
            });
      setSelectedServer((prev) => ({ ...prev, ping: ms }));
      setConnectError(null);
    } catch (err) {
      setConnectError(`Пинг не прошёл: ${err}`);
    }
  };

  const watchdogActionsRef = useRef({
    disconnectServer,
    connectServer,
    notifyUser,
    setSelectedServer,
  });
  watchdogActionsRef.current = {
    disconnectServer,
    connectServer,
    notifyUser,
    setSelectedServer,
  };
  const isRecoveringRef = useRef(false);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;

  useEffect(() => {
    if (!connected || !settings.watchdog) return;

    const triggerRecovery = async (reasonTitle: string, reasonBody: string) => {
      if (isDisconnectingRef.current || isRecoveringRef.current) return;
      isRecoveringRef.current = true;
      try {
        healthFailCountRef.current = 0;
        watchdogActionsRef.current.notifyUser("watchdog", reasonTitle, reasonBody);

        if (settings.autoFailover) {
          const all = groupsRef.current.flatMap((g) => g.servers);
          const candidates = all.filter(
            (s) => s.id !== selectedServer.id && s.rawUri && s.rawUri.includes("://")
          );
          if (candidates.length > 0) {
            candidates.sort((a, b) => (a.ping ?? 9999) - (b.ping ?? 9999));
            const next = candidates[0];
            watchdogActionsRef.current.setSelectedServer(next);
            if (
              settings.seamlessSwitch &&
              activeCoreRef.current === "sing-box" &&
              next.transport !== "XHTTP"
            ) {
              try {
                await invoke("clash_select_proxy", {
                  group: "proxy",
                  proxy: `node-${next.id}`,
                });
                showToast(`Failover: ${next.name}`);
                return;
              } catch {
                // fallback to full reconnect
              }
            }
            showToast(`Failover -> ${next.name}`);
            await watchdogActionsRef.current.disconnectServer();
            await watchdogActionsRef.current.connectServer(next);
            return;
          }
        }

        showToast("Сбой туннеля: переподключение...");
        await watchdogActionsRef.current.disconnectServer();
        await watchdogActionsRef.current.connectServer();
      } finally {
        isRecoveringRef.current = false;
      }
    };

    const crashId = setInterval(async () => {
      if (isDisconnectingRef.current) return;
      const running = await invoke<boolean>("is_core_running", {
        localPort: settings.localPort,
      }).catch(() => true);
      if (!running) {
        await triggerRecovery("Watchdog: сбой ядра", "Выполняется автопереподключение...");
      }
    }, 3000);

    const intervalSec = Math.max(
      1,
      Math.min(3600, Number(settings.watchdogHealthcheckIntervalSec) || 20)
    );
    let healthTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const scheduleHealth = (delayMs: number) => {
      if (cancelled) return;
      healthTimer = setTimeout(runHealthcheck, delayMs);
    };
    const runHealthcheck = async () => {
      if (cancelled || isDisconnectingRef.current) return;
      try {
        await invoke<number>("ping_url", {
          url: settings.pingUrl || "https://www.gstatic.com/generate_204",
          proxyPort: settings.localPort,
          timeoutMs: 5000,
          headOnly: true,
        });
        healthFailCountRef.current = 0;
        scheduleHealth(intervalSec * 1000);
      } catch {
        healthFailCountRef.current += 1;
        if (healthFailCountRef.current >= 3) {
          healthFailCountRef.current = 0;
          await triggerRecovery(
            "Watchdog: туннель не отвечает",
            "Переподключение или переключение узла..."
          );
          scheduleHealth(intervalSec * 1000);
        } else {
          scheduleHealth(3000);
        }
      }
    };
    if (settings.watchdogHealthcheck !== false) {
      scheduleHealth(intervalSec * 1000);
    }

    return () => {
      cancelled = true;
      clearInterval(crashId);
      if (healthTimer) clearTimeout(healthTimer);
    };
  }, [
    connected,
    settings.watchdog,
    settings.watchdogHealthcheck,
    settings.watchdogHealthcheckIntervalSec,
    settings.autoFailover,
    settings.seamlessSwitch,
    settings.localPort,
    settings.pingUrl,
    selectedServer.id,
  ]);

  useEffect(() => {
    if (!connected) {
      setSeconds(0);
      setSpeedUp(0);
      setSpeedDown(0);
      setMaxUp(0);
      setMaxDown(0);
      setSessionBytes(0);
      setSpeedHistory([]);
      return;
    }
    const timer = setInterval(() => {
      setSeconds((s) => s + 1);
      invoke<{ up: number; down: number }>("get_traffic_stats")
        .then((stats) => {
          setSpeedUp(stats.up);
          setSpeedDown(stats.down);
          setMaxUp((prev) => Math.max(prev, stats.up));
          setMaxDown((prev) => Math.max(prev, stats.down));
          setSessionBytes((prev) => prev + stats.up + stats.down);
          setTotalBytes((prev) => prev + stats.up + stats.down);
          setSpeedHistory((prev) => [...prev.slice(-59), stats]);
        })
        .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [connected]);

  const formatSpeed = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B/s`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB/s`;
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const formatTime = (totalSec: number) => {
    const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    const s = String(totalSec % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  };

  const navItems: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: "home", label: "Главная", icon: <Shield size={17} /> },
    { id: "servers", label: "Серверы", icon: <Server size={17} /> },
    {
      id: "zapret",
      label: "Zapret",
      icon: (
        <span style={{ position: "relative", display: "inline-flex" }}>
          <Zap size={17} />
          {zapretRunning && (
            <span
              style={{
                position: "absolute",
                top: -2,
                right: -3,
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: "#34d399",
              }}
            />
          )}
        </span>
      ),
    },
    { id: "stats", label: "Статистика", icon: <BarChart3 size={17} /> },
    { id: "logs", label: "Логи туннеля", icon: <Terminal size={17} /> },
    { id: "settings", label: "Настройки", icon: <Settings size={17} /> },
  ];

  const pingColor = (ms?: number) => {
    if (!ms) return "var(--text-muted)";
    if (ms < 80) return "#34d399";
    if (ms < 150) return "#fbbf24";
    return "#f87171";
  };

  const appWindow = getCurrentWindow();

  return (
    <div className="app-shell">
      <div className="titlebar" data-tauri-drag-region>
        <span className="titlebar-title" data-tauri-drag-region>
          67 VPN
        </span>
        <div className="titlebar-controls">
          <button
            className="titlebar-btn"
            onClick={() => appWindow.minimize()}
            title="Свернуть"
          >
            <Minus size={13} />
          </button>
          <button
            className="titlebar-btn"
            onClick={() => appWindow.toggleMaximize()}
            title="Развернуть"
          >
            <Square size={11} />
          </button>
          <button
            className="titlebar-btn close"
            onClick={() => appWindow.close()}
            title="Закрыть"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="app-body">
        <aside className="sidebar">
        <div className="brand">
          <img
            src={logoImg}
            alt="67 VPN"
            style={{ width: 34, height: 34, borderRadius: 10, objectFit: "cover" }}
          />
          <span className="brand-name">67 VPN</span>
        </div>

        <nav className="nav-list">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${activeTab === item.id ? "active" : ""}`}
              onClick={() => setActiveTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span>v{APP_VERSION}</span>
          <span>{connected ? (mode === "tun" ? "TUN" : "Proxy") : "Оффлайн"}</span>
        </div>
      </aside>

      <main className="main-content">
        {activeTab === "home" && (
          <div className="home-container">
            <div className="mode-toggle">
              <button
                className={`mode-btn ${mode === "tun" ? "active" : ""}`}
                onClick={() => {
                  if (mode === "tun") return;
                  if (connected) pendingReconnectRef.current = true;
                  setMode("tun");
                }}
              >
                <Shield size={14} />
                TUN
              </button>
              <button
                className={`mode-btn ${mode === "proxy" ? "active" : ""}`}
                onClick={() => {
                  if (mode === "proxy") return;
                  if (connected) pendingReconnectRef.current = true;
                  setMode("proxy");
                }}
              >
                <Globe size={14} />
                Прокси
              </button>
            </div>

            <div className="connect-wrapper">
              <button
                className={`connect-btn ${connected ? "connected" : ""}`}
                onClick={handleToggleConnect}
                title={connected ? "Отключиться" : "Подключиться"}
              >
                <Shield size={52} />
              </button>

              <div className={`status-text ${connected ? "connected" : ""}`}>
                {connected ? "Подключено" : "Отключено"}
              </div>

              <div className="session-meta">
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <Clock size={13} />
                  {formatTime(seconds)}
                </span>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <Activity size={13} />
                  {formatBytes(sessionBytes)}
                </span>
              </div>

              <button className="check-btn" onClick={handleCheckConnection}>
                <Wifi size={13} />
                Проверить соединение
              </button>

              {connectError && (
                <div
                  style={{
                    fontSize: 12,
                    color: "#f87171",
                    textAlign: "center",
                    maxWidth: 340,
                  }}
                >
                  {connectError}
                </div>
              )}
            </div>

            <div style={{ width: "100%", position: "relative" }}>
              <div
                className="server-card"
                onClick={() => setServerDropdownOpen(!serverDropdownOpen)}
              >
                <div className="server-info">
                  <div>
                    <div className="server-name"><FlagText text={selectedServer.name} /></div>
                    {selectedServer.id && (
                      <div className="badges">
                        <span className="badge badge-vless">
                          {selectedServer.protocol}
                        </span>
                        {selectedServer.transport && (
                          <span
                            className="badge"
                            style={{
                              background: "rgba(255,255,255,0.08)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {selectedServer.transport}
                          </span>
                        )}
                        {selectedServer.security && (
                          <span className="badge badge-reality">
                            {selectedServer.security}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="server-ping" style={{ color: pingColor(selectedServer.ping) }}>
                  {selectedServer.ping ? `${selectedServer.ping} ms` : "—"}
                </div>
              </div>

              {serverDropdownOpen && (
                <div
                  className="group-card"
                  style={{
                    position: "absolute",
                    bottom: "calc(100% + 8px)",
                    left: 0,
                    right: 0,
                    maxHeight: 220,
                    overflowY: "auto",
                    zIndex: 30,
                    background: "rgba(12, 16, 26, 0.96)",
                    backdropFilter: "blur(28px)",
                    boxShadow: "0 16px 40px rgba(0, 0, 0, 0.65)",
                  }}
                >
                  {(
                    groups.find((g) =>
                      g.servers.some((s) => s.id === selectedServer.id)
                    )?.servers ||
                    groups[0]?.servers ||
                    []
                  ).map((srv) => (
                    <div
                      key={srv.id}
                      className={`server-row ${srv.id === selectedServer.id ? "selected" : ""}`}
                      onClick={() => {
                        setServerDropdownOpen(false);
                        setSelectedServer(srv);
                        if (connected) {
                          connectServer(srv);
                        }
                      }}
                    >
                      <div className="server-row-left">
                        <div className="server-row-name"><FlagText text={srv.name} /></div>
                        <div className="badges">
                          <span className="badge badge-vless">{srv.protocol}</span>
                          {srv.transport && (
                            <span
                              className="badge"
                              style={{
                                background: "rgba(255,255,255,0.08)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {srv.transport}
                            </span>
                          )}
                          {srv.security && (
                            <span className="badge badge-reality">{srv.security}</span>
                          )}
                        </div>
                      </div>
                      <span className="server-ping" style={{ color: pingColor(srv.ping) }}>
                        {srv.ping ? `${srv.ping} ms` : "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="speed-grid">
              <div className="speed-card">
                <span className="speed-label">
                  <ArrowUp size={13} /> Upload
                </span>
                <span className="speed-value">{formatSpeed(speedUp)}</span>
              </div>
              <div className="speed-card">
                <span className="speed-label">
                  <ArrowDown size={13} /> Download
                </span>
                <span className="speed-value">{formatSpeed(speedDown)}</span>
              </div>
            </div>
          </div>
        )}

        {activeTab === "settings" && (
          <SettingsPage
            onRequireAdmin={() => setAdminModalOpen(true)}
            settings={settings}
            onChange={(next) => {
              if (next.autoStart !== settings.autoStart) {
                invoke("set_autostart", { enable: next.autoStart }).catch(() => {});
              }
              if (next.minimizeToTray !== settings.minimizeToTray) {
                invoke("set_minimize_to_tray", { enable: next.minimizeToTray }).catch(() => {});
              }
              if (next.killChildrenOnExit !== settings.killChildrenOnExit) {
                invoke("set_kill_on_exit", { enable: next.killChildrenOnExit !== false }).catch(() => {});
              }
              const netKeys: (keyof AppSettings)[] = [
                "core", "localPort", "dnsServer", "customDns", "domesticDns",
                "fakeDns", "ipv6Mode", "sniffing", "routingMode", "activeProfileId",
                "routingProfiles", "perAppEnabled", "perAppMode", "perAppItems",
                "allowInsecure", "mux", "tunMtu", "tunStack", "allowLan",
              ];
              const needsReconnect =
                connected &&
                netKeys.some((k) => JSON.stringify(next[k]) !== JSON.stringify(settings[k]));
              if (needsReconnect) {
                pendingReconnectRef.current = true;
              }
              setSettings(next);
            }}
            onResetStats={() => setTotalBytes(0)}
            onExportBackup={() =>
              JSON.stringify({ groups, selectedServer, mode, settings, totalBytes }, null, 2)
            }
            onImportBackup={(json) => {
              try {
                const parsed = JSON.parse(json);
                if (Array.isArray(parsed.groups)) setGroups(parsed.groups);
                if (parsed.selectedServer) setSelectedServer(parsed.selectedServer);
                if (parsed.mode) setMode(parsed.mode);
                if (parsed.settings) {
                  const merged = { ...defaultSettings, ...parsed.settings };
                  setSettings(structuredClone(merged));
                  invoke("set_log_limit", { limit: merged.logLimit || 2000 }).catch(() => {});
                  invoke("set_minimize_to_tray", { enable: merged.minimizeToTray !== false }).catch(() => {});
                  invoke("set_autostart", { enable: !!merged.autoStart }).catch(() => {});
                  invoke("set_kill_on_exit", { enable: merged.killChildrenOnExit !== false }).catch(() => {});
                }
                if (typeof parsed.totalBytes === "number") setTotalBytes(parsed.totalBytes);
                return true;
              } catch {
                return false;
              }
            }}
          />
        )}

        {activeTab === "servers" && (
          <ServersPage
            groups={groups}
            setGroups={setGroups}
            selectedServerId={selectedServer.id}
            userAgent={settings.subUserAgent}
            sendHwid={settings.subSendHwid}
            pingTimeoutMs={settings.pingTimeoutMs}
            pingMethod={settings.pingMethod}
            onNotify={notifyUser}
            onSelectServer={async (s) => {
              setSelectedServer(s);
              if (
                connected &&
                settings.seamlessSwitch &&
                activeCoreRef.current === "sing-box" &&
                s.transport !== "XHTTP"
              ) {
                try {
                  await invoke("clash_select_proxy", {
                    group: "proxy",
                    proxy: `node-${s.id}`,
                  });
                  showToast(`Переключено на ${s.name}`);
                } catch {
                  // fallback: user can reconnect manually
                }
              }
              setActiveTab("home");
            }}
          />
        )}

        {activeTab === "zapret" && (
          <ZapretPage
            settings={settings}
            onUpdateSettings={setSettings}
            onRequireAdmin={() => setAdminModalOpen(true)}
            onRunningChange={setZapretRunning}
            onToast={showToast}
          />
        )}

        {activeTab === "logs" && (
          <LogsPage
            logs={logs}
            onClear={() => {
              invoke("clear_logs").catch(() => {});
              setLogs([]);
            }}
          />
        )}

        {activeTab === "stats" && (
          <StatsPage
            connected={connected}
            core={
              selectedServer.transport === "XHTTP"
                ? "xray"
                : settings.core === "auto"
                ? mode === "tun"
                  ? "sing-box"
                  : "xray"
                : settings.core
            }
            seconds={seconds}
            speedUp={speedUp}
            speedDown={speedDown}
            maxUp={maxUp}
            maxDown={maxDown}
            sessionBytes={sessionBytes}
            totalBytes={totalBytes}
            history={speedHistory}
            formatTime={formatTime}
            formatSpeed={formatSpeed}
            formatBytes={formatBytes}
          />
        )}

        {activeTab !== "home" &&
          activeTab !== "settings" &&
          activeTab !== "servers" &&
          activeTab !== "zapret" &&
          activeTab !== "logs" &&
          activeTab !== "stats" && (
          <div className="page-container">
            <h2 className="page-title">
              {navItems.find((i) => i.id === activeTab)?.label}
            </h2>
            <div className="settings-card">
              <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>
                Раздел в разработке — обсудим его следующим шагом.
              </span>
            </div>
          </div>
        )}
      </main>
      </div>

      {adminModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 70,
          }}
        >
          <div
            style={{
              width: 390,
              background: "rgba(15, 23, 42, 0.96)",
              backdropFilter: "blur(24px)",
              border: "1px solid var(--glass-border-strong)",
              borderRadius: 16,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 14,
              boxShadow: "0 20px 50px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 16 }}>
              Требуются права администратора
            </div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.45 }}>
              Для работы режима TUN необходимо запустить 67 VPN с правами администратора.
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button className="check-btn" onClick={() => setAdminModalOpen(false)}>
                Отмена
              </button>
              <button
                className="primary-btn"
                onClick={() => {
                  invoke("restart_as_admin").catch(() => {});
                }}
              >
                Перезапустить от админа
              </button>
            </div>
          </div>
        </div>
      )}

      {updateModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 75,
          }}
        >
          <div
            style={{
              width: 440,
              maxHeight: "75vh",
              background: "rgba(15, 23, 42, 0.96)",
              backdropFilter: "blur(24px)",
              border: "1px solid var(--glass-border-strong)",
              borderRadius: 16,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxShadow: "0 20px 50px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 16 }}>
              Доступно обновление v{updateModal.version}
            </div>
            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: 10,
                borderRadius: 8,
                background: "rgba(0,0,0,0.28)",
                border: "1px solid var(--border-color)",
                fontSize: 12.5,
                color: "var(--text-secondary)",
                maxHeight: 200,
              }}
            >
              <MarkdownText text={updateModal.changelog} />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="check-btn" onClick={() => setUpdateModal(null)}>
                Позже
              </button>
              <button
                className="primary-btn"
                onClick={async () => {
                  const url = updateModal.url;
                  setUpdateModal(null);
                  try {
                    await invoke("download_and_run_update", { url });
                  } catch {
                    import("@tauri-apps/plugin-opener").then((m) => m.openUrl(url));
                  }
                }}
              >
                Обновить
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          style={{
            position: "fixed",
            bottom: 20,
            right: 20,
            padding: "10px 16px",
            borderRadius: 12,
            background: "rgba(15, 23, 42, 0.78)",
            backdropFilter: "blur(20px)",
            border: "1px solid var(--glass-border-strong)",
            boxShadow: "var(--glass-highlight), 0 12px 30px rgba(0,0,0,0.45)",
            color: "var(--text-primary)",
            fontSize: 13,
            fontWeight: 500,
            zIndex: 60,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
