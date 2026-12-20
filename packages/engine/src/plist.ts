// Apple の設定ファイル（XML の plist）を読み書きする。プロファイル（.mobileprovision の中身）、
// Xcode の設定、アプリの Info.plist（plutil で XML にしたもの）に使う。日付と data は文字のまま返す

export type PlistValue = string | number | boolean | PlistValue[] | { [k: string]: PlistValue };

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** XML の plist を読む。読めなければ undefined */
export function parsePlist(xml: string): PlistValue | undefined {
  const re = /<(\/?)(dict|array|key|string|date|data|integer|real|true|false)(\s*\/)?>|<!--[\s\S]*?-->/g;
  const at = xml.indexOf("<plist");
  if (at < 0) return undefined;
  re.lastIndex = at;
  type Frame =
    | { kind: "dict"; value: Record<string, PlistValue>; key?: string }
    | { kind: "array"; value: PlistValue[] };
  const stack: Frame[] = [];
  let root: PlistValue | undefined;
  const put = (v: PlistValue) => {
    const top = stack[stack.length - 1];
    if (!top) root ??= v;
    else if (top.kind === "array") top.value.push(v);
    else if (top.key !== undefined) {
      top.value[top.key] = v;
      top.key = undefined;
    }
  };
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const [whole, close, tag, selfClose] = m;
    if (!tag) continue;
    if (tag === "true" || tag === "false") {
      put(tag === "true");
      continue;
    }
    if (tag === "dict" || tag === "array") {
      if (selfClose) put(tag === "dict" ? {} : []);
      else if (!close) stack.push(tag === "dict" ? { kind: "dict", value: {} } : { kind: "array", value: [] });
      else {
        const f = stack.pop();
        if (f) put(f.value);
      }
      continue;
    }
    if (close) continue;
    if (selfClose) {
      if (tag === "key") {
        const top = stack[stack.length - 1];
        if (top?.kind === "dict") top.key = "";
      } else put("");
      continue;
    }
    const end = xml.indexOf(`</${tag}>`, m.index + whole.length);
    if (end < 0) return undefined;
    const text = decode(xml.slice(m.index + whole.length, end));
    re.lastIndex = end + tag.length + 3;
    if (tag === "key") {
      const top = stack[stack.length - 1];
      if (top?.kind === "dict") top.key = text;
    } else if (tag === "integer" || tag === "real") put(Number(text.trim()));
    else if (tag === "data") put(text.replace(/\s+/g, ""));
    else put(text);
  }
  return root;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function write(v: PlistValue, pad: string): string {
  if (typeof v === "boolean") return `${pad}<${v}/>`;
  if (typeof v === "number") return `${pad}<integer>${Math.trunc(v)}</integer>`;
  if (typeof v === "string") return `${pad}<string>${esc(v)}</string>`;
  if (Array.isArray(v)) return `${pad}<array>\n${v.map((x) => write(x, `${pad}\t`)).join("\n")}\n${pad}</array>`;
  const keys = Object.keys(v);
  return `${pad}<dict>\n${keys.map((k) => `${pad}\t<key>${esc(k)}</key>\n${write(v[k] as PlistValue, `${pad}\t`)}`).join("\n")}\n${pad}</dict>`;
}

/** XML の plist を書く（日付と data は文字として書く。権利（entitlements）のように文字・真偽・配列だけのものに使う） */
export function plistXml(v: PlistValue): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${write(v, "")}\n</plist>\n`;
}

export const asDict = (v: PlistValue | undefined): Record<string, PlistValue> =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};
export const asList = (v: PlistValue | undefined): PlistValue[] => (Array.isArray(v) ? v : []);
export const asText = (v: PlistValue | undefined): string => (typeof v === "string" ? v : "");
