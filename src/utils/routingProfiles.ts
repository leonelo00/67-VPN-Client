import type { RoutingProfile } from "../components/SettingsPage";

function dedupeRules(items: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeDnsProtocol(raw: unknown): "doh" | "dot" | "tcp" {
  const s = String(raw || "doh").toLowerCase();
  if (s === "dot") return "dot";
  if (s === "tcp" || s === "dou" || s === "udp") return "tcp";
  return "doh";
}

function normalizeDomainStrategy(
  raw: unknown
): "AsIs" | "IPIfNonMatch" | "IPOnDemand" {
  const s = String(raw || "IPIfNonMatch");
  if (s === "AsIs" || s === "IPOnDemand" || s === "IPIfNonMatch") return s;
  return "IPIfNonMatch";
}

function normalizeRuleOrder(
  raw: unknown
):
  | "block-proxy-direct"
  | "block-direct-proxy"
  | "proxy-direct-block"
  | "direct-proxy-block" {
  const s = String(raw || "block-proxy-direct");
  if (
    s === "block-proxy-direct" ||
    s === "block-direct-proxy" ||
    s === "proxy-direct-block" ||
    s === "direct-proxy-block"
  ) {
    return s;
  }
  return "block-proxy-direct";
}

export function exportRoutingProfile(profile: RoutingProfile): string {
  const payload = {
    format: "67vpn-routing-v1",
    name: profile.name,
    globalProxy: profile.globalProxy,
    remoteDnsProtocol: profile.remoteDnsProtocol,
    remoteDnsUrl: profile.remoteDnsUrl,
    domesticDnsProtocol: profile.domesticDnsProtocol,
    domesticDnsUrl: profile.domesticDnsUrl,
    fakeDns: profile.fakeDns,
    domainStrategy: profile.domainStrategy,
    geoIpUrl: profile.geoIpUrl,
    geoSiteUrl: profile.geoSiteUrl,
    bypassLan: profile.bypassLan,
    ruleOrder: profile.ruleOrder || "block-proxy-direct",
    directRules: profile.directRules,
    proxyRules: profile.proxyRules,
    blockRules: profile.blockRules,
  };
  return JSON.stringify(payload, null, 2);
}

export function importRoutingProfile(rawJson: string): RoutingProfile {
  const data = JSON.parse(rawJson) as Record<string, unknown>;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Некорректный JSON-файл профиля маршрутизации");
  }

  const id = `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // 1. Native 67 VPN format
  if (
    data.format === "67vpn-routing-v1" ||
    (Array.isArray(data.directRules) && Array.isArray(data.proxyRules))
  ) {
    return {
      id,
      name: String(data.name || "Импортированный профиль").trim(),
      globalProxy: data.globalProxy !== false,
      remoteDnsProtocol: normalizeDnsProtocol(data.remoteDnsProtocol),
      remoteDnsUrl: String(data.remoteDnsUrl || "https://1.1.1.1/dns-query"),
      domesticDnsProtocol: normalizeDnsProtocol(data.domesticDnsProtocol),
      domesticDnsUrl: String(data.domesticDnsUrl || "77.88.8.8"),
      fakeDns: Boolean(data.fakeDns),
      domainStrategy: normalizeDomainStrategy(data.domainStrategy),
      geoIpUrl: String(
        data.geoIpUrl ||
          "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat"
      ),
      geoSiteUrl: String(
        data.geoSiteUrl ||
          "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat"
      ),
      bypassLan: data.bypassLan !== false,
      ruleOrder: normalizeRuleOrder(data.ruleOrder),
      directRules: dedupeRules(Array.isArray(data.directRules) ? data.directRules : []),
      proxyRules: dedupeRules(Array.isArray(data.proxyRules) ? data.proxyRules : []),
      blockRules: dedupeRules(Array.isArray(data.blockRules) ? data.blockRules : []),
    };
  }

  // 2. Old INCY (camelCase) & New INCY (PascalCase)
  const name = String(data.Name ?? data.name ?? "Профиль INCY").trim();
  const globalProxy = (data.GlobalProxy ?? data.globalProxy) !== false;
  const remoteDnsProtocol = normalizeDnsProtocol(data.RemoteDNSType ?? data.remoteDnsType);
  const remoteDnsUrl = String(
    data.RemoteDns ??
      data.remoteDns ??
      data.RemoteDNSDomain ??
      data.remoteDnsDomain ??
      "https://1.1.1.1/dns-query"
  );
  const domesticDnsProtocol = normalizeDnsProtocol(
    data.DomesticDNSType ?? data.domesticDnsType
  );
  const domesticDnsUrl = String(
    data.DomesticDns ??
      data.domesticDns ??
      data.DomesticDNSDomain ??
      data.domesticDnsDomain ??
      data.DomesticDNSIP ??
      data.domesticDnsIp ??
      "77.88.8.8"
  );
  const fakeDns = Boolean(data.FakeDNS ?? data.enableFakeDns ?? false);
  const domainStrategy = normalizeDomainStrategy(data.DomainStrategy ?? data.domainStrategy);
  const ruleOrder = normalizeRuleOrder(data.RouteOrder ?? data.routeOrder);
  const bypassLan = (data.bypassPrivateIPs ?? data.bypassPrivateIps) !== false;
  const geoIpUrl = String(
    data.Geoipurl ??
      data.geoipUrl ??
      "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat"
  );
  const geoSiteUrl = String(
    data.Geositeurl ??
      data.geositeUrl ??
      "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat"
  );

  const directDomains = (data.DirectSites ?? data.directDomains ?? []) as unknown[];
  const directIps = (data.DirectIp ?? data.directIp ?? []) as unknown[];
  const proxyDomains = (data.ProxySites ?? data.proxyDomains ?? []) as unknown[];
  const proxyIps = (data.ProxyIp ?? data.proxyIp ?? []) as unknown[];
  const blockDomains = (data.BlockSites ?? data.blockDomains ?? []) as unknown[];
  const blockIps = (data.BlockIp ?? data.blockIp ?? []) as unknown[];

  return {
    id,
    name: name || "Профиль INCY",
    globalProxy,
    remoteDnsProtocol,
    remoteDnsUrl,
    domesticDnsProtocol,
    domesticDnsUrl,
    fakeDns,
    domainStrategy,
    geoIpUrl,
    geoSiteUrl,
    bypassLan,
    ruleOrder,
    directRules: dedupeRules([...directDomains, ...directIps]),
    proxyRules: dedupeRules([...proxyDomains, ...proxyIps]),
    blockRules: dedupeRules([...blockDomains, ...blockIps]),
  };
}
