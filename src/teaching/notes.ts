import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  code,
  count,
  fingerprint,
  serializeEvidence,
  type Annotation,
  type Capture,
  type Original,
  type ReviewDraft,
  type SignedItem,
} from "../observations/schema.js";
import type { Collection } from "../observations/archive.js";
import { readLog } from "../xml/ledger-reader.js";
import { hash, limits } from "../xml/tokenizer.js";
import { isKnownLanguage, languageDisplay } from "./languages.js";

/** 教学转交包的单包硬上限：512 KiB = 524288 个真实 UTF-8 字节。 */
export const NOTE_PACKET_LIMIT_BYTES: number = limits.notePacket;

/** 每个文本组都是一个可独立解析的 `<log>` 文档（与来源台账同方言）。 */
export const PACKET_HEADER = "<log>\n";
export const PACKET_FOOTER = "\n</log>";
const BLOCK_JOIN = "\n";

/** 按最终序列化字符串计量真实 UTF-8 字节，绝不使用 JS 字符数。 */
export function documentByteLength(blockXmls: readonly string[]): number {
  return Buffer.byteLength(PACKET_HEADER + blockXmls.join(BLOCK_JOIN) + PACKET_FOOTER, "utf8");
}

export interface PackUnit {
  /** 跨组稳定键：记录 kind + id。 */
  key: string;
  kind: string;
  id: string;
  /** 规范化后的单个 XML 元素（不含 log 信封）。 */
  xml: string;
}

export interface PackedGroup {
  index: number;
  id: string;
  bytes: number;
  digest: string;
  xml: string;
  units: PackUnit[];
}

export interface UnitOverflow {
  code: "packet-unit-too-large";
  unitKey: string;
  unitId: string;
  unitKind: string;
  limitBytes: number;
  requiredBytes: number;
  excessBytes: number;
}

export interface PackResult {
  groups: PackedGroup[];
  overflows: UnitOverflow[];
}

function finalizeGroup(index: number, units: PackUnit[]): PackedGroup {
  const xml = PACKET_HEADER + units.map(unit => unit.xml).join(BLOCK_JOIN) + PACKET_FOOTER;
  return { index, id: `text-group-${String(index).padStart(3, "0")}`,
    bytes: Buffer.byteLength(xml, "utf8"), digest: hash(xml), xml, units };
}

/**
 * 原子文本块贪心装组。规则刻意保守：
 * - 容量比较用真实字节，`bytes === limit` 恰好允许，`bytes === limit + 1` 即换组；
 * - 任何单元都不会被截断或从多字节字符/实体中间切开；
 * - 单个原子单元连同信封仍超限时，不产残缺组，而是给出精确到字节的 overflow 待办，
 *   绝不像旧交接那样“差一个字节就交掉一半注记”。
 */
export function packTextUnits(units: readonly PackUnit[], limitBytes: number): PackResult {
  count(limitBytes, 1, NOTE_PACKET_LIMIT_BYTES, "note packet byte limit");
  const groups: PackedGroup[] = [];
  const overflows: UnitOverflow[] = [];
  let current: PackUnit[] = [];
  const close = () => {
    if (current.length) {
      groups.push(finalizeGroup(groups.length + 1, current));
      current = [];
    }
  };
  const reportOverflow = (unit: PackUnit) => {
    const requiredBytes = documentByteLength([unit.xml]);
    overflows.push({ code: "packet-unit-too-large", unitKey: unit.key, unitId: unit.id, unitKind: unit.kind,
      limitBytes, requiredBytes, excessBytes: requiredBytes - limitBytes });
  };
  for (const unit of units) {
    const candidate = [...current, unit];
    if (documentByteLength(candidate.map(item => item.xml)) <= limitBytes) {
      current.push(unit);
      continue;
    }
    if (current.length === 0) {
      reportOverflow(unit);
      continue;
    }
    close();
    if (documentByteLength([unit.xml]) <= limitBytes) {
      current.push(unit);
    } else {
      reportOverflow(unit);
    }
  }
  close();
  return { groups, overflows };
}

export type Todo =
  | { code: "pending-translation-confirmation"; severity: "needs-confirmation"; subject: string;
      message: string; annotationId: string; language: string; origins: Original[] }
  | { code: "unknown-language" | "wrong-version" | "annotation-disputed"; severity: "source-defect";
      subject: string; message: string; annotationId: string; language: string; origins: Original[];
      expectedVersion?: string | undefined; actualVersion?: string | undefined }
  | { code: "observation-missing" | "observation-disputed"; severity: "ready-blocker";
      subject: string; message: string }
  | { code: "packet-unit-too-large"; severity: "packing"; subject: string; message: string;
      unitKey: string; unitId: string; unitKind: string; limitBytes: number;
      requiredBytes: number; excessBytes: number }
  | { code: "packet-replay-failed"; severity: "packing"; subject: string; message: string;
      groupIndex: number; reasons: string[] };

export interface ReviewConfirmation {
  record: ReviewDraft;
  /** 复核稿原件在来源文件中的真实字节范围（读取层 token 给出的绝对偏移）。 */
  origin: Original | null;
  witnesses: Original[];
}

export interface NoteEntry {
  record: Annotation;
  canonical: string;
  origins: Original[];
  status: "reviewed" | "pending";
  reasons: string[];
  confirmation: ReviewConfirmation | null;
}

export interface RejectedNote {
  id: string;
  observation: string;
  language: string;
  reason: "unknown-language" | "wrong-version" | "annotation-disputed";
  message: string;
  origins: Original[];
  expectedVersion?: string;
  actualVersion?: string;
}

export interface GroupItem {
  kind: "observation" | "annotation" | "review";
  id: string;
  language?: string;
}

export interface TextGroup extends PackedGroup {
  items: GroupItem[];
  replay: { ok: boolean; rejected: number; entries: number; reasons: string[] };
}

export interface NotePlan {
  schema: "multilingual-observation-notes/1";
  limitBytes: number;
  observation: {
    id: string;
    kind: "capture";
    label: string;
    digest: string;
    session: string;
    from: number;
    to: number;
    origins: Original[];
  } | null;
  reviewed: NoteEntry[];
  pending: NoteEntry[];
  rejected: RejectedNote[];
  /** 已审核交付文本组（教学包主体，受 512 KiB 上限约束）。 */
  groups: TextGroup[];
  /** 待确认译注的独立文本组：可单独观看/回放，但带明确“未确认”标记，不是交付内容。 */
  pendingGroups: TextGroup[];
  todos: Todo[];
  totals: {
    annotationRecords: number;
    reviewed: number;
    pending: number;
    rejected: number;
    groups: number;
    pendingGroups: number;
    packagedBytes: number;
    todoCount: number;
  };
  /** 已审核文本组是否完整可用（每组不超限且回放逐字一致、无超大原子块）。 */
  deliverable: boolean;
}

function overflowTodo(overflow: UnitOverflow): Todo {
  return { code: "packet-unit-too-large", severity: "packing", subject: overflow.unitId,
    message: `文本单元 ${overflow.unitId}（${overflow.unitKind}）单独成组需要 ${overflow.requiredBytes} 字节，`
      + `超过单包上限 ${overflow.limitBytes} 字节（按真实 UTF-8 字节计量，超出 ${overflow.excessBytes} 字节）。`
      + "已保留为清楚待办，未截断、未拆分该单元；请精简文案或按程序批准更大额度后重新办理。",
    unitKey: overflow.unitKey, unitId: overflow.unitId, unitKind: overflow.unitKind,
    limitBytes: overflow.limitBytes, requiredBytes: overflow.requiredBytes, excessBytes: overflow.excessBytes };
}

/** 对装组结果做独立回放校验，并把回放失败转成待办；返回带语义条目的文本组。 */
function buildTextGroups(packed: PackResult, itemMeta: Map<string, GroupItem>, todos: Todo[],
    sourcePrefix: string): TextGroup[] {
  return packed.groups.map(group => {
    const source = `${sourcePrefix}-${String(group.index).padStart(3, "0")}`.slice(0, 35);
    const back = readLog(source, [Buffer.from(group.xml, "utf8")]);
    const expected = group.units.map(unit => unit.xml);
    const replayed = back.entries.map(row => serializeEvidence(row.record));
    const reasons: string[] = [];
    if (back.rejected) {
      reasons.push(`回放产生 ${back.rejected} 个解析故障`);
    }
    if (back.entries.length !== group.units.length) {
      reasons.push(`回放记录数 ${back.entries.length} ≠ 单元数 ${group.units.length}`);
    }
    if (JSON.stringify(replayed) !== JSON.stringify(expected)) {
      reasons.push("回放后的规范记录与入组单元不完全等价");
    }
    const replay = { ok: reasons.length === 0, rejected: back.rejected, entries: back.entries.length, reasons };
    if (!replay.ok) {
      todos.push({ code: "packet-replay-failed", severity: "packing", subject: group.id,
        message: `文本组 ${group.id} 未能独立回放一致：${reasons.join("；")}；该组不得交付。`,
        groupIndex: group.index, reasons });
    }
    return { ...group,
      items: group.units.map(unit => itemMeta.get(unit.key) ?? { kind: "annotation" as const, id: unit.id }),
      replay };
  });
}

export function dedupOrigins(items: Original[]): Original[] {
  const map = new Map<string, Original>();
  for (const ref of items) {
    map.set(ref.origin + "/" + ref.ordinal, ref);
  }
  return Array.from(map.values()).sort((a, b) => a.origin.localeCompare(b.origin, "en") || a.ordinal - b.ordinal);
}

function findConfirmation(collection: Collection, note: Annotation): ReviewConfirmation | null {
  const candidates: SignedItem<ReviewDraft>[] = [];
  for (const item of collection.values.values()) {
    if (item.record.kind === "review" && item.record.target === note.id) {
      candidates.push(item as SignedItem<ReviewDraft>);
    }
  }
  const matching = candidates.filter(row =>
    row.record.outcome === "accepted" && row.record.snapshot === fingerprint(note));
  if (!matching.length) {
    return null;
  }
  matching.sort((a, b) => a.record.at - b.record.at || a.record.id.localeCompare(b.record.id, "en"));
  const chosen = matching[matching.length - 1]!;
  const witnesses = dedupOrigins(chosen.witnesses);
  return { record: chosen.record, origin: witnesses.length ? witnesses[0]! : null, witnesses };
}

function pendingReasons(collection: Collection, note: Annotation): string[] {
  const reviews: ReviewDraft[] = [];
  for (const item of collection.values.values()) {
    if (item.record.kind === "review" && item.record.target === note.id) {
      reviews.push(item.record as ReviewDraft);
    }
  }
  for (const rivals of collection.conflicts.values()) {
    for (const row of rivals) {
      if (row.record.kind === "review" && row.record.target === note.id) {
        reviews.push(row.record as ReviewDraft);
      }
    }
  }
  if (!reviews.length) {
    return ["没有以该注记为目标的独立复核稿（<review target>）"];
  }
  const reasons: string[] = [];
  for (const review of reviews.sort((a, b) => a.id.localeCompare(b.id, "en"))) {
    if (review.outcome === "rejected") {
      reasons.push(`复核稿 ${review.id} 的结论是 rejected`);
    } else if (review.snapshot !== fingerprint(note)) {
      reasons.push(`复核稿 ${review.id} 的 snapshot 与注记规范指纹不一致（${review.snapshot.slice(0, 12)}…）`);
    }
  }
  const disputed = Array.from(collection.conflicts.values()).flat().filter(row =>
    row.record.kind === "review" && row.record.target === note.id);
  if (disputed.length) {
    reasons.push(`复核稿 ${disputed.map(row => row.record.id).join(", ")} 存在互相冲突的来源版本`);
  }
  if (!reasons.length) {
    reasons.push("复核稿未满足 accepted 且快照逐字匹配的独立确认条件");
  }
  return Array.from(new Set(reasons));
}

function languageTodo(note: RejectedNote): Todo {
  if (note.reason === "unknown-language") {
    return { code: "unknown-language", severity: "source-defect", subject: note.id,
      message: `注记 ${note.id} 使用未知语言标签 “${note.language}”，不在教学语言登记表内；该说明不能充数，已排除出文本组与计数。`
        + "请改用登记语言（如 zh、fr）或先在语言登记表中登记。",
      annotationId: note.id, language: note.language, origins: note.origins };
  }
  if (note.reason === "wrong-version") {
    return { code: "wrong-version", severity: "source-defect", subject: note.id,
      message: `注记 ${note.id} 的 version 与观测真实规范指纹不一致，属于错误版本说明，不能充数；已排除出文本组与计数。`,
      annotationId: note.id, language: note.language, origins: note.origins,
      expectedVersion: note.expectedVersion, actualVersion: note.actualVersion };
  }
  return { code: "annotation-disputed", severity: "source-defect", subject: note.id,
    message: `注记 ${note.id} 在不同来源中存在互相冲突的版本，不能选定任一版充数；请核对复核原件后重新归档。`,
    annotationId: note.id, language: note.language, origins: note.origins };
}

/**
 * 根据同一笔观测的真实归档内容，办理可独立观看的多语言文本组。
 * 纯规划：输入只依赖归档后的规范记录，与来源被切成多大的读取块无关。
 */
export function planNotePackages(collection: Collection, observationId: string,
    options: { limitBytes?: number } = {}): NotePlan {
  code(observationId);
  const id = observationId;
  const limitBytes = count(options.limitBytes ?? NOTE_PACKET_LIMIT_BYTES, 1, NOTE_PACKET_LIMIT_BYTES,
    "note packet byte limit");
  const todos: Todo[] = [];

  const disputedObs = collection.conflicts.get(id);
  const obsItem = collection.values.get(id);
  let observation: Capture | null = null;
  let observationOrigins: Original[] = [];
  if (disputedObs?.length) {
    todos.push({ code: "observation-disputed", severity: "ready-blocker", subject: id,
      message: `观测 ${id} 存在 ${disputedObs.length} 个互相冲突的记录版本，不能凭其中任意一版办理教学包；请先按来源原件裁定。` });
  } else if (!obsItem || obsItem.record.kind !== "capture") {
    todos.push({ code: "observation-missing", severity: "ready-blocker", subject: id,
      message: `已归档来源中找不到唯一的 capture 观测 ${id}；不能根据猜测内容制作注记包。` });
  } else {
    observation = obsItem.record as Capture;
    observationOrigins = dedupOrigins(obsItem.witnesses);
  }
  const observationDigest = observation ? fingerprint(observation) : null;

  const rejected: RejectedNote[] = [];
  // 冲突的 annotation id 不会进入 values，需要按冲突键各检出一条（合并所有来源位置）。
  for (const [annotationId, variants] of collection.conflicts) {
    const matching = variants.filter(row => row.record.kind === "annotation" && row.record.observation === id);
    if (!matching.length) {
      continue;
    }
    const rec = matching[0]!.record as Annotation;
    const note: RejectedNote = { id: annotationId, observation: id, language: rec.language,
      reason: "annotation-disputed", message: "competing annotation variants",
      origins: dedupOrigins(matching.flatMap(row => row.witnesses)) };
    rejected.push(note);
    todos.push(languageTodo(note));
  }

  const annotationItems: SignedItem<Annotation>[] = [];
  for (const item of collection.values.values()) {
    if (item.record.kind === "annotation" && item.record.observation === id) {
      annotationItems.push(item as SignedItem<Annotation>);
    }
  }
  annotationItems.sort((a, b) => a.record.id.localeCompare(b.record.id, "en"));

  const reviewed: NoteEntry[] = [];
  const pending: NoteEntry[] = [];
  let annotationRecords = 0;
  for (const item of annotationItems) {
    const note = item.record;
    annotationRecords++;
    const origins = dedupOrigins(item.witnesses);
    const canonical = fingerprint(note);
    if (!isKnownLanguage(note.language)) {
      const rejectedNote: RejectedNote = { id: note.id, observation: id, language: note.language,
        reason: "unknown-language", message: `unknown language ${note.language}`, origins };
      rejected.push(rejectedNote);
      todos.push(languageTodo(rejectedNote));
      continue;
    }
    if (observationDigest !== null && note.version !== observationDigest) {
      const rejectedNote: RejectedNote = { id: note.id, observation: id, language: note.language,
        reason: "wrong-version", message: "annotation version does not pin the observation", origins,
        expectedVersion: observationDigest, actualVersion: note.version };
      rejected.push(rejectedNote);
      todos.push(languageTodo(rejectedNote));
      continue;
    }
    const confirmation = findConfirmation(collection, note);
    if (confirmation) {
      reviewed.push({ record: note, canonical, origins, status: "reviewed", reasons: [], confirmation });
    } else {
      const reasons = pendingReasons(collection, note);
      pending.push({ record: note, canonical, origins, status: "pending", reasons, confirmation: null });
      todos.push({ code: "pending-translation-confirmation", severity: "needs-confirmation", subject: note.id,
        message: `译注 ${note.id}（${languageDisplay(note.language)}）尚未经过独立确认：${reasons.join("；")}。`
          + "它保留在待办中，但不会编入已审核教学文本组；请取得结论 accepted 且 snapshot 与注记规范指纹一致的独立复核稿后重新办理。",
        annotationId: note.id, language: note.language, origins });
    }
  }

  // 组装装组单元：观测原件居首；已审核注记按语言、id 排序，紧随其独立复核稿。
  const units: PackUnit[] = [];
  const itemMeta = new Map<string, GroupItem>();
  const addUnit = (meta: GroupItem, xml: string) => {
    const key = `${meta.kind}:${meta.id}`;
    units.push({ key, kind: meta.kind, id: meta.id, xml });
    itemMeta.set(key, meta);
  };
  if (observation) {
    addUnit({ kind: "observation", id: observation.id }, serializeEvidence(observation));
  }
  reviewed.sort((a, b) => a.record.language.localeCompare(b.record.language, "en")
    || a.record.id.localeCompare(b.record.id, "en"));
  for (const entry of reviewed) {
    addUnit({ kind: "annotation", id: entry.record.id, language: entry.record.language },
      serializeEvidence(entry.record));
    if (entry.confirmation) {
      addUnit({ kind: "review", id: entry.confirmation.record.id },
        serializeEvidence(entry.confirmation.record));
    }
  }

  const packed = packTextUnits(units, limitBytes);
  for (const overflow of packed.overflows) {
    todos.push(overflowTodo(overflow));
  }
  const groups = buildTextGroups(packed, itemMeta, todos, "note-group");

  // 待确认译注单独成组：同样受真实字节上限与回放等价约束，但带未确认标记、不属于交付组。
  const pendingUnits: PackUnit[] = [];
  const pendingMeta = new Map<string, GroupItem>();
  for (const entry of pending) {
    const meta: GroupItem = { kind: "annotation", id: entry.record.id, language: entry.record.language };
    const key = `${meta.kind}:${meta.id}`;
    pendingUnits.push({ key, kind: meta.kind, id: meta.id, xml: serializeEvidence(entry.record) });
    pendingMeta.set(key, meta);
  }
  const pendingPacked = packTextUnits(pendingUnits, limitBytes);
  for (const overflow of pendingPacked.overflows) {
    todos.push(overflowTodo(overflow));
  }
  const pendingGroups = buildTextGroups(pendingPacked, pendingMeta, todos, "pending-group");

  const packagedBytes = groups.reduce((sum, group) => sum + group.bytes, 0);
  const deliverable = observation !== null && groups.length > 0 && groups.every(group => group.replay.ok)
    && packed.overflows.length === 0;

  return {
    schema: "multilingual-observation-notes/1",
    limitBytes,
    observation: observation ? {
      id: observation.id, kind: "capture" as const, label: observation.label,
      digest: observationDigest!, session: observation.session, from: observation.from, to: observation.to,
      origins: observationOrigins,
    } : null,
    reviewed, pending, rejected, groups, pendingGroups, todos,
    totals: { annotationRecords, reviewed: reviewed.length, pending: pending.length, rejected: rejected.length,
      groups: groups.length, pendingGroups: pendingGroups.length, packagedBytes, todoCount: todos.length },
    deliverable,
  };
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** 生成可直接用浏览器打开的独立观看页（UTF-8，重音字符原样保留）。 */
export function renderGroupHtml(group: TextGroup, plan: NotePlan,
    tone: "reviewed" | "pending" = "reviewed"): string {
  const entries = tone === "pending" ? plan.pending : plan.reviewed;
  const entryById = new Map(entries.map(entry => [entry.record.id, entry]));
  const reviewById = new Map<string, ReviewConfirmation>();
  for (const entry of plan.reviewed) {
    if (entry.confirmation) {
      reviewById.set(entry.confirmation.record.id, entry.confirmation);
    }
  }
  const toneLabel = tone === "pending" ? "待确认译注文本组（未经独立复核，不得作为已审核教学内容交付）" : "已审核教学文本组";
  const blocks: string[] = [];
  blocks.push(`<article class="group ${tone}">`);
  blocks.push(`<header><h1>${toneLabel} ${group.index}</h1>`);
  blocks.push(`<p class="meta">包标识 ${escapeHtml(group.id)} · 真实字节 ${group.bytes} / 上限 ${plan.limitBytes}`
    + ` · sha256 <code>${escapeHtml(group.digest)}</code></p></header>`);
  if (tone === "pending") {
    blocks.push(`<p class="banner">以下译注尚未取得结论 accepted 且快照逐字匹配的独立复核稿，`
      + `仅作独立观看与待办跟踪；已审核交付包（group-*.xml）不包含这些文本。</p>`);
  }
  if (plan.observation) {
    const obs = plan.observation;
    blocks.push(`<section class="observation" lang="zh"><h2>观测原件 ${escapeHtml(obs.id)}</h2>`
      + `<p class="label">${escapeHtml(obs.label)}</p>`
      + `<p class="meta">时段 ${obs.from}–${obs.to} · 会话 ${escapeHtml(obs.session)} · 规范指纹 <code>${escapeHtml(obs.digest)}</code></p></section>`);
  }
  for (const item of group.items) {
    if (item.kind === "annotation") {
      const entry = entryById.get(item.id);
      if (!entry) {
        continue;
      }
      const statusLine = tone === "pending"
        ? `状态：<strong>待独立确认</strong>（${escapeHtml(entry.reasons.join("；"))}）`
        : "状态：已独立审核";
      blocks.push(`<section class="note" lang="${escapeHtml(entry.record.language)}">`
        + `<h2>注记 ${escapeHtml(entry.record.id)} <span class="lang">${escapeHtml(languageDisplay(entry.record.language))}</span></h2>`
        + `<p class="text">${escapeHtml(entry.record.text)}</p>`
        + `<p class="meta">${statusLine} · 版本指纹 <code>${escapeHtml(entry.record.version)}</code></p></section>`);
    } else if (item.kind === "review" && tone === "reviewed") {
      const review = reviewById.get(item.id);
      if (!review) {
        continue;
      }
      const record = review.record;
      const origin = review.origin;
      blocks.push(`<section class="review"><h2>复核稿 ${escapeHtml(record.id)}</h2>`
        + `<p class="text">${escapeHtml(record.text)}</p>`
        + `<p class="meta">复核人 ${escapeHtml(record.observer)} · 时刻 ${record.at} · 结论 ${record.outcome}`
        + ` · 快照 <code>${escapeHtml(record.snapshot)}</code>`
        + (origin ? ` · 原件位置 ${escapeHtml(origin.origin)}#${origin.ordinal} 字节 [${origin.from}, ${origin.to})` : "")
        + `</p></section>`);
    }
  }
  blocks.push(`</article>`);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${tone === "pending" ? "待确认译注" : "教学文本组"} ${group.index} · ${escapeHtml(plan.observation?.id ?? group.id)}</title>
<style>
body{font-family:"Noto Sans CJK SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;line-height:1.7;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1c2330}
section{border:1px solid #d7dce5;border-radius:.6rem;padding:1rem 1.2rem;margin:1rem 0;background:#fcfdff}
.group.pending{border-left:.4rem solid #b8860b}
.banner{background:#fff6e0;border:1px solid #e3c878;border-radius:.5rem;padding:.7rem 1rem;color:#6b4e00}
h1{font-size:1.4rem} h2{font-size:1.05rem;margin:.2rem 0 .6rem}
.text{white-space:pre-wrap;font-size:1.05rem} .meta{color:#5b6472;font-size:.85rem;word-break:break-all}
.lang{font-size:.8rem;color:#0b5cad;border:1px solid #b9d6f2;border-radius:999px;padding:.05rem .6rem;margin-left:.4rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
</style>
</head>
<body>
${blocks.join("\n")}
</body>
</html>
`;
}

export function renderTodoMarkdown(plan: NotePlan): string {
  const lines: string[] = [];
  lines.push("# 多语言教学注记包待办");
  lines.push("");
  lines.push(`- 任务：${plan.schema}`);
  lines.push(`- 单包真实字节上限：**${plan.limitBytes} B（512 KiB = 512 × 1024）**`);
  lines.push(`- 观测：${plan.observation ? `${plan.observation.id}（${plan.observation.label}）` : "未找到唯一观测"}`);
  lines.push(`- 已审核文本组：${plan.totals.groups} 个，合计 ${plan.totals.packagedBytes} B；`
    + `已审核注记 ${plan.totals.reviewed}，待确认译注 ${plan.totals.pending}（独立待看组 ${plan.totals.pendingGroups} 个），`
    + `排除的无效说明 ${plan.totals.rejected}`);
  lines.push(`- 可交付（deliverable）：${plan.deliverable ? "是" : "否"}`);
  lines.push("");
  lines.push(`## 待办清单（${plan.todos.length}）`);
  lines.push("");
  if (!plan.todos.length) {
    lines.push("无待办：所有注记均已独立确认，所有文本组均在上限内并回放一致。");
  }
  plan.todos.forEach((todo, index) => {
    lines.push(`${index + 1}. **[${todo.code}]**（${todo.severity}）${todo.subject}`);
    lines.push(`   - ${todo.message}`);
    if (todo.code === "packet-unit-too-large") {
      lines.push(`   - 上限 ${todo.limitBytes} B；实际需要 ${todo.requiredBytes} B；超出 ${todo.excessBytes} B`);
    }
    if (todo.code === "wrong-version") {
      lines.push(`   - 期望指纹 ${todo.expectedVersion ?? ""}`);
      lines.push(`   - 实际版本 ${todo.actualVersion ?? ""}`);
    }
    if (todo.code === "packet-replay-failed") {
      lines.push(`   - ${todo.reasons.join("；")}`);
    }
  });
  lines.push("");
  lines.push("## 已审核交付组字节台账（group-*.xml）");
  lines.push("");
  lines.push("| 组 | 字节 | 上限 | sha256 | 单元 |");
  lines.push("| --- | ---: | ---: | --- | --- |");
  for (const group of plan.groups) {
    lines.push(`| ${group.index} | ${group.bytes} | ${plan.limitBytes} | \`${group.digest}\` | ${group.units.map(u => u.id).join(", ")} |`);
  }
  lines.push("");
  if (plan.pendingGroups.length) {
    lines.push("## 待确认译注独立组（pending-group-*.xml / .html，非交付内容）");
    lines.push("");
    lines.push("| 组 | 字节 | 上限 | sha256 | 译注 |");
    lines.push("| --- | ---: | ---: | --- | --- |");
    for (const group of plan.pendingGroups) {
      lines.push(`| ${group.index} | ${group.bytes} | ${plan.limitBytes} | \`${group.digest}\` | ${group.units.map(u => u.id).join(", ")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** 把每个文本组写成独立 XML + 可直接打开的 HTML，并落盘 plan.json 与 TODO.md。 */
export async function writePlanArtifacts(outDir: string, plan: NotePlan): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const files: string[] = [];
  const writeGroup = (group: TextGroup, prefix: string, tone: "reviewed" | "pending") => {
    const base = `${prefix}-${String(group.index).padStart(3, "0")}`;
    const xmlPath = join(outDir, `${base}.xml`);
    const htmlPath = join(outDir, `${base}.html`);
    return Promise.all([
      writeFile(xmlPath, group.xml, "utf8"),
      writeFile(htmlPath, renderGroupHtml(group, plan, tone), "utf8"),
    ]).then(() => [xmlPath, htmlPath]);
  };
  for (const group of plan.groups) {
    files.push(...await writeGroup(group, "group", "reviewed"));
  }
  for (const group of plan.pendingGroups) {
    files.push(...await writeGroup(group, "pending-group", "pending"));
  }
  await writeFile(join(outDir, "plan.json"), JSON.stringify(plan, null, 2) + "\n", "utf8");
  await writeFile(join(outDir, "TODO.md"), renderTodoMarkdown(plan), "utf8");
  files.push(join(outDir, "plan.json"), join(outDir, "TODO.md"));
  return files;
}
