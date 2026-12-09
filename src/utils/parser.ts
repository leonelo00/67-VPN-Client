export interface ServerNode {
  id: string;
  name: string;
  protocol: "VLESS" | "VMESS" | "TROJAN" | "HY2" | "SS";
  transport?: string;
  security?: string;
  address: string;
  port: number;
  ping?: number;
  favorite?: boolean;
  rawUri: string;
}

export interface SubscriptionGroup {
  id: string;
  name: string;
  url?: string;
  updatedAt: string;
  intervalHours?: number;
  trafficUsed?: string;
  trafficTotal?: string;
  trafficUsedBytes?: number;
  trafficTotalBytes?: number;
  expireAt?: number;
  supportUrl?: string;
  webPageUrl?: string;
  announce?: string;
  announceUrl?: string;
  themeColor?: string;
  servers: ServerNode[];
}

export interface SubscriptionFetchResult {
  body: string;
  userinfo?: string | null;
  profile_title?: string | null;
  update_interval?: number | null;
  web_page_url?: string | null;
  support_url?: string | null;
  announce?: string | null;
  announce_url?: string | null;
  theme_color?: string | null;
}

function decodeMetaValue(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase().startsWith("base64:")) {
    try {
      let b64 = trimmed.slice(7).trim().replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4 !== 0) b64 += "=";
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8").decode(bytes).trim() || undefined;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseUserInfoMeta(userinfo?: string | null) {
  if (!userinfo) return {};
  const map: Record<string, number> = {};
  userinfo.split(";").forEach((part) => {
    const [k, v] = part.trim().split("=");
    if (k && v) map[k.trim()] = Number(v.trim());
  });
  if (Object.keys(map).length === 0) return {};
  const used = (map.upload || 0) + (map.download || 0);
  const total = map.total || 0;
  const expireAt = map.expire && map.expire > 0 ? map.expire : undefined;
  const fmt = (b: number) =>
    b >= 1024 ** 3
      ? `${(b / 1024 ** 3).toFixed(1)} GB`
      : `${(b / 1024 ** 2).toFixed(0)} MB`;
  return {
    trafficUsed: fmt(used),
    trafficTotal: total > 0 ? fmt(total) : "∞",
    trafficUsedBytes: used,
    trafficTotalBytes: total > 0 ? total : undefined,
    expireAt,
  };
}

export function parseSubscriptionResponse(
  res: SubscriptionFetchResult,
  fallbackName?: string
): {
  servers: ServerNode[];
  meta: Partial<SubscriptionGroup>;
} {
  let decoded = res.body.trim();
  if (!decoded.includes("://")) {
    try {
      const bytes = Uint8Array.from(atob(decoded), (c) => c.charCodeAt(0));
      decoded = new TextDecoder("utf-8").decode(bytes);
    } catch {
      // keep as-is
    }
  }

  const lines = decoded.split(/\r?\n/);
  const bodyMeta: Record<string, string> = {};
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("#")) continue;
    const m = t.match(/^#\s*([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
    if (m) {
      bodyMeta[m[1].toLowerCase()] = m[2].trim();
    }
  }

  const servers = lines
    .map((l) => parseProxyUri(l.trim()))
    .filter((n): n is ServerNode => n !== null);

  const title =
    decodeMetaValue(res.profile_title) ||
    decodeMetaValue(bodyMeta["profile-title"]) ||
    fallbackName;
  const announce =
    decodeMetaValue(res.announce) || decodeMetaValue(bodyMeta["announce"]);
  const announceUrl =
    res.announce_url?.trim() || bodyMeta["announce-url"] || undefined;
  const webPageUrl =
    res.web_page_url?.trim() || bodyMeta["profile-web-page-url"] || undefined;
  const supportUrl =
    res.support_url?.trim() || bodyMeta["support-url"] || undefined;
  const intervalHours =
    res.update_interval ||
    (bodyMeta["profile-update-interval"]
      ? Number(bodyMeta["profile-update-interval"]) || undefined
      : undefined);
  const themeColor = res.theme_color?.trim() || bodyMeta["profile-color"] || undefined;

  const userInfo = parseUserInfoMeta(res.userinfo);

  return {
    servers,
    meta: {
      ...(title ? { name: title } : {}),
      ...(intervalHours ? { intervalHours } : {}),
      ...(webPageUrl ? { webPageUrl } : {}),
      ...(supportUrl ? { supportUrl } : {}),
      ...(announce ? { announce } : {}),
      ...(announceUrl ? { announceUrl } : {}),
      ...(themeColor ? { themeColor } : {}),
      ...userInfo,
    },
  };
}

export function parseProxyUri(uri: string): ServerNode | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith("vless://")) {
      const url = new URL(trimmed);
      const name = decodeURIComponent(url.hash.replace(/^#/, "")) || url.hostname;
      const security = url.searchParams.get("security")?.toUpperCase() || undefined;
      const rawType = url.searchParams.get("type")?.toUpperCase();
      const transport = rawType && rawType !== "TCP" ? rawType : undefined;
      return {
        id: crypto.randomUUID(),
        name,
        protocol: "VLESS",
        transport,
        security: security === "NONE" ? undefined : security,
        address: url.hostname,
        port: Number(url.port) || 443,
        rawUri: trimmed,
      };
    }

    if (trimmed.startsWith("trojan://")) {
      const url = new URL(trimmed);
      const name = decodeURIComponent(url.hash.replace(/^#/, "")) || url.hostname;
      return {
        id: crypto.randomUUID(),
        name,
        protocol: "TROJAN",
        security: "TLS",
        address: url.hostname,
        port: Number(url.port) || 443,
        rawUri: trimmed,
      };
    }

    if (trimmed.startsWith("hy2://") || trimmed.startsWith("hysteria2://")) {
      const normalized = trimmed.replace(/^hysteria2:\/\//, "hy2://");
      const url = new URL(normalized);
      const name = decodeURIComponent(url.hash.replace(/^#/, "")) || url.hostname;
      return {
        id: crypto.randomUUID(),
        name,
        protocol: "HY2",
        security: "QUIC",
        address: url.hostname,
        port: Number(url.port) || 443,
        rawUri: trimmed,
      };
    }

    if (trimmed.startsWith("vmess://")) {
      const b64 = trimmed.slice("vmess://".length);
      const json = JSON.parse(atob(b64));
      return {
        id: crypto.randomUUID(),
        name: json.ps || json.add || "VMess Server",
        protocol: "VMESS",
        security: json.tls ? "TLS" : undefined,
        address: json.add || "",
        port: Number(json.port) || 443,
        rawUri: trimmed,
      };
    }

    if (trimmed.startsWith("ss://")) {
      const url = new URL(trimmed);
      const name = decodeURIComponent(url.hash.replace(/^#/, "")) || url.hostname || "Shadowsocks";
      return {
        id: crypto.randomUUID(),
        name,
        protocol: "SS",
        address: url.hostname || "shadowsocks",
        port: Number(url.port) || 443,
        rawUri: trimmed,
      };
    }
  } catch {
    return null;
  }

  return null;
}
