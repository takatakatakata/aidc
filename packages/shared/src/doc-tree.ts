// 資料のフォルダの表示（要件 Q129 (1)(2)、v0.128。M24）。
// 資料は、置き場所の区切り（プロジェクト・回など）と、作業フォルダの中の場所から、自動でフォルダに分ける

/** 回の先頭に置く、CEO向けの印の付いた資料を集めたフォルダ（元の場所にも出す） */
export const CEO_FOLDER = "CEO向け";
/** 作業フォルダの中の場所がない回の資料（部長のメモなど） */
export const MEMO_FOLDER = "部長メモと途中の資料";

export interface TreeDoc {
  id: string;
  title: string;
  /** 作業フォルダの中の場所（'' は場所なし） */
  path: string;
  forCeo: boolean;
  fileName: string;
}

/**
 * 資料を置くフォルダ。base は置き場所の区切り（プロジェクト・回など。並びは資料の順＝新しい順）、
 * rest はその中のフォルダ（名前の順）。CEO向けのフォルダは base の直下に置く
 */
export interface Placement {
  base: string[];
  rest: string[];
}

export interface FolderEntry {
  name: string;
  /** 開いたときの現在地 */
  at: string[];
  /** 中にある資料の数（下のフォルダを含む） */
  count: number;
  kind: "ceo" | "memo" | "plain";
}

export interface FolderView<T> {
  folders: FolderEntry[];
  files: T[];
}

/** 作業フォルダの中の場所をそろえる（先頭の ./ や /、Windows の区切り） */
export function cleanPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^(\.\/|\/)+/, "")
    .replace(/\/{2,}/g, "/");
}

/** 場所のうちフォルダの部分 */
export function pathDirs(path: string): string[] {
  const parts = cleanPath(path).split("/").filter(Boolean);
  return parts.slice(0, -1);
}

/** 画面に出す名前：場所があればファイル名、なければ資料の名前 */
export function displayName(d: Pick<TreeDoc, "title" | "path">): string {
  const p = cleanPath(d.path);
  return p ? (p.split("/").pop() ?? d.title) : d.title;
}

/** 資料の名前から、作ったステップの名前を取り出す（「ステップ名（場所）」の形。違えば ''） */
export function stepOf(d: Pick<TreeDoc, "title" | "path">): string {
  const p = d.path.trim();
  if (!p) return "";
  const suffix = `（${p}）`;
  return d.title.endsWith(suffix) ? d.title.slice(0, -suffix.length).trim() : "";
}

const collator = new Intl.Collator("ja", { numeric: true });

const startsWith = (a: readonly string[], prefix: readonly string[]) => prefix.every((p, i) => a[i] === p);

/** 資料が見える場所（本来の場所と、CEO向けの印があれば CEO向けのフォルダ） */
function locations<T extends TreeDoc>(d: T, place: (d: T) => Placement) {
  const { base, rest } = place(d);
  const out = [{ at: [...base, ...rest], base: base.length }];
  if (d.forCeo) out.push({ at: [...base, CEO_FOLDER], base: base.length });
  return out;
}

/** 現在地（at）にあるフォルダとファイル */
export function folderView<T extends TreeDoc>(
  docs: readonly T[],
  place: (d: T) => Placement,
  at: readonly string[],
): FolderView<T> {
  const folders = new Map<string, { entry: FolderEntry; order: number; byName: boolean; ids: Set<string> }>();
  const files: T[] = [];
  docs.forEach((d, order) => {
    for (const loc of locations(d, place)) {
      if (!startsWith(loc.at, at)) continue;
      if (loc.at.length === at.length) {
        if (!files.includes(d)) files.push(d);
        continue;
      }
      const name = loc.at[at.length] ?? "";
      const kind =
        at.length === loc.base && name === CEO_FOLDER
          ? "ceo"
          : at.length === loc.base && name === MEMO_FOLDER
            ? "memo"
            : "plain";
      const f = folders.get(name) ?? {
        entry: { name, at: [...at, name], count: 0, kind },
        order,
        byName: at.length >= loc.base,
        ids: new Set<string>(),
      };
      f.ids.add(d.id);
      f.entry.count = f.ids.size;
      folders.set(name, f);
    }
  });
  const rank = (k: FolderEntry["kind"]) => (k === "ceo" ? 0 : k === "memo" ? 2 : 1);
  const sorted = [...folders.values()].sort(
    (a, b) =>
      rank(a.entry.kind) - rank(b.entry.kind) ||
      (a.byName && b.byName ? collator.compare(a.entry.name, b.entry.name) : a.order - b.order),
  );
  files.sort((a, b) => collator.compare(displayName(a), displayName(b)));
  return { folders: sorted.map((f) => f.entry), files };
}

/** 現在地より下の資料から、名前・場所・資料の名前で探す。見つかった場所（フォルダ）を添える */
export function searchDocs<T extends TreeDoc>(
  docs: readonly T[],
  place: (d: T) => Placement,
  at: readonly string[],
  query: string,
): { doc: T; where: string[] }[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: { doc: T; where: string[] }[] = [];
  for (const d of docs) {
    const { base, rest } = place(d);
    const where = [...base, ...rest];
    if (!startsWith(where, at)) continue;
    const hay = `${d.title} ${cleanPath(d.path)} ${d.fileName}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push({ doc: d, where: where.slice(at.length) });
  }
  return out.sort((a, b) => collator.compare(displayName(a.doc), displayName(b.doc)));
}
