// 届いたコマンドを、許可ルールにできる形に分ける（Q135 (7)）。
// 「通す側」に使うため、読み違えうる書き方（変数や $( )、ファイルへの書き出しなど）は分けずに undefined を返し、いままでどおり確認に回す。

import { isAbsolute, relative, resolve } from "node:path";

/** 結果の出し方だけを変える書き方。コマンドの中身は変わらないので、空白として読む */
const QUIET = /^(?:2>&1|[12&]?>\s?\/dev\/null)(?=$|[\s;|&])/;

/** &&・||・;・| でつないだコマンドを1つずつに分ける。確かに分けられないときは undefined */
export function splitCommand(command: string): string[] | undefined {
  const s = command.trim();
  const out: string[] = [];
  let part = "";
  let quote = "";
  const close = () => {
    const p = part.trim();
    part = "";
    if (!p) return false;
    out.push(p);
    return true;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string;
    if (c === "\n" || c === "\r" || c === "\0") return undefined;
    if (quote === "'") {
      if (c === "'") quote = "";
      part += c;
      continue;
    }
    // 変数や置き換えは、実行するまで中身が分からない（直前の結果を表す $? だけは読む）
    if (c === "\\" || c === "`" || (c === "$" && s[i + 1] !== "?")) return undefined;
    if (quote) {
      if (c === quote) quote = "";
      part += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      part += c;
      continue;
    }
    const quiet = part === "" || /\s$/.test(part) ? QUIET.exec(s.slice(i)) : null;
    if (quiet) {
      i += quiet[0].length - 1;
      continue;
    }
    if (c === "#" && (part === "" || /\s$/.test(part))) return undefined;
    if ("(){}<>".includes(c)) return undefined;
    const two = s.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      if (!close()) return undefined;
      i++;
      continue;
    }
    if (c === "&" || two === "|&") return undefined;
    if (c === "|" || c === ";") {
      if (!close()) return undefined;
      continue;
    }
    part += c;
  }
  if (quote) return undefined;
  // 最後の ; のあとは空でよい
  if (!close() && !/;\s*$/.test(s)) return undefined;
  return out.length ? out : undefined;
}

/** ルールが要らない部分：文字を出す、受け取った結果を切り取る、作業フォルダの中で場所を移る（cwd がなければ、場所は見ない） */
export function harmless(part: string, cwd?: string): boolean {
  if (/^(?:echo|printf)(?: |$)/.test(part) || /^(?:pwd|true)$/.test(part)) return true;
  if (/^(?:head|tail|wc|sort|uniq)(?: +-[\w-]+| +\d+)*$/.test(part)) return true;
  const to = /^cd +([\w./-]+)$/.exec(part)?.[1];
  if (to === undefined) return false;
  if (!cwd) return true;
  const rel = relative(cwd, resolve(cwd, to));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const words = (list: string) => new Set(list.split(" "));
/** 中で何でも実行できるもの。広い形で許すと、どのコマンドも通ってしまう */
const RUNS = words(
  "bash sh zsh fish dash ksh csh python python2 python3 node deno ruby perl php lua osascript swift npx pnpx bunx uvx pipx env xargs sudo su doas eval exec source . command builtin time nohup timeout ssh find awk parallel watch screen tmux expect open launchctl crontab at",
);
const RUNS_SUB = words("exec x dlx");
const RUNS_PAIR = words(
  "docker:run docker:compose git:config git:submodule git:bisect git:filter-branch git:-c gh:api gh:alias gh:extension",
);
/** 消すもの */
const DELETES = words("rm rmdir unlink shred trash srm dd truncate kill pkill killall diskutil mkfs");
const DELETES_SUB = /^(?:rm|remove|delete|destroy|purge|prune|clean|uninstall|drop|reset)$/;
/** ファイルを扱うだけの道具（2語目が操作ではなく、ファイルの名前） */
const FILES = words(
  "cat cp mv mkdir touch ls head tail grep rg sed echo printf cd test diff tar zip unzip chmod chown ln less sort stat du df which curl wget scp rsync sftp",
);
/** 操作が3語目まである道具（gh pr create など） */
const DEEP = words("gh aws az gcloud supabase cf");

/** 広げない理由。runs は中で何でも実行できるもの、deletes は消す操作 */
export type NoWide = "" | "runs" | "deletes";

/** 「ここまで同じコマンド」の候補（道具と操作の組）。出せないときは理由を返す */
export function wideOf(part: string): { wide: string | null; why: NoWide } {
  const t = part.split(/\s+/);
  const first = t[0] ?? "";
  const tool = first.split("/").at(-1) ?? "";
  const no = (why: NoWide = "") => ({ wide: null, why });
  // 先頭で環境変数を決めるコマンドは、道具の名前から始まらない
  if (!/^[\w./+-]+$/.test(first) || first === "") return no();
  if (RUNS.has(tool)) return no("runs");
  if (DELETES.has(tool)) return no("deletes");
  const second = t[1] ?? "";
  if (RUNS_SUB.has(second) || RUNS_PAIR.has(`${tool}:${second}`)) return no("runs");
  if (DELETES_SUB.test(second)) return no("deletes");
  const isOp = (w: string) => /^[A-Za-z][\w:-]*$/.test(w);
  if (FILES.has(tool) || !isOp(second)) return no();
  if (!DEEP.has(tool)) return { wide: `${first} ${second} *`, why: "" };
  const third = t[2] ?? "";
  if (DELETES_SUB.test(third)) return no("deletes");
  return isOp(third) ? { wide: `${first} ${second} ${third} *`, why: "" } : no();
}

const SENDS = words(
  "push publish deploy deployments release submit upload send delete destroy remove rm drop purge prune revoke transfer",
);
const READS = words("view list status diff checks download clone");
/** あとから取り消せないことがある操作（公開・送信・削除）か。初めの選択を「このコマンドだけ」にし、注意を添える */
export function irreversible(part: string): boolean {
  const t = part.split(/\s+/);
  const tool = t[0]?.split("/").at(-1) ?? "";
  if (DELETES.has(tool) || /^(?:ssh|scp|sftp|rsync)$/.test(tool)) return true;
  if (/^(?:curl|wget)$/.test(tool))
    return /\s(?:-X|-d|-F|-T|--request|--data\S*|--form\S*|--upload\S*|--post\S*)/.test(part);
  // 道具と操作の所だけを見る（説明の文の中の言葉では判断しない）
  const ops: string[] = [];
  for (const w of t.slice(1, 4)) {
    if (!/^[A-Za-z]/.test(w)) break;
    ops.push(w);
  }
  if (tool === "gh" && ops.length > 1) return !READS.has(ops[1] as string);
  return ops.some((w) => w.split(/[:_-]/).some((x) => SENDS.has(x)));
}
