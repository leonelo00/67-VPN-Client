import { ServerNode, decodeBase64Utf8 } from "./parser";
import { AppSettings } from "../components/SettingsPage";

export interface GeoCacheInfo {
  dir: string;
  tags: string[];
  total_bytes?: number;
}

export function buildCoreConfig(
  core: "sing-box" | "xray",
  server: ServerNode,
  mode: "tun" | "proxy",
  settings: AppSettings,
  geoCache?: GeoCacheInfo,
  serverIps?: string[],
  allServers?: ServerNode[]
): string {
  if (server.rawUri?.startsWith("raw-json://")) {
    return server.rawUri.slice("raw-json://".length);
  }
  if (!server.rawUri || !server.rawUri.includes("://")) {
    throw new Error(
      "Нельзя подключиться к демо-серверу. Добавьте реальный сервер или подписку."
    );
  }
  if (core === "sing-box") {
    return buildSingBoxConfig(server, mode, settings, geoCache, serverIps, allServers);
  }
  return buildXrayConfig(server, settings, mode);
}

function pushParsedRuleGroup(
  routeRules: Record<string, unknown>[],
  ruleSets: Map<string, Record<string, unknown>>,
  rules: string[],
  outboundTag: string,
  geoCache?: GeoCacheInfo
) {
  const ipCidrs: string[] = [];
  const domainSuffixes: string[] = [];
  const domainExact: string[] = [];
  const domainKeywords: string[] = [];
  const domainRegexes: string[] = [];
  const matchedRuleSets: string[] = [];
  let hasPrivate = false;

  for (const raw of rules) {
    const item = raw.trim();
    if (!item) continue;

    if (item === "geoip:private" || item === "geosite:private") {
      hasPrivate = true;
      continue;
    }
    if (item.startsWith("geosite:")) {
      const name = item.slice(8).trim().toLowerCase();
      // Skip categories that do not exist in SagerNet/sing-geosite (avoid 404 FATAL)
      if (name && name !== "win-spy" && name !== "whitelist") {
        const tag = `geosite-${name}`;
        if (geoCache?.tags.includes(tag)) {
          ruleSets.set(tag, {
            tag,
            type: "local",
            format: "binary",
            path: `${geoCache.dir}\\${tag}.srs`,
          });
        } else {
          ruleSets.set(tag, {
            tag,
            url: `https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-${name}.srs`,
          });
        }
        matchedRuleSets.push(tag);
      }
      continue;
    }
    if (item.startsWith("geoip:")) {
      const name = item.slice(6).trim().toLowerCase();
      if (name) {
        const tag = `geoip-${name}`;
        if (geoCache?.tags.includes(tag)) {
          ruleSets.set(tag, {
            tag,
            type: "local",
            format: "binary",
            path: `${geoCache.dir}\\${tag}.srs`,
          });
        } else {
          ruleSets.set(tag, {
            tag,
            url: `https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-${name}.srs`,
          });
        }
        matchedRuleSets.push(tag);
      }
      continue;
    }
    if (item.startsWith("full:")) {
      const val = item.slice(5).trim();
      if (val) domainExact.push(val);
      continue;
    }
    if (item.startsWith("keyword:")) {
      const val = item.slice(8).trim();
      if (val) domainKeywords.push(val);
      continue;
    }
    if (item.startsWith("regexp:")) {
      const val = item.slice(7).trim();
      if (val) domainRegexes.push(val);
      continue;
    }
    if (item.startsWith("domain:")) {
      const val = item.slice(7).trim();
      if (val) domainSuffixes.push(val);
      continue;
    }
    // IPv4 or IPv6 CIDR / IP
    if (/^\d+\.\d+\.\d+\.\d+(\/\d+)?$/.test(item) || /^[0-9a-fA-F:]+(\/\d+)?$/.test(item) && item.includes(":")) {
      ipCidrs.push(item);
      continue;
    }
    domainSuffixes.push(item);
  }

  if (hasPrivate) routeRules.push({ ip_is_private: true, outbound: outboundTag });
  if (ipCidrs.length > 0) routeRules.push({ ip_cidr: ipCidrs, outbound: outboundTag });
  if (domainExact.length > 0) routeRules.push({ domain: domainExact, outbound: outboundTag });
  if (domainSuffixes.length > 0) routeRules.push({ domain_suffix: domainSuffixes, outbound: outboundTag });
  if (domainKeywords.length > 0) routeRules.push({ domain_keyword: domainKeywords, outbound: outboundTag });
  if (domainRegexes.length > 0) routeRules.push({ domain_regex: domainRegexes, outbound: outboundTag });
  if (matchedRuleSets.length > 0) routeRules.push({ rule_set: matchedRuleSets, outbound: outboundTag });
}

function toHostCidrs(ips?: string[]): string[] {
  return (ips || [])
    .map((ip) => ip.trim())
    .filter(Boolean)
    .map((ip) => (ip.includes(":") ? `${ip}/128` : `${ip}/32`));
}

export function buildSingBoxTunBridgeConfig(
  settings: AppSettings,
  serverAddress: string,
  geoCache?: GeoCacheInfo,
  serverIps?: string[]
): string {
  const serverCidrs = toHostCidrs(serverIps);
  const dnsRemoteIp =
    settings.dnsServer === "system"
      ? "1.1.1.1"
      : settings.dnsServer === "adguard"
      ? "94.140.14.14"
      : settings.dnsServer;

  const routeRules: Record<string, unknown>[] = [
    ...(settings.sniffing !== false ? [{ action: "sniff" }] : []),
    { process_name: ["xray.exe", "67_VPN_Client.exe"], outbound: "direct" },
    ...(serverCidrs.length > 0 ? [{ ip_cidr: serverCidrs, outbound: "direct" }] : []),
  ];
  const ruleSets = new Map<string, Record<string, unknown>>();

  const activeProfile = settings.routingProfiles?.find(
    (p) => p.id === settings.activeProfileId
  );

  if (activeProfile) {
    if (activeProfile.bypassLan) {
      routeRules.push({ ip_is_private: true, outbound: "direct" });
    }
    const order = (activeProfile.ruleOrder || "block-proxy-direct").split("-") as (
      | "block"
      | "proxy"
      | "direct"
    )[];
    for (const kind of order) {
      if (kind === "direct") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.directRules, "direct", geoCache);
      if (kind === "proxy") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.proxyRules, "proxy", geoCache);
      if (kind === "block") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.blockRules, "block", geoCache);
    }
  } else if (settings.routingMode === "bypass_lan") {
    routeRules.push({ ip_is_private: true, outbound: "direct" });
  }

  if (settings.perAppEnabled) {
    const items = settings.perAppItems || [];
    const byName = items.filter((i) => i.matchBy === "name").map((i) => i.name);
    const byPath = items.filter((i) => i.matchBy === "path").map((i) => i.path);
    const outTag = settings.perAppMode === "bypass" ? "direct" : "proxy";
    if (byName.length > 0) routeRules.push({ process_name: byName, outbound: outTag });
    if (byPath.length > 0) routeRules.push({ process_path: byPath, outbound: outTag });
  }

  const finalOutbound =
    settings.perAppEnabled && settings.perAppMode === "proxy" ? "direct" : "proxy";

  const dnsLocal =
    settings.domesticDns && settings.domesticDns !== "system"
      ? { tag: "dns-local", type: "udp", server: settings.domesticDns }
      : { tag: "dns-local", type: "local" };

  const dnsStrategy =
    settings.ipv6Mode === "disable"
      ? "ipv4_only"
      : settings.ipv6Mode === "enable"
      ? "prefer_ipv6"
      : "prefer_ipv4";

  return JSON.stringify(
    {
      log: { level: settings.logLevel },
      experimental: {
        clash_api: {
          external_controller: "127.0.0.1:9090",
        },
        cache_file: {
          enabled: true,
          store_fakeip: true,
        },
      },
      dns: {
        servers: [
          { tag: "dns-remote", type: "udp", server: dnsRemoteIp, detour: "proxy" },
          dnsLocal,
          ...(settings.fakeDns
            ? [{ tag: "dns-fakeip", type: "fakeip", inet4_range: "198.18.0.0/15" }]
            : []),
        ],
        rules: [
          ...(serverAddress ? [{ domain: [serverAddress], server: "dns-local" }] : []),
          ...(settings.fakeDns ? [{ query_type: ["A", "AAAA"], server: "dns-fakeip" }] : []),
        ],
        strategy: dnsStrategy,
        final: "dns-remote",
      },
      inbounds: [
        {
          type: "tun",
          tag: "tun-in",
          interface_name: "67VPN",
          address: ["172.26.0.1/30"],
          mtu: Math.min(9000, Math.max(576, settings.tunMtu || 1500)),
          auto_route: true,
          strict_route: settings.strictRoute,
          stack: settings.tunStack,
          udp_timeout: "15s",
          ...(serverCidrs.length > 0 ? { route_exclude_address: serverCidrs } : {}),
        },
      ],
      outbounds: [
        {
          type: "socks",
          tag: "proxy",
          server: "127.0.0.1",
          server_port: settings.localPort,
        },
        { type: "direct", tag: "direct" },
        { type: "block", tag: "block" },
      ],
      route: {
        auto_detect_interface: true,
        default_domain_resolver: "dns-local",
        ...(ruleSets.size > 0
          ? {
              rule_set: Array.from(ruleSets.values()).map((rs) =>
                rs.type === "local"
                  ? {
                      tag: rs.tag,
                      type: "local",
                      format: "binary",
                      path: rs.path,
                    }
                  : {
                      tag: rs.tag,
                      type: "remote",
                      format: "binary",
                      url: rs.url,
                      download_detour: "proxy",
                    }
              ),
            }
          : {}),
        rules: routeRules,
        final: finalOutbound,
      },
    },
    null,
    2
  );
}



function buildSingBoxOutbound(
  server: ServerNode,
  settings: AppSettings,
  tag: string
): Record<string, unknown> | null {
  let outbound: Record<string, unknown> | null = null;

  try {
    if (server.rawUri.startsWith("vless://")) {
      const url = new URL(server.rawUri);
      const security = url.searchParams.get("security") || "none";
      const sni = url.searchParams.get("sni") || url.hostname;
      const fp = url.searchParams.get("fp") || "chrome";
      const pbk = url.searchParams.get("pbk") || "";
      const sid = url.searchParams.get("sid") || "";
      const flow = url.searchParams.get("flow") || "";
      const type = url.searchParams.get("type") || "tcp";

      outbound = {
        type: "vless",
        tag: "proxy",
        server: url.hostname,
        server_port: Number(url.port) || 443,
        uuid: decodeURIComponent(url.username),
        ...(flow ? { flow } : {}),
        ...(security !== "none"
          ? {
              tls: {
                enabled: true,
                server_name: sni,
                insecure: !!settings.allowInsecure,
                utls: { enabled: true, fingerprint: fp },
                ...(security === "reality"
                  ? {
                      reality: {
                        enabled: true,
                        public_key: pbk,
                        short_id: sid,
                      },
                    }
                  : {}),
              },
            }
          : {}),
        ...(type === "ws"
          ? {
              transport: {
                type: "ws",
                path: url.searchParams.get("path") || "/",
                ...(url.searchParams.get("host")
                  ? { headers: { Host: url.searchParams.get("host")! } }
                  : {}),
              },
            }
          : type === "grpc"
          ? {
              transport: {
                type: "grpc",
                service_name: url.searchParams.get("serviceName") || "",
              },
            }
          : type === "httpupgrade"
          ? {
              transport: {
                type: "httpupgrade",
                path: url.searchParams.get("path") || "/",
                ...(url.searchParams.get("host")
                  ? { host: url.searchParams.get("host")! }
                  : {}),
              },
            }
          : {}),
      };
    } else if (
      server.rawUri.startsWith("hy2://") ||
      server.rawUri.startsWith("hysteria2://")
    ) {
      const normalized = server.rawUri.replace(/^hysteria2:\/\//, "hy2://");
      const url = new URL(normalized);
      outbound = {
        type: "hysteria2",
        tag: "proxy",
        server: url.hostname,
        server_port: Number(url.port) || 443,
        password: decodeURIComponent(url.username),
        tls: {
          enabled: true,
          server_name: url.searchParams.get("sni") || url.hostname,
          insecure: url.searchParams.get("insecure") === "1",
        },
      };
    } else if (server.rawUri.startsWith("trojan://")) {
      const url = new URL(server.rawUri);
      const tType = url.searchParams.get("type") || "tcp";
      const tHost = url.searchParams.get("host") || "";
      const tPath = url.searchParams.get("path") || "/";
      outbound = {
        type: "trojan",
        tag: "proxy",
        server: url.hostname,
        server_port: Number(url.port) || 443,
        password: decodeURIComponent(url.username),
        tls: {
          enabled: true,
          server_name: url.searchParams.get("sni") || url.hostname,
          insecure: !!settings.allowInsecure || url.searchParams.get("allowInsecure") === "1",
        },
        ...(tType === "ws"
          ? {
              transport: {
                type: "ws",
                path: tPath,
                ...(tHost ? { headers: { Host: tHost } } : {}),
              },
            }
          : tType === "grpc"
          ? { transport: { type: "grpc", service_name: url.searchParams.get("serviceName") || "" } }
          : {}),
      };
    } else if (server.rawUri.startsWith("vmess://")) {
      const json = JSON.parse(decodeBase64Utf8(server.rawUri.slice("vmess://".length)));
      const vNet = json.net || "tcp";
      outbound = {
        type: "vmess",
        tag: "proxy",
        server: json.add,
        server_port: Number(json.port) || 443,
        uuid: json.id,
        alter_id: Number(json.aid) || 0,
        security: json.scy || "auto",
        ...(json.tls === "tls"
          ? {
              tls: {
                enabled: true,
                server_name: json.sni || json.host || json.add,
                insecure: !!settings.allowInsecure,
              },
            }
          : {}),
        ...(vNet === "ws"
          ? {
              transport: {
                type: "ws",
                path: json.path || "/",
                ...(json.host ? { headers: { Host: json.host } } : {}),
              },
            }
          : vNet === "grpc"
          ? { transport: { type: "grpc", service_name: json.path || "" } }
          : {}),
      };
    } else if (server.rawUri.startsWith("ss://")) {
      const url = new URL(server.rawUri);
      const userInfo = url.username.includes(":")
        ? decodeURIComponent(url.username)
        : decodeBase64Utf8(decodeURIComponent(url.username));
      const [method, password] = userInfo.split(":");
      outbound = {
        type: "shadowsocks",
        tag: "proxy",
        server: url.hostname,
        server_port: Number(url.port) || 443,
        method,
        password,
      };
    }
  } catch {
    // fallback to direct if demo node has empty rawUri
  }

  if (outbound && tag !== "proxy") {
    outbound.tag = tag;
  }
  return outbound;
}

function buildSingBoxConfig(
  server: ServerNode,
  mode: "tun" | "proxy",
  settings: AppSettings,
  geoCache?: GeoCacheInfo,
  serverIps?: string[],
  allServers?: ServerNode[]
): string {
  const serverCidrs = toHostCidrs(serverIps);
  const listenAddr = settings.allowLan ? "0.0.0.0" : "127.0.0.1";
  const inbounds: Record<string, unknown>[] = [
    {
      type: "mixed",
      tag: "mixed-in",
      listen: listenAddr,
      listen_port: settings.localPort,
    },
  ];

  if (mode === "tun") {
    inbounds.unshift({
      type: "tun",
      tag: "tun-in",
      interface_name: "67VPN",
      address: ["172.26.0.1/30"],
      mtu: settings.tunMtu,
      auto_route: true,
      strict_route: settings.strictRoute,
      stack: settings.tunStack,
      udp_timeout: "15s",
      ...(serverCidrs.length > 0 ? { route_exclude_address: serverCidrs } : {}),
    });
  }

  const outbound = buildSingBoxOutbound(server, settings, "proxy");

  if (!outbound) {
    throw new Error(`Протокол ${server.protocol} пока не поддерживается в sing-box`);
  }

  const dnsRemoteIp =
    settings.dnsServer === "system"
      ? "1.1.1.1"
      : settings.dnsServer === "adguard"
      ? "94.140.14.14"
      : settings.dnsServer === "custom"
      ? settings.customDns?.trim() || "1.1.1.1"
      : settings.dnsServer;

  const dnsServers: Record<string, unknown>[] = [
    { tag: "dns-remote", type: "udp", server: dnsRemoteIp, detour: "proxy" },
    settings.domesticDns && settings.domesticDns !== "system"
      ? { tag: "dns-local", type: "udp", server: settings.domesticDns }
      : { tag: "dns-local", type: "local" },
    ...(mode === "tun" && settings.fakeDns !== false
      ? [{ tag: "dns-fakeip", type: "fakeip", inet4_range: "198.18.0.0/15" }]
      : []),
  ];

  const routeRules: Record<string, unknown>[] = [
    ...(settings.sniffing !== false ? [{ action: "sniff" }] : []),
    ...(mode === "tun" ? [{ process_name: ["67_VPN_Client.exe"], outbound: "direct" }] : []),
    ...(mode === "tun" && serverCidrs.length > 0
      ? [{ ip_cidr: serverCidrs, outbound: "direct" }]
      : []),
  ];
  const ruleSets = new Map<string, Record<string, unknown>>();
  const activeProfile = settings.routingProfiles?.find(
    (p) => p.id === settings.activeProfileId
  );

  if (activeProfile) {
    if (activeProfile.bypassLan) {
      routeRules.push({ ip_is_private: true, outbound: "direct" });
    }
    const order = (activeProfile.ruleOrder || "block-proxy-direct").split("-") as (
      | "block"
      | "proxy"
      | "direct"
    )[];
    for (const kind of order) {
      if (kind === "direct") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.directRules, "direct", geoCache);
      if (kind === "proxy") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.proxyRules, "proxy", geoCache);
      if (kind === "block") pushParsedRuleGroup(routeRules, ruleSets, activeProfile.blockRules, "block", geoCache);
    }
  } else if (settings.routingMode === "bypass_lan") {
    routeRules.push({ ip_is_private: true, outbound: "direct" });
  }

  if (settings.perAppEnabled) {
    const items = settings.perAppItems || [];
    const byName = items.filter((i) => i.matchBy === "name").map((i) => i.name);
    const byPath = items.filter((i) => i.matchBy === "path").map((i) => i.path);
    const outTag = settings.perAppMode === "bypass" ? "direct" : "proxy";
    if (byName.length > 0) routeRules.push({ process_name: byName, outbound: outTag });
    if (byPath.length > 0) routeRules.push({ process_path: byPath, outbound: outTag });
  }

  const finalOutbounds: Record<string, unknown>[] = [];
  const serverDomains = new Set<string>();
  if (server.address) serverDomains.add(server.address);

  if (settings.seamlessSwitch && allServers && allServers.length > 1) {
    const selectorTags: string[] = [];
    for (const s of allServers) {
      if (!s.rawUri || !s.rawUri.includes("://") || s.rawUri.startsWith("raw-json://") || s.transport === "XHTTP") {
        continue;
      }
      const tag = `node-${s.id}`;
      const built = buildSingBoxOutbound(s, settings, tag);
      if (built) {
        finalOutbounds.push(built);
        selectorTags.push(tag);
        if (s.address) serverDomains.add(s.address);
      }
    }
    if (selectorTags.length > 0) {
      const defaultTag = selectorTags.includes(`node-${server.id}`)
        ? `node-${server.id}`
        : selectorTags[0];
      finalOutbounds.unshift({
        type: "selector",
        tag: "proxy",
        outbounds: selectorTags,
        default: defaultTag,
      });
    } else {
      finalOutbounds.push(outbound);
    }
  } else {
    finalOutbounds.push(outbound);
  }

  const dnsRules: Record<string, unknown>[] = [];
  if (serverDomains.size > 0) {
    dnsRules.push({ domain: Array.from(serverDomains), server: "dns-local" });
  }
  if (mode === "tun" && settings.fakeDns !== false) {
    dnsRules.push({ query_type: ["A", "AAAA"], server: "dns-fakeip" });
  }

  const dnsStrategy =
    settings.ipv6Mode === "disable"
      ? "ipv4_only"
      : settings.ipv6Mode === "prefer_ipv4"
      ? "prefer_ipv4"
      : undefined;

  const finalOutbound =
    settings.perAppEnabled && settings.perAppMode === "proxy" ? "direct" : "proxy";

  return JSON.stringify(
    {
      log: { level: settings.logLevel },
      experimental: {
        clash_api: {
          external_controller: "127.0.0.1:9090",
        },
        cache_file: {
          enabled: true,
          store_fakeip: true,
        },
      },
      dns: {
        servers: dnsServers,
        rules: dnsRules,
        ...(dnsStrategy ? { strategy: dnsStrategy } : {}),
        final: "dns-remote",
      },
      inbounds,
      outbounds: [...finalOutbounds, { type: "direct", tag: "direct" }, { type: "block", tag: "block" }],
      route: {
        auto_detect_interface: true,
        default_domain_resolver: "dns-local",
        ...(ruleSets.size > 0
          ? {
              rule_set: Array.from(ruleSets.values()).map((rs) =>
                rs.type === "local"
                  ? {
                      tag: rs.tag,
                      type: "local",
                      format: "binary",
                      path: rs.path,
                    }
                  : {
                      tag: rs.tag,
                      type: "remote",
                      format: "binary",
                      url: rs.url,
                      download_detour: "proxy",
                    }
              ),
            }
          : {}),
        rules: routeRules,
        final: finalOutbound,
      },
    },
    null,
    2
  );
}

function buildXrayConfig(
  server: ServerNode,
  settings: AppSettings,
  appMode: "tun" | "proxy" = "proxy"
): string {
  const listenAddr = settings.allowLan ? "0.0.0.0" : "127.0.0.1";
  let outbound: Record<string, unknown> | null = null;

  try {
    if (server.rawUri.startsWith("vless://")) {
      const url = new URL(server.rawUri);
      const security = url.searchParams.get("security") || "none";
      const sni = url.searchParams.get("sni") || url.hostname;
      const fp = url.searchParams.get("fp") || "chrome";
      const pbk = url.searchParams.get("pbk") || "";
      const sid = url.searchParams.get("sid") || "";
      const flow = url.searchParams.get("flow") || "";
      const network = url.searchParams.get("type") || "tcp";
      const encryption = url.searchParams.get("encryption") || "none";
      const mode = url.searchParams.get("mode") || "";
      const spx = url.searchParams.get("spx") || "";
      let extra: Record<string, unknown> | undefined;
      const extraRaw = url.searchParams.get("extra");
      if (extraRaw) {
        try {
          extra = JSON.parse(extraRaw);
        } catch {
          // ignore malformed extra json
        }
      }

      outbound = {
        protocol: "vless",
        tag: "proxy",
        settings: {
          vnext: [
            {
              address: url.hostname,
              port: Number(url.port) || 443,
              users: [
                {
                  id: decodeURIComponent(url.username),
                  encryption,
                  ...(flow ? { flow } : {}),
                },
              ],
            },
          ],
        },
        streamSettings: {
          network,
          security,
          ...(network === "xhttp"
            ? {
                xhttpSettings: {
                  path: url.searchParams.get("path") || "/",
                  ...(url.searchParams.get("host")
                    ? { host: url.searchParams.get("host") }
                    : {}),
                  ...(mode ? { mode } : {}),
                  ...(extra ? { extra } : {}),
                },
              }
            : network === "ws"
            ? {
                wsSettings: {
                  path: url.searchParams.get("path") || "/",
                  ...(url.searchParams.get("host")
                    ? { headers: { Host: url.searchParams.get("host")! } }
                    : {}),
                },
              }
            : network === "grpc"
            ? {
                grpcSettings: {
                  serviceName: url.searchParams.get("serviceName") || "",
                },
              }
            : network === "httpupgrade"
            ? {
                httpupgradeSettings: {
                  path: url.searchParams.get("path") || "/",
                  ...(url.searchParams.get("host")
                    ? { host: url.searchParams.get("host")! }
                    : {}),
                },
              }
            : {}),
          ...(security === "reality"
            ? {
                realitySettings: {
                  serverName: sni,
                  fingerprint: fp,
                  publicKey: pbk,
                  shortId: sid,
                  ...(spx ? { spiderX: spx } : {}),
                },
              }
            : security === "tls"
            ? {
                tlsSettings: {
                  serverName: sni,
                  fingerprint: fp,
                  allowInsecure: !!settings.allowInsecure,
                },
              }
            : {}),
        },
      };
    } else if (server.rawUri.startsWith("trojan://")) {
      const url = new URL(server.rawUri);
      const tNet = url.searchParams.get("type") || "tcp";
      const tSec = url.searchParams.get("security") || "tls";
      const tSni = url.searchParams.get("sni") || url.hostname;
      const tFp = url.searchParams.get("fp") || "chrome";
      const tHost = url.searchParams.get("host") || "";
      const tPath = url.searchParams.get("path") || "/";
      outbound = {
        protocol: "trojan",
        tag: "proxy",
        settings: {
          servers: [
            {
              address: url.hostname,
              port: Number(url.port) || 443,
              password: decodeURIComponent(url.username),
            },
          ],
        },
        streamSettings: {
          network: tNet,
          security: tSec,
          ...(tSec === "tls"
            ? {
                tlsSettings: {
                  serverName: tSni,
                  fingerprint: tFp,
                  allowInsecure: !!settings.allowInsecure || url.searchParams.get("allowInsecure") === "1",
                },
              }
            : {}),
          ...(tNet === "ws"
            ? {
                wsSettings: {
                  path: tPath,
                  ...(tHost ? { headers: { Host: tHost } } : {}),
                },
              }
            : tNet === "grpc"
            ? { grpcSettings: { serviceName: url.searchParams.get("serviceName") || "" } }
            : tNet === "httpupgrade"
            ? {
                httpupgradeSettings: {
                  path: tPath,
                  ...(tHost ? { host: tHost } : {}),
                },
              }
            : {}),
        },
      };
    } else if (server.rawUri.startsWith("vmess://")) {
      const json = JSON.parse(decodeBase64Utf8(server.rawUri.slice("vmess://".length)));
      const vNet = json.net || "tcp";
      const vSec = json.tls === "tls" ? "tls" : "none";
      outbound = {
        protocol: "vmess",
        tag: "proxy",
        settings: {
          vnext: [
            {
              address: json.add,
              port: Number(json.port) || 443,
              users: [{ id: json.id, alterId: Number(json.aid) || 0 }],
            },
          ],
        },
        streamSettings: {
          network: vNet,
          security: vSec,
          ...(vSec === "tls"
            ? {
                tlsSettings: {
                  serverName: json.sni || json.host || json.add,
                  allowInsecure: !!settings.allowInsecure,
                },
              }
            : {}),
          ...(vNet === "ws"
            ? {
                wsSettings: {
                  path: json.path || "/",
                  ...(json.host ? { headers: { Host: json.host } } : {}),
                },
              }
            : vNet === "grpc"
            ? { grpcSettings: { serviceName: json.path || "" } }
            : {}),
        },
      };
    } else if (server.rawUri.startsWith("ss://")) {
      const url = new URL(server.rawUri);
      const userInfo = url.username.includes(":")
        ? decodeURIComponent(url.username)
        : decodeBase64Utf8(decodeURIComponent(url.username));
      const [method, password] = userInfo.split(":");
      outbound = {
        protocol: "shadowsocks",
        tag: "proxy",
        settings: {
          servers: [
            {
              address: url.hostname,
              port: Number(url.port) || 443,
              method,
              password,
            },
          ],
        },
      };
    }
  } catch {
    // fallback to freedom
  }

  if (!outbound) {
    throw new Error(`Протокол ${server.protocol} пока не поддерживается в Xray-core`);
  }

  const outbounds: Record<string, unknown>[] = [
    outbound,
    { protocol: "freedom", tag: "direct" },
    { protocol: "blackhole", tag: "block", settings: {} },
  ];

  if (settings.mux) {
    outbound.mux = {
      enabled: true,
      concurrency: settings.muxConcurrency ?? 8,
      xudpConcurrency: settings.xudpConcurrency ?? -1,
      xudpProxyUDP443: settings.xudpProxyUDP443 || "reject",
    };
  }

  if (settings.tlsFragment || settings.noiseEnabled) {
    const stream = (outbound.streamSettings as Record<string, unknown>) || {};
    stream.sockopt = { dialerProxy: "fragment" };
    outbound.streamSettings = stream;
    outbounds.push({
      protocol: "freedom",
      tag: "fragment",
      settings: {
        ...(settings.tlsFragment
          ? {
              fragment: {
                packets: settings.tlsFragmentPackets || "tlshello",
                length: settings.tlsFragmentLength || "100-200",
                interval: settings.tlsFragmentInterval || "10-20",
              },
            }
          : {}),
        ...(settings.noiseEnabled
          ? {
              noises: [
                {
                  type: settings.noiseType || "rand",
                  packet: settings.noisePacket || "50-100",
                  delay: settings.noiseDelay || "10-16",
                },
              ],
            }
          : {}),
      },
    });
  }

  const xrayRules: Record<string, unknown>[] = [];
  const activeProfile = settings.routingProfiles?.find(
    (p) => p.id === settings.activeProfileId
  );

  const pushXrayRules = (rawRules: string[] | string, outboundTag: "direct" | "proxy" | "block") => {
    const domains: string[] = [];
    const ips: string[] = [];
    const lines = Array.isArray(rawRules) ? rawRules : (rawRules || "").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("//")) continue;
      if (line.startsWith("geosite:") || line.startsWith("geoip:")) continue;
      if (line.startsWith("domain:") || line.startsWith("full:") || line.startsWith("regexp:")) {
        domains.push(line);
      } else if (line.startsWith("ip:") || line.startsWith("cidr:")) {
        ips.push(line.replace(/^(ip:|cidr:)/, ""));
      } else if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(line) || line.includes(":")) {
        ips.push(line);
      } else {
        domains.push(`domain:${line}`);
      }
    }
    if (domains.length > 0) {
      xrayRules.push({ type: "field", domain: domains, outboundTag });
    }
    if (ips.length > 0) {
      xrayRules.push({ type: "field", ip: ips, outboundTag });
    }
  };

  const privateCidrs = [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "::1/128",
    "fc00::/7",
    "fe80::/10",
  ];

  if (appMode === "proxy") {
    if (activeProfile) {
      if (activeProfile.bypassLan) {
        xrayRules.push({ type: "field", ip: privateCidrs, outboundTag: "direct" });
      }
      const order = (activeProfile.ruleOrder || "block-proxy-direct").split("-") as (
        | "block"
        | "proxy"
        | "direct"
      )[];
      for (const kind of order) {
        if (kind === "direct") pushXrayRules(activeProfile.directRules, "direct");
        if (kind === "proxy") pushXrayRules(activeProfile.proxyRules, "proxy");
        if (kind === "block") pushXrayRules(activeProfile.blockRules, "block");
      }
    } else if (settings.routingMode === "bypass_lan") {
      xrayRules.push({ type: "field", ip: privateCidrs, outboundTag: "direct" });
    }
  }

  const dnsAddr =
    settings.dnsServer === "system"
      ? "localhost"
      : settings.dnsServer === "adguard"
      ? "94.140.14.14"
      : settings.dnsServer === "custom"
      ? settings.customDns?.trim() || "1.1.1.1"
      : settings.dnsServer;

  const sniffingCfg =
    settings.sniffing !== false
      ? { enabled: true, destOverride: ["http", "tls", "quic"] }
      : undefined;

  return JSON.stringify(
    {
      log: { loglevel: settings.logLevel === "warn" ? "warning" : settings.logLevel },
      dns: {
        servers: [dnsAddr],
      },
      inbounds: [
        {
          port: settings.localPort,
          listen: listenAddr,
          protocol: "socks",
          settings: { udp: true },
          ...(sniffingCfg ? { sniffing: sniffingCfg } : {}),
        },
        {
          port: settings.localPort + 1,
          listen: listenAddr,
          protocol: "http",
          ...(sniffingCfg ? { sniffing: sniffingCfg } : {}),
        },
      ],
      outbounds,
      ...(appMode === "proxy" && xrayRules.length > 0
        ? {
            routing: {
              domainStrategy: "IPIfNonMatch",
              rules: xrayRules,
            },
          }
        : {}),
    },
    null,
    2
  );
}
