import React, { useEffect, useState } from "react";

const KNOWN_CODES = new Set([
  "FI", "DE", "NL", "US", "GB", "UK", "RU", "FR", "SE", "PL",
  "TR", "JP", "SG", "CA", "CH", "AT", "CZ", "LV", "EE", "LT",
  "KZ", "UA", "HK", "KR", "AU", "BR", "IN", "IT", "ES", "NO",
  "DK", "IE", "RO", "BG", "MD", "AE", "IL", "AM", "GE", "BY",
  "PT", "BE", "HU", "SK", "GR", "MX", "TW", "VN", "TH",
]);

function emojiToIso(emoji: string): string {
  const cps = Array.from(emoji).map((c) => c.codePointAt(0) || 0);
  if (cps.length !== 2) return "";
  const a = cps[0] - 0x1f1e6;
  const b = cps[1] - 0x1f1e6;
  if (a < 0 || a > 25 || b < 0 || b > 25) return "";
  const iso = String.fromCharCode(65 + a) + String.fromCharCode(65 + b);
  return iso === "UK" ? "gb" : iso.toLowerCase();
}

function FlagImg({ code, fallback }: { code: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [code]);
  if (failed) return <>{fallback}</>;
  return (
    <img
      src={`https://flagcdn.com/w40/${code}.png`}
      alt={code.toUpperCase()}
      className="flag-icon"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export function FlagText({ text }: { text: string }) {
  const flagRegex = /([\u{1F1E6}-\u{1F1FF}]{2})/gu;
  if (flagRegex.test(text)) {
    const parts = text.split(flagRegex);
    return (
      <>
        {parts.map((part, i) => {
          if (i % 2 === 1) {
            const code = emojiToIso(part);
            if (code) {
              return <FlagImg key={i} code={code} fallback={part} />;
            }
          }
          return <React.Fragment key={i}>{part}</React.Fragment>;
        })}
      </>
    );
  }

  const prefixMatch = text.match(/^\[?([A-Z]{2})\]?(?=\s*[-|:\]]|\s+[A-Za-zА-Яа-я0-9])/);
  if (prefixMatch && KNOWN_CODES.has(prefixMatch[1])) {
    const raw = prefixMatch[1];
    const code = raw === "UK" ? "gb" : raw.toLowerCase();
    const rest = text.slice(prefixMatch[0].length);
    return (
      <>
        <FlagImg code={code} fallback={prefixMatch[0]} />
        {rest}
      </>
    );
  }

  return <>{text}</>;
}
