import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  Zap,
  Play,
  Square,
  Download,
  RefreshCw,
  FolderOpen,
  Sparkles,
  AlertTriangle,
  Trash2,
  X,
  Settings,
  ChevronRight,
  ArrowLeft,
} from "lucide-react";
import { AppSettings } from "./SettingsPage";

export interface ZapretStatus {
  installed: boolean;
  running: boolean;
  dir: string;
  version: string | null;
  engine: string | null;
  incompatible_warning: string | null;
  active_strategy: string | null;
  strategies: string[];
  lists: string[];
}

interface ZapretPageProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onRequireAdmin: () => void;
  onRunningChange: (running: boolean) => void;
  onToast: (msg: string) => void;
}

interface AutoTestResult {
  strategy: string;
  ok: number;
  total: number;
}

export function ZapretPage({
  settings,
  onUpdateSettings,
  onRequireAdmin,
  onRunningChange,
  onToast,
}: ZapretPageProps) {
  const [view, setView] = useState<"main" | "settings">("main");
  const [status, setStatus] = useState<ZapretStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [updatingIpset, setUpdatingIpset] = useState(false);
  const [autoTesting, setAutoTesting] = useState(false);
  const [autoProgress, setAutoProgress] = useState("");
  const [testResults, setTestResults] = useState<AutoTestResult[]>([]);
  const [logs, setLogs] = useState<string[]>([]);

  const [selectedListFile, setSelectedListFile] = useState("list-general-user.txt");
  const [listContent, setListContent] = useState("");
  const [savingList, setSavingList] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);

  const cancelAutoRef = useRef(false);

  const pickZapretDraft = (s: AppSettings) => ({
    zapretStrategy: s.zapretStrategy || "general.bat",
    zapretGameFilter: (s.zapretGameFilter || "off") as "off" | "all" | "tcp" | "udp",
    zapretIpsetMode: (s.zapretIpsetMode || "loaded") as "loaded" | "none" | "any",
    zapretYoutubeWs: !!s.zapretYoutubeWs,
    zapretAutoStart: !!s.zapretAutoStart,
    zapretStopOnVpn: !!s.zapretStopOnVpn,
  });

  const [draft, setDraft] = useState(() => pickZapretDraft(settings));
  useEffect(() => {
    setDraft(pickZapretDraft(settings));
  }, [
    settings.zapretStrategy,
    settings.zapretGameFilter,
    settings.zapretIpsetMode,
    settings.zapretYoutubeWs,
    settings.zapretAutoStart,
    settings.zapretStopOnVpn,
  ]);

  const saved = pickZapretDraft(settings);
  const draftLabels: Record<keyof typeof draft, string> = {
    zapretStrategy: "Стратегия",
    zapretGameFilter: "Игровой фильтр",
    zapretIpsetMode: "Фильтр IP-адресов",
    zapretYoutubeWs: "Усиленный обход YouTube",
    zapretAutoStart: "Автозапуск при открытии клиента",
    zapretStopOnVpn: "Останавливать Zapret при подключении VPN",
  };
  const changedKeys = (Object.keys(draft) as (keyof typeof draft)[]).filter(
    (k) => draft[k] !== saved[k]
  );

  const strategy = draft.zapretStrategy;
  const gameFilter = draft.zapretGameFilter;
  const ipsetMode = draft.zapretIpsetMode;
  const youtubeWs = draft.zapretYoutubeWs;

  const refreshStatus = async () => {
    try {
      const s = await invoke<ZapretStatus>("get_zapret_status", { customDir: null });
      setStatus(s);
      onRunningChange(s.running);
      if (s.strategies.length > 0 && !s.strategies.includes(strategy)) {
        const fallback = s.strategies.includes("general.bat") ? "general.bat" : s.strategies[0];
        onUpdateSettings({ ...settings, zapretStrategy: fallback });
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refreshStatus();
    return () => {
      cancelAutoRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (view !== "settings") return;
    const loadLogs = async () => {
      const l = await invoke<string[]>("get_zapret_logs").catch(() => []);
      setLogs(l);
    };
    loadLogs();
    const id = setInterval(loadLogs, 1500);
    return () => clearInterval(id);
  }, [view]);

  useEffect(() => {
    if (view !== "settings" || !status?.installed) return;
    const target = status.lists.includes(selectedListFile)
      ? selectedListFile
      : status.lists[0] || "list-general-user.txt";
    setSelectedListFile(target);
    invoke<string>("read_zapret_list", { customDir: null, filename: target })
      .then(setListContent)
      .catch(() => setListContent(""));
  }, [view, status?.installed]);

  const updateField = <K extends keyof typeof draft>(key: K, val: (typeof draft)[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const startZapret = async (overrideOpts?: Partial<typeof draft>) => {
    const elevated = await invoke<boolean>("is_admin").catch(() => true);
    if (!elevated) {
      onRequireAdmin();
      return false;
    }
    const targetStrat = overrideOpts?.zapretStrategy ?? saved.zapretStrategy;
    const targetGameFilter = overrideOpts?.zapretGameFilter ?? saved.zapretGameFilter;
    const targetIpsetMode = overrideOpts?.zapretIpsetMode ?? saved.zapretIpsetMode;
    const targetYoutubeWs = overrideOpts?.zapretYoutubeWs ?? saved.zapretYoutubeWs;
    setBusy(true);
    try {
      await invoke("start_zapret", {
        customDir: null,
        strategy: targetStrat,
        gameFilter: targetGameFilter,
        ipsetMode: targetIpsetMode,
        youtubeWs: targetYoutubeWs,
      });
      await refreshStatus();
      onToast(`Zapret запущен (${targetStrat})`);
      return true;
    } catch (e) {
      onToast(`Ошибка запуска Zapret: ${e}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const stopZapret = async () => {
    setBusy(true);
    try {
      await invoke("stop_zapret");
      await refreshStatus();
      onToast("Zapret остановлен");
    } catch (e) {
      onToast(`Ошибка остановки: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    const wasRunning = !!status?.running;
    setDownloading(true);
    try {
      const ver = await invoke<string>("download_zapret_bundle", { customDir: null });
      onToast(`Сборка Flowseal ${ver} установлена`);
      await refreshStatus();
      if (wasRunning) {
        await startZapret();
      }
    } catch (e) {
      onToast(`Ошибка загрузки: ${e}`);
    } finally {
      setDownloading(false);
    }
  };

  const handleUpdateIpset = async () => {
    setUpdatingIpset(true);
    try {
      const count = await invoke<number>("update_zapret_ipset", { customDir: null });
      onToast(`IPSet обновлён (${count} записей)`);
    } catch (e) {
      onToast(`Ошибка обновления IPSet: ${e}`);
    } finally {
      setUpdatingIpset(false);
    }
  };

  const handleAutoSelect = async () => {
    if (!status?.strategies.length) return;
    const elevated = await invoke<boolean>("is_admin").catch(() => true);
    if (!elevated) {
      onRequireAdmin();
      return;
    }

    cancelAutoRef.current = false;
    setAutoTesting(true);
    setTestResults([]);

    const targets = await invoke<string[]>("read_zapret_targets", { customDir: null }).catch(() => [
      "https://discord.com/api/v10/gateway",
      "https://www.youtube.com/generate_204",
    ]);

    const results: AutoTestResult[] = [];

    for (let i = 0; i < status.strategies.length; i++) {
      if (cancelAutoRef.current) break;
      const strat = status.strategies[i];
      setAutoProgress(`Тест ${i + 1}/${status.strategies.length}: ${strat}`);
      try {
        await invoke("start_zapret", {
          customDir: null,
          strategy: strat,
          gameFilter: saved.zapretGameFilter,
          ipsetMode: saved.zapretIpsetMode,
          youtubeWs: saved.zapretYoutubeWs,
        });
        await new Promise((r) => setTimeout(r, 1100));
        if (cancelAutoRef.current) break;

        let ok = 0;
        await Promise.all(
          targets.map(async (url) => {
            try {
              await invoke<number>("ping_url", {
                url,
                proxyPort: null,
                timeoutMs: 3500,
                headOnly: true,
              });
              ok += 1;
            } catch {
              // ignore
            }
          })
        );
        results.push({ strategy: strat, ok, total: targets.length });
        setTestResults([...results]);
      } catch {
        results.push({ strategy: strat, ok: 0, total: targets.length });
        setTestResults([...results]);
      }
    }

    await invoke("stop_zapret").catch(() => {});
    await refreshStatus();

    const wasCancelled = cancelAutoRef.current;
    setAutoTesting(false);
    setAutoProgress("");

    if (wasCancelled) {
      onToast("Автоподбор отменён");
      return;
    }

    const sorted = [...results].sort((a, b) => b.ok - a.ok);
    const best = sorted[0];
    if (best && best.ok > 0) {
      updateField("zapretStrategy", best.strategy);
      onToast(`Лучшая стратегия: ${best.strategy} (${best.ok}/${best.total})`);
    } else {
      onToast("Автоподбор завершён: рабочие стратегии не найдены");
    }
  };

  const handleSelectListFile = async (filename: string) => {
    setSelectedListFile(filename);
    try {
      const content = await invoke<string>("read_zapret_list", {
        customDir: null,
        filename,
      });
      setListContent(content);
    } catch {
      setListContent("");
    }
  };

  const handleSaveList = async () => {
    setSavingList(true);
    try {
      await invoke("write_zapret_list", {
        customDir: null,
        filename: selectedListFile,
        content: listContent,
      });
      onToast(`Список ${selectedListFile} сохранён`);
      if (status?.running) {
        await startZapret();
      }
    } catch (e) {
      onToast(`Ошибка сохранения: ${e}`);
    } finally {
      setSavingList(false);
    }
  };

  const btnStyle = (disabled?: boolean) => ({
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? "not-allowed" : "pointer",
  });

  const formatDiffVal = (v: unknown): string => {
    if (v === true) return "Вкл";
    if (v === false) return "Выкл";
    if (v === "off") return "Выкл";
    if (v === "all") return "Всё";
    if (v === "tcp") return "TCP";
    if (v === "udp") return "UDP";
    if (v === "loaded") return "Loaded";
    if (v === "none") return "None";
    if (v === "any") return "Any";
    if (v === "" || v === undefined || v === null) return "Пусто";
    if (typeof v === "object") return "[изменено]";
    return String(v);
  };

  const floatingBar =
    changedKeys.length > 0
      ? createPortal(
          <>
            <div
              style={{
                position: "fixed",
                bottom: 20,
                left: "calc(50% + 110px)",
                transform: "translateX(-50%)",
                padding: "10px 16px",
                borderRadius: 14,
                background: "rgba(15, 23, 42, 0.94)",
                backdropFilter: "blur(20px)",
                border: "1px solid var(--glass-border-strong)",
                boxShadow: "0 12px 32px rgba(0,0,0,0.55)",
                display: "flex",
                alignItems: "center",
                gap: 12,
                zIndex: 65,
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>Настройки изменены</span>
              <button className="check-btn" onClick={() => setDiffOpen(true)}>
                Подробнее
              </button>
              <button
                className="check-btn"
                onClick={() => {
                  setDraft(pickZapretDraft(settings));
                  setDiffOpen(false);
                }}
              >
                Отмена
              </button>
              <button
                className="primary-btn"
                onClick={async () => {
                  onUpdateSettings({ ...settings, ...draft });
                  setDiffOpen(false);
                  if (status?.running) {
                    await startZapret(draft);
                  } else {
                    onToast("Настройки Zapret сохранены");
                  }
                }}
              >
                Применить
              </button>
            </div>
            {diffOpen && (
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
                    width: 460,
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
                  <div style={{ fontWeight: 700, fontSize: 16 }}>Изменённые настройки</div>
                  <div
                    style={{
                      flex: 1,
                      overflowY: "auto",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      fontSize: 12.5,
                    }}
                  >
                    {changedKeys.map((k) => (
                      <div
                        key={k}
                        style={{
                          padding: "8px 10px",
                          borderRadius: 8,
                          background: "rgba(255,255,255,0.04)",
                          border: "1px solid var(--border-color)",
                        }}
                      >
                        <div style={{ fontWeight: 600, color: "var(--accent)" }}>
                          {draftLabels[k]}
                        </div>
                        <div style={{ color: "var(--text-muted)", marginTop: 2 }}>
                          {formatDiffVal(saved[k])} → {formatDiffVal(draft[k])}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                    <button className="check-btn" onClick={() => setDiffOpen(false)}>
                      Закрыть
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>,
          document.body
        )
      : null;

  if (view === "settings") {
    return (
      <div
        className="page-container"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 14,
          paddingBottom: changedKeys.length > 0 ? 76 : undefined,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button
            className="core-btn"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
            onClick={() => setView("main")}
          >
            <ArrowLeft size={15} />
            Назад
          </button>
          <h1 className="page-title" style={{ margin: 0 }}>
            Настройки Zapret
          </h1>
        </div>

        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", marginTop: 4 }}>
          Основные
        </div>

        <div className="settings-card">
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Игровой фильтр</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Расширенный обход блокировок для онлайн-игр на портах 1024-65535 (TCP/UDP)
            </div>
          </div>
          <div className="core-selector">
            {(
              [
                ["off", "Выкл"],
                ["all", "Всё"],
                ["tcp", "TCP"],
                ["udp", "UDP"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                className={`core-btn ${gameFilter === val ? "active" : ""}`}
                onClick={() => updateField("zapretGameFilter", val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-card">
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Фильтр IP-адресов</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Какие IP обрабатывать: Loaded (из списка ipset-all.txt), None (выключен), Any (все адреса)
            </div>
          </div>
          <div className="core-selector">
            {(
              [
                ["loaded", "Loaded"],
                ["none", "None"],
                ["any", "Any"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                className={`core-btn ${ipsetMode === val ? "active" : ""}`}
                onClick={() => updateField("zapretIpsetMode", val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-card">
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Усиленный обход YouTube</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Отдельный профиль обхода для видео и веб-сокетов YouTube из Flowseal 2.0
            </div>
          </div>
          <button
            className={`core-btn ${youtubeWs ? "active" : ""}`}
            style={{ minWidth: 64 }}
            onClick={() => updateField("zapretYoutubeWs", !youtubeWs)}
          >
            {youtubeWs ? "Вкл" : "Выкл"}
          </button>
        </div>

        <div className="settings-card">
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Автозапуск при открытии клиента</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Автоматически запускать Zapret при старте 67 VPN (нужны права администратора)
            </div>
          </div>
          <button
            className={`core-btn ${draft.zapretAutoStart ? "active" : ""}`}
            style={{ minWidth: 64 }}
            onClick={() => updateField("zapretAutoStart", !draft.zapretAutoStart)}
          >
            {draft.zapretAutoStart ? "Вкл" : "Выкл"}
          </button>
        </div>

        <div className="settings-card">
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Останавливать Zapret при подключении VPN</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Автоматически выключать Zapret при старте VPN. Если выключено, они работают вместе
            </div>
          </div>
          <button
            className={`core-btn ${draft.zapretStopOnVpn ? "active" : ""}`}
            style={{ minWidth: 64 }}
            onClick={() => updateField("zapretStopOnVpn", !draft.zapretStopOnVpn)}
          >
            {draft.zapretStopOnVpn ? "Вкл" : "Выкл"}
          </button>
        </div>

        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", marginTop: 4 }}>
          Списки доменов и IP
        </div>

        <div className="settings-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <select
              className="search-input"
              style={{ flex: 1, padding: "6px 10px" }}
              value={selectedListFile}
              disabled={!status?.installed}
              onChange={(e) => handleSelectListFile(e.target.value)}
            >
              {(status?.lists.length
                ? status.lists
                : ["list-general-user.txt", "list-exclude-user.txt", "ipset-exclude-user.txt"]
              ).map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
            <button
              className="core-btn active"
              style={btnStyle(!status?.installed || savingList)}
              disabled={!status?.installed || savingList}
              onClick={handleSaveList}
            >
              {savingList ? "Сохранение..." : "Сохранить"}
            </button>
          </div>
          <textarea
            className="search-input"
            disabled={!status?.installed}
            style={{
              width: "100%",
              height: 180,
              padding: 10,
              fontFamily: "monospace",
              fontSize: 12,
              resize: "vertical",
              boxSizing: "border-box",
            }}
            value={listContent}
            onChange={(e) => setListContent(e.target.value)}
          />
        </div>

        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", marginTop: 4 }}>
          Сборка Flowseal
        </div>

        <div className="settings-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Версия: {status?.version || "не установлена"}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              className="core-btn"
              style={{ display: "flex", alignItems: "center", gap: 6, ...btnStyle(downloading) }}
              onClick={handleDownload}
              disabled={downloading}
            >
              <Download size={14} />
              {downloading ? "Обновление..." : "Обновить сборку"}
            </button>
            <button
              className="core-btn"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                ...btnStyle(updatingIpset || !status?.installed),
              }}
              onClick={handleUpdateIpset}
              disabled={updatingIpset || !status?.installed}
            >
              <RefreshCw size={14} />
              {updatingIpset ? "Обновление..." : "Обновить IPSet"}
            </button>
            <button
              className="core-btn"
              style={{ display: "flex", alignItems: "center", gap: 6 }}
              onClick={() => invoke("open_zapret_folder", { customDir: null }).catch(() => {})}
            >
              <FolderOpen size={14} />
              Открыть папку
            </button>
          </div>
        </div>

        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", marginTop: 4 }}>
          Логи
        </div>

        <div className="settings-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
              Последние сообщения процесса
            </span>
            <button
              className="core-btn"
              style={{ padding: "4px 8px", fontSize: 11.5 }}
              onClick={() => invoke("clear_zapret_logs").then(() => setLogs([])).catch(() => {})}
            >
              <Trash2 size={12} />
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              maxHeight: 180,
              overflowY: "auto",
              fontSize: 11.5,
              lineHeight: 1.45,
              background: "rgba(0,0,0,0.3)",
              padding: 10,
              borderRadius: 8,
              color: "#cbd5e1",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {logs.length ? logs.join("\n") : "Логов пока нет"}
          </pre>
        </div>
        {floatingBar}
      </div>
    );
  }

  return (
    <div
      className="page-container"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 14,
        paddingBottom: changedKeys.length > 0 ? 76 : undefined,
      }}
    >
      <div className="page-header">
        <div>
          <h1 className="page-title" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Zap size={22} color="#34d399" />
            Zapret
          </h1>
          <div className="page-subtitle">
            Автономный обход DPI на базе Flowseal 2.0+
          </div>
        </div>
      </div>

      {status?.incompatible_warning && (
        <div
          className="settings-card"
          style={{
            borderColor: "rgba(245, 158, 11, 0.45)",
            background: "rgba(245, 158, 11, 0.08)",
            gap: 12,
          }}
        >
          <AlertTriangle size={20} color="#f59e0b" style={{ flexShrink: 0 }} />
          <div style={{ fontSize: 12.5, color: "#fcd34d", flex: 1 }}>
            {status.incompatible_warning}
          </div>
          <button className="core-btn" onClick={handleDownload} disabled={downloading}>
            Обновить до 2.0+
          </button>
        </div>
      )}

      {/* Панель статуса и запуска */}
      <div
        className="settings-card"
        style={{
          justifyContent: "space-between",
          alignItems: "center",
          borderColor: status?.running ? "rgba(52, 211, 153, 0.4)" : undefined,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                background: status?.running ? "#34d399" : status?.installed ? "#64748b" : "#f59e0b",
              }}
            />
            <span style={{ fontWeight: 700, fontSize: 15 }}>
              {status?.running
                ? "Активен"
                : status?.installed
                ? "Остановлен"
                : "Сборка не установлена"}
            </span>
            {status?.version && (
              <span className="badge badge-vless" style={{ fontSize: 11 }}>
                Flowseal {status.version}
              </span>
            )}
            {status?.engine && (
              <span className="badge" style={{ fontSize: 11 }}>
                {status.engine}
              </span>
            )}
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
            {status?.running
              ? `Активная стратегия: ${status.active_strategy || strategy}`
              : status?.installed
              ? `Выбранная стратегия: ${strategy}`
              : "Нажмите «Скачать сборку Flowseal» для установки"}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {!status?.installed ? (
            <button
              className="core-btn active"
              style={{ display: "flex", alignItems: "center", gap: 6, ...btnStyle(downloading) }}
              onClick={handleDownload}
              disabled={downloading}
            >
              <Download size={15} />
              {downloading ? "Загрузка..." : "Скачать сборку Flowseal"}
            </button>
          ) : status.running ? (
            <button
              className="core-btn"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                borderColor: "rgba(239, 68, 68, 0.45)",
                color: "#fca5a5",
                ...btnStyle(busy || autoTesting),
              }}
              onClick={stopZapret}
              disabled={busy || autoTesting}
            >
              <Square size={14} />
              Остановить
            </button>
          ) : (
            <button
              className="core-btn active"
              style={{ display: "flex", alignItems: "center", gap: 6, ...btnStyle(busy || autoTesting) }}
              onClick={() => startZapret()}
              disabled={busy || autoTesting}
            >
              <Play size={14} />
              Запустить
            </button>
          )}
        </div>
      </div>

      {/* Стратегии */}
      <div className="settings-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Стратегия</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Дефолтные стратегии сборки Flowseal
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <select
              className="search-input"
              style={{ width: 220, padding: "6px 10px", ...btnStyle(!status?.strategies.length || autoTesting) }}
              value={strategy}
              disabled={!status?.strategies.length || autoTesting}
              onChange={(e) => updateField("zapretStrategy", e.target.value)}
            >
              {(status?.strategies.length ? status.strategies : [strategy]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            {autoTesting ? (
              <button
                className="core-btn"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  borderColor: "rgba(239, 68, 68, 0.45)",
                  color: "#fca5a5",
                }}
                onClick={() => {
                  cancelAutoRef.current = true;
                }}
              >
                <X size={14} />
                Отмена
              </button>
            ) : (
              <button
                className="core-btn"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  ...btnStyle(!status?.installed || busy),
                }}
                onClick={handleAutoSelect}
                disabled={!status?.installed || busy}
              >
                <Sparkles size={14} />
                Автоподбор
              </button>
            )}
          </div>
        </div>

        {autoTesting && <div style={{ fontSize: 12, color: "var(--accent)" }}>{autoProgress}</div>}

        {testResults.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
            {testResults.map((r) => (
              <button
                key={r.strategy}
                className="core-btn"
                style={{
                  fontSize: 11.5,
                  padding: "4px 8px",
                  borderColor:
                    r.ok === r.total
                      ? "rgba(52, 211, 153, 0.5)"
                      : r.ok > 0
                      ? "rgba(245, 158, 11, 0.4)"
                      : "rgba(255,255,255,0.08)",
                }}
                onClick={() => updateField("zapretStrategy", r.strategy)}
              >
                {r.strategy}: {r.ok}/{r.total}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Широкая кнопка Настройки */}
      <div
        className="settings-card"
        style={{ cursor: "pointer", justifyContent: "space-between", alignItems: "center" }}
        onClick={() => setView("settings")}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Settings size={18} color="var(--text-muted)" />
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Настройки</div>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Game Filter, IPSet, YouTube WS, списки, обновления и логи
            </div>
          </div>
        </div>
        <ChevronRight size={18} color="var(--text-muted)" />
      </div>
      {floatingBar}
    </div>
  );
}
