import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspace } from "../src/custody/read-files.js";
import { locateOrigin } from "../src/observations/reconcile.js";
import { assess } from "../src/lesson/review.js";
import { readLog } from "../src/xml/ledger-reader.js";
import { escapeXml, type Evidence, type Original } from "../src/observations/schema.js";
import {
  NOTE_PACKET_LIMIT_BYTES,
  packTextUnits,
  planNotePackages,
  writePlanArtifacts,
} from "../src/teaching/notes.js";
import { notesProject, resolveScenarioDir, writeNoteScenario } from "./notes-scenario.js";

const scenarioDir = resolveScenarioDir();
const project = notesProject();
const stationEntries = Object.keys(project.sources).map(source =>
  `${source}=${join(scenarioDir, `${source}.xml`)}`);
const rawNotes = await readFile(join(scenarioDir, "notes-log.xml"));

function signature(plan: ReturnType<typeof planNotePackages>) {
  return JSON.stringify({
    limit: plan.limitBytes,
    observation: plan.observation?.digest ?? null,
    reviewed: plan.reviewed.map(e => [e.record.id, e.record.language, e.confirmation?.record.id ?? null]),
    pending: plan.pending.map(e => [e.record.id, e.record.language, e.reasons]),
    rejected: plan.rejected.map(e => [e.id, e.reason]),
    todos: plan.todos.map(t => t.code),
    groups: plan.groups.map(g => [g.index, g.bytes, g.digest, g.units.map(u => u.key), g.replay.ok]),
    pendingGroups: plan.pendingGroups.map(g => [g.index, g.bytes, g.digest, g.units.map(u => u.key), g.replay.ok]),
    deliverable: plan.deliverable,
  });
}

// 1) 真实 512 KiB 常量。
assert.equal(NOTE_PACKET_LIMIT_BYTES, 512 * 1024, "512 KiB must be 524288 real bytes");

// 2) 以 1 字节读取块办理静态场景（复核稿被切成极多小块）。
const byteAtATime = await workspace(stationEntries, 1);
const plan = planNotePackages(byteAtATime, "moon");
assert.equal(plan.limitBytes, 524288);
assert.equal(plan.deliverable, true);
assert.deepEqual(plan.totals, { annotationRecords: 4, reviewed: 1, pending: 1, rejected: 2,
  groups: 1, pendingGroups: 1, packagedBytes: 1000, todoCount: 3 });
assert.deepEqual(plan.groups[0]?.units.map(u => u.id), ["moon", "anno-zh-moon", "review-zh-moon"]);
const pendingGroup = plan.pendingGroups[0]!;
assert.deepEqual(pendingGroup.units.map(u => u.id), ["anno-fr-moon"]);
assert.equal(pendingGroup.replay.ok, true, pendingGroup.replay.reasons.join(";"));
assert.ok(pendingGroup.xml.includes('id="anno-fr-moon"'));
assert.ok(pendingGroup.xml.includes("Traduction française provisoire"));
const group = plan.groups[0]!;
assert.equal(group.bytes, Buffer.byteLength(group.xml, "utf8"));
assert.ok(group.bytes <= 524288);
assert.equal(group.replay.ok, true, group.replay.reasons.join(";"));
assert.ok(group.xml.includes(escapeXml(project.zhNote.text)), "Chinese note wording must be present canonically");
assert.ok(!group.xml.includes('id="anno-fr-moon"'), "unconfirmed French annotation element must not enter the reviewed group");
assert.ok(!group.xml.includes("Traduction française"), "French note body must not be packaged as reviewed content");
assert.ok(group.xml.includes("anno-fr-moon"), "the reviewed draft wording may still name the pending translation");

// 3) 已审核 / 待确认 / 无效说明分清。
assert.equal(plan.reviewed[0]?.record.id, "anno-zh-moon");
assert.equal(plan.pending[0]?.record.id, "anno-fr-moon");
assert.ok(plan.pending[0]!.record.text.includes("française"));
assert.ok(plan.pending[0]!.record.text.includes("clarté 79"));
assert.ok(plan.pending[0]!.record.text.includes("décembre"));
assert.deepEqual(plan.rejected.map(r => [r.id, r.reason]).sort(), [
  ["anno-xx-moon", "unknown-language"],
  ["anno-zh-stale", "wrong-version"],
]);
assert.ok(plan.todos.some(t => t.code === "pending-translation-confirmation" && t.annotationId === "anno-fr-moon"));
assert.ok(plan.todos.some(t => t.code === "unknown-language"));
assert.ok(plan.todos.some(t => t.code === "wrong-version"));

// 4) 复核原件位置与文案可按真实字节范围复核。
const confirmation = plan.reviewed[0]!.confirmation!;
assert.equal(confirmation.record.id, "review-zh-moon");
assert.equal(confirmation.origin?.origin, "notes-log");
assert.equal(confirmation.origin?.ordinal, 5);
const located = locateOrigin(byteAtATime, "notes-log", 5) as {
  status: string;
  record?: Evidence;
  evidence?: Original;
};
assert.equal(located.status, "verified-record");
const locatedReview = located.record;
const locatedRange = located.evidence;
assert.ok(locatedReview && locatedReview.kind === "review", "notes-log#5 must be the review draft");
assert.ok(locatedRange, "review origin range must be present");
if (locatedReview?.kind !== "review" || !locatedRange) {
  assert.fail("review original must be locatable as verified-record");
}
assert.equal(locatedReview.id, "review-zh-moon");
assert.equal(locatedReview.text, project.zhReview.text, "review wording must match the original");
assert.deepEqual([locatedRange.from, locatedRange.to],
  [confirmation.origin!.from, confirmation.origin!.to]);
const rawText = rawNotes.toString("utf8");
assert.equal(rawText.slice(locatedRange.from, locatedRange.to),
  rawText.slice(confirmation.origin!.from, confirmation.origin!.to));
assert.ok(rawNotes.subarray(locatedRange.from, locatedRange.to).toString("utf8")
  .startsWith("<review "));
assert.ok(rawNotes.subarray(locatedRange.from, locatedRange.to).toString("utf8")
  .endsWith("</review>"));

// 5) 完整业务审核在加入新记录后仍然 ready（回归既有复核体系）。
assert.equal(assess(byteAtATime, "training", 180).status, "ready");

// 6) 任意读取块大小 -> 规划结果完全等价。
const baselineSignature = signature(plan);
for (const chunk of [2, 3, 7, 13, 64, 127, 1024, 4096, 131072]) {
  const collection = await workspace(stationEntries, chunk);
  const other = planNotePackages(collection, "moon");
  assert.equal(signature(other), baselineSignature, `chunk size ${chunk} must give identical plan`);
  assert.deepEqual(other.groups.map(g => g.xml), plan.groups.map(g => g.xml),
    `chunk size ${chunk} group XML must be byte-identical`);
}

// 7) 对 notes-log 原始字节做每一个两态切分（含多字节字符与实体中间），解析完全等价。
const whole = readLog("notes-log", [rawNotes]);
assert.equal(whole.rejected, 0);
for (let at = 0; at <= rawNotes.length; at++) {
  const split = readLog("notes-log", [rawNotes.subarray(0, at), rawNotes.subarray(at)]);
  assert.deepEqual(split.entries, whole.entries, `two-way split at byte ${at} must parse identically`);
  assert.equal(split.rejected, 0, `split at ${at} must not reject`);
}
const accentWord = Buffer.from("française", "utf8");
const accentByte = rawNotes.indexOf(accentWord);
assert.ok(accentByte > 0, "French accented word must exist in the scenario bytes");
// “fran” 占 4 个 ASCII 字节，ç 占 2 个 UTF-8 字节：在 ç 的首字节/中间/末字节处切分。
for (const cut of [accentByte + 4, accentByte + 5, accentByte + 6]) {
  const split = readLog("notes-log", [rawNotes.subarray(0, cut), rawNotes.subarray(cut)]);
  const fr = split.entries.find(row => row.record.id === "anno-fr-moon");
  assert.ok(fr && fr.record.kind === "annotation" && fr.record.text.includes("française"));
}
const entityCut = rawNotes.indexOf(Buffer.from("&amp;", "utf8"));
assert.ok(entityCut > 0);
for (const cut of [entityCut + 1, entityCut + 2, entityCut + 3, entityCut + 4]) {
  const split = readLog("notes-log", [rawNotes.subarray(0, cut), rawNotes.subarray(cut)]);
  const zh = split.entries.find(row => row.record.id === "anno-zh-moon");
  assert.ok(zh && zh.record.kind === "annotation" && zh.record.text.includes("月海 & 土星"));
}

// 8) 512 KiB 边界：恰好 524288 放行；多 1 字节给出精确待办，绝不交半。
const exactBlock = "a".repeat(NOTE_PACKET_LIMIT_BYTES - Buffer.byteLength("<log>\n") - Buffer.byteLength("\n</log>"));
const exactPack = packTextUnits([{ key: "x:exact", kind: "padding", id: "exact", xml: exactBlock }],
  NOTE_PACKET_LIMIT_BYTES);
assert.equal(exactPack.groups.length, 1);
assert.equal(exactPack.groups[0]!.bytes, 524288);
assert.deepEqual(exactPack.overflows, []);
const oneTooManyBlock = "a".repeat(NOTE_PACKET_LIMIT_BYTES - Buffer.byteLength("<log>\n")
  - Buffer.byteLength("\n</log>") + 1);
const overPack = packTextUnits([{ key: "x:big", kind: "padding", id: "big", xml: oneTooManyBlock }],
  NOTE_PACKET_LIMIT_BYTES);
assert.equal(overPack.groups.length, 0);
assert.equal(overPack.overflows.length, 1);
assert.equal(overPack.overflows[0]!.requiredBytes, 524289);
assert.equal(overPack.overflows[0]!.excessBytes, 1);

// 9) 多单元贪心切组不丢任何单元，每组都在真实字节上限内。
const many = [100_000, 400_000, 200_000, 300_000].map((n, i) => ({
  key: `p:u${i}`, kind: "padding", id: `u${i}`, xml: "b".repeat(n),
}));
const multi = packTextUnits(many, NOTE_PACKET_LIMIT_BYTES);
assert.equal(multi.groups.length, 2);
assert.ok(multi.groups.every(g => g.bytes <= 524288));
assert.deepEqual(multi.groups.flatMap(g => g.units.map(u => u.id)).sort(), ["u0", "u1", "u2", "u3"]);
assert.deepEqual(multi.overflows, []);

// 10) 小额度下规划器把“差字节”变成清楚待办而不是残缺包。
const tight = planNotePackages(byteAtATime, "moon", { limitBytes: 200 });
assert.ok(tight.todos.some(t => t.code === "packet-unit-too-large" && t.excessBytes >= 1));
assert.ok(tight.groups.every(g => g.bytes <= 200));

// 11) 落盘产物：XML/HTML/plan/TODO 齐全，HTML 可独立观看且带 charset 与原件位置。
const outDir = await mkdtemp(join(tmpdir(), "pq-notes-accept-"));
try {
  const files = await writePlanArtifacts(outDir, plan);
  assert.ok(files.some(path => path.endsWith("group-001.xml")));
  assert.ok(files.some(path => path.endsWith("group-001.html")));
  assert.ok(files.some(path => path.endsWith("pending-group-001.xml")));
  assert.ok(files.some(path => path.endsWith("pending-group-001.html")));
  assert.ok(files.some(path => path.endsWith("plan.json")));
  assert.ok(files.some(path => path.endsWith("TODO.md")));
  const html = await readFile(join(outDir, "group-001.html"), "utf8");
  assert.match(html, /<meta charset="utf-8">/);
  assert.ok(html.includes(escapeXml(project.zhNote.text)), "HTML must show the Chinese wording escaped");
  assert.ok(html.includes(project.zhReview.text.replaceAll("&", "&amp;")), "HTML must show the review wording");
  assert.ok(html.includes("notes-log#5"));
  assert.match(html, /notes-log#5 字节 \[\d+, \d+\)/, "HTML must show the review original byte range");
  const todo = await readFile(join(outDir, "TODO.md"), "utf8");
  assert.ok(todo.includes("524288"));
  assert.ok(todo.includes("pending-translation-confirmation"));
  const back = readLog("handoff-group", [await readFile(join(outDir, "group-001.xml"))]);
  assert.equal(back.rejected, 0);
  assert.equal(back.entries.length, 3);
  const pendingXml = await readFile(join(outDir, "pending-group-001.xml"), "utf8");
  const pendingBack = readLog("pending-group", [Buffer.from(pendingXml, "utf8")]);
  assert.equal(pendingBack.rejected, 0);
  assert.equal(pendingBack.entries.length, 1);
  assert.equal(pendingBack.entries[0]!.record.id, "anno-fr-moon");
  const pendingHtml = await readFile(join(outDir, "pending-group-001.html"), "utf8");
  assert.match(pendingHtml, /<meta charset="utf-8">/);
  assert.ok(pendingHtml.includes("待确认译注文本组"));
  assert.ok(pendingHtml.includes("française"));
  assert.ok(pendingHtml.includes("不得作为已审核教学内容交付"));
} finally {
  await rm(outDir, { recursive: true, force: true });
}

// 12) 生成器可复现静态场景文件。
const regenerated = await mkdtemp(join(tmpdir(), "pq-notes-gen-"));
try {
  const written = await writeNoteScenario(regenerated);
  assert.equal(written.length, 4);
  for (const source of Object.keys(project.sources)) {
    const a = await readFile(join(regenerated, `${source}.xml`));
    const b = await readFile(join(scenarioDir, `${source}.xml`));
    assert.ok(a.equals(b), `${source}.xml must match checked-in scenario`);
  }
} finally {
  await rm(regenerated, { recursive: true, force: true });
}

// 13) 未知观测给出明确阻断待办，而不是抛栈或编造内容。
const missing = planNotePackages(byteAtATime, "ghost-observation");
assert.equal(missing.observation, null);
assert.equal(missing.deliverable, false);
assert.ok(missing.todos.some(t => t.code === "observation-missing"));

console.log(JSON.stringify({
  ok: true,
  scenario: "pq-20261212-008-008",
  limitBytes: NOTE_PACKET_LIMIT_BYTES,
  chunkEquivalence: [1, 2, 3, 7, 13, 64, 127, 1024, 4096, 131072],
  byteCutsTested: rawNotes.length + 1,
  plan: {
    deliverable: plan.deliverable,
    groups: plan.groups.map(g => ({ index: g.index, bytes: g.bytes, digest: g.digest, units: g.units.map(u => u.id) })),
    totals: plan.totals,
    todos: plan.todos.map(t => ({ code: t.code, subject: t.subject })),
    reviewOrigin: confirmation.origin,
  },
  boundary: { exactFitBytes: exactPack.groups[0]?.bytes, oneByteOverRequired: overPack.overflows[0]?.requiredBytes,
    oneByteOverExcess: overPack.overflows[0]?.excessBytes },
}, null, 2));
