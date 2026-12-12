import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "../src/main.js";
import { readLog } from "../src/xml/ledger-reader.js";
import { fingerprint, serializeEvidence, type Annotation, type ReviewDraft } from "../src/observations/schema.js";
import { hash } from "../src/xml/tokenizer.js";
import { logs, project } from "../examples/fixtures.js";
import { notesProject, resolveScenarioDir, writeNoteScenario } from "../examples/notes-scenario.js";
import {
  NOTE_PACKET_LIMIT_BYTES,
  documentByteLength,
  packTextUnits,
  planNotePackages,
  renderGroupHtml,
  writePlanArtifacts,
} from "../src/teaching/notes.js";

const SCENARIO = notesProject();

function planOf(chunk: number) {
  return planNotePackages(logs(SCENARIO.sources, chunk), "moon");
}

test("512 KiB is the real-byte constant 524288 and byte accounting counts UTF-8", () => {
  assert.equal(NOTE_PACKET_LIMIT_BYTES, 512 * 1024);
  const accented = "é".repeat(100); // 100 code units/chars but 200 UTF-8 bytes
  assert.equal(accented.length, 100);
  assert.equal(Buffer.byteLength(accented, "utf8"), 200);
  assert.equal(documentByteLength([accented]), 6 + 200 + 7);
});

test("scenario classifies reviewed Chinese note, unconfirmed French translation and invalid fillers", async () => {
  const plan = planOf(1);
  assert.equal(plan.limitBytes, 524288);
  assert.equal(plan.deliverable, true);
  assert.deepEqual(plan.totals, {
    annotationRecords: 4, reviewed: 1, pending: 1, rejected: 2, groups: 1,
    pendingGroups: 1, packagedBytes: plan.groups[0]!.bytes, todoCount: 3,
  });
  assert.equal(plan.reviewed[0]?.record.id, "anno-zh-moon");
  assert.equal(plan.reviewed[0]?.confirmation?.record.id, "review-zh-moon");
  assert.equal(plan.pending[0]?.record.id, "anno-fr-moon");
  assert.match(plan.pending[0]!.record.text, /française|clarté|décembre/);
  assert.deepEqual(plan.rejected.map(row => [row.id, row.reason]).sort(), [
    ["anno-xx-moon", "unknown-language"],
    ["anno-zh-stale", "wrong-version"],
  ]);
  const codes = plan.todos.map(todo => todo.code).sort();
  assert.deepEqual(codes, ["pending-translation-confirmation", "unknown-language", "wrong-version"]);

  const group = plan.groups[0]!;
  assert.deepEqual(group.units.map(unit => unit.id), ["moon", "anno-zh-moon", "review-zh-moon"]);
  assert.equal(group.bytes, Buffer.byteLength(group.xml, "utf8"));
  assert.ok(group.bytes <= 524288);
  assert.equal(group.replay.ok, true, group.replay.reasons.join(";"));
  assert.ok(group.xml.includes("月海 &amp; 土星同框"));
  assert.ok(!group.xml.includes('id="anno-fr-moon"'));
  assert.ok(!group.xml.includes("Traduction française"));

  const pendingGroup = plan.pendingGroups[0]!;
  assert.deepEqual(pendingGroup.units.map(unit => unit.id), ["anno-fr-moon"]);
  assert.equal(pendingGroup.replay.ok, true);
  assert.ok(pendingGroup.xml.includes('id="anno-fr-moon"'));
  assert.ok(pendingGroup.xml.includes("Traduction française provisoire"));
  const pendingHtml = renderGroupHtml(pendingGroup, plan, "pending");
  assert.ok(pendingHtml.includes("待确认译注文本组"));
  assert.ok(pendingHtml.includes("française"));

  const origin = plan.reviewed[0]!.confirmation!.origin!;
  assert.equal(origin.origin, "notes-log");
  assert.equal(origin.ordinal, 5);
  const raw = await readFile(join(resolveScenarioDir(), "notes-log.xml"));
  assert.ok(raw.subarray(origin.from, origin.to).toString("utf8").startsWith("<review "));
  assert.ok(raw.subarray(origin.from, origin.to).toString("utf8").endsWith("</review>"));
});

test("plan output is identical for every read chunk size, including one-byte feeds", () => {
  const baseline = JSON.stringify(planOf(1));
  for (const chunk of [2, 3, 5, 7, 13, 64, 127, 256, 1024, 4096, 16384]) {
    const plan = planOf(chunk);
    assert.equal(JSON.stringify(plan), baseline, `chunk size ${chunk} must be equivalent`);
  }
});

test("every two-way byte cut of the scenario ledger parses to the same records", async () => {
  const raw = await readFile(join(resolveScenarioDir(), "notes-log.xml"));
  const whole = readLog("notes-log", [raw]);
  assert.equal(whole.rejected, 0);
  for (let at = 0; at <= raw.length; at++) {
    const cut = readLog("notes-log", [raw.subarray(0, at), raw.subarray(at)]);
    assert.equal(cut.rejected, 0, `cut ${at} rejected`);
    assert.deepEqual(cut.entries, whole.entries, `cut ${at} changed the parsed records`);
  }
});

test("multibyte and entity spans split across feeds reassemble to the exact text", () => {
  const encoded = Buffer.from(
    "<log><annotation id='cut-fr' observation='moon' language='fr' state='pending' version='"
    + "0000000000000000000000000000000000000000000000000000000000000000'>"
    + "Référence: é è ç à î ô &amp; &#xE9; 🌙</annotation></log>", "utf8");
  const target = "Référence: é è ç à î ô & é 🌙";
  const special = encoded.indexOf(Buffer.from("é", "utf8"));
  const entity = encoded.indexOf(Buffer.from("&amp;", "utf8"));
  const numericEntity = encoded.indexOf(Buffer.from("&#xE9;", "utf8"));
  for (const cut of [special + 1, special + 2, entity + 1, entity + 3, entity + 5,
    numericEntity + 1, numericEntity + 4, numericEntity + 7]) {
    const result = readLog("cut", [encoded.subarray(0, cut), encoded.subarray(cut)]);
    assert.equal(result.rejected, 0, `cut ${cut} must parse`);
    const record = result.entries[0]!.record;
    assert.equal(record.kind, "annotation");
    if (record.kind === "annotation") {
      assert.equal(record.text, target, `cut ${cut} must preserve multibyte/entity text`);
    }
  }
});

test("packer accepts exactly 524288 bytes and turns 524289 into a one-byte overflow todo", () => {
  const overhead = Buffer.byteLength("<log>\n") + Buffer.byteLength("\n</log>");
  const fit = packTextUnits([{ key: "a:x", kind: "padding", id: "fit", xml: "a".repeat(524288 - overhead) }],
    NOTE_PACKET_LIMIT_BYTES);
  assert.equal(fit.groups.length, 1);
  assert.equal(fit.groups[0]!.bytes, 524288);
  assert.deepEqual(fit.overflows, []);

  const over = packTextUnits([{ key: "a:x", kind: "padding", id: "over", xml: "a".repeat(524289 - overhead) }],
    NOTE_PACKET_LIMIT_BYTES);
  assert.equal(over.groups.length, 0);
  assert.equal(over.overflows.length, 1);
  assert.deepEqual([over.overflows[0]!.requiredBytes, over.overflows[0]!.excessBytes], [524289, 1]);
});

test("greedy grouping delivers every atomic unit in complete groups under the cap", () => {
  const units = [100_000, 400_000, 200_000, 300_000, 50_000].map((size, i) => ({
    key: `p:u${i}`, kind: "padding", id: `u${i}`, xml: "x".repeat(size),
  }));
  const packed = packTextUnits(units, NOTE_PACKET_LIMIT_BYTES);
  assert.ok(packed.groups.length >= 2);
  assert.ok(packed.groups.every(group => group.bytes <= 524288));
  assert.deepEqual(
    packed.groups.flatMap(group => group.units.map(unit => unit.id)).sort(),
    units.map(unit => unit.id).sort(),
  );
  assert.deepEqual(packed.overflows, []);
});

test("large real annotation set is segmented into replayable 512 KiB groups with no loss", () => {
  const base = project();
  const notes: Annotation[] = [];
  const reviews: ReviewDraft[] = [];
  const count = 70;
  for (let i = 0; i < count; i++) {
    const note: Annotation = {
      kind: "annotation", id: `big-note-${String(i).padStart(3, "0")}`, observation: "moon",
      language: i % 3 === 0 ? "fr" : "zh", state: "confirmed", version: fingerprint(base.capture),
      text: `padding-${String(i).padStart(3, "0")}-` + "x".repeat(7800),
    };
    notes.push(note);
    reviews.push({ kind: "review", id: `big-review-${String(i).padStart(3, "0")}`, target: note.id,
      observer: "tutor-one", at: 122, outcome: "accepted", snapshot: fingerprint(note),
      text: `复核稿 ${i}：逐字核对一致。` });
  }
  const sources = { ...base.sources, "big-notes": [...notes, ...reviews] };
  const coarse = planNotePackages(logs(sources, 17), "moon");
  const fine = planNotePackages(logs(sources, 1), "moon");
  assert.equal(coarse.totals.reviewed, count);
  assert.equal(coarse.totals.pending, 0);
  assert.equal(coarse.totals.rejected, 0);
  assert.ok(coarse.groups.length >= 2, "the set must span more than one 512 KiB group");
  assert.ok(coarse.groups.every(group => group.bytes <= NOTE_PACKET_LIMIT_BYTES));
  assert.ok(coarse.groups.every(group => group.replay.ok));
  const packagedIds = new Set(coarse.groups.flatMap(group => group.units.map(unit => unit.id)));
  for (const note of notes) {
    assert.ok(packagedIds.has(note.id), `note ${note.id} must be delivered exactly once`);
    assert.ok(packagedIds.has(`big-review-${note.id.slice(-3)}`), "its review draft must travel with it");
  }
  // 每个组都能独立回放为同样的规范记录。
  for (const group of coarse.groups) {
    const back = readLog("verify-group", [Buffer.from(group.xml, "utf8")]);
    assert.equal(back.rejected, 0);
    assert.equal(back.entries.length, group.units.length);
  }
  // 切分粒度不影响最终组。
  assert.deepEqual(fine.groups.map(group => group.xml), coarse.groups.map(group => group.xml));
  assert.deepEqual(fine.totals, coarse.totals);
});

test("reviewed accented French note renders a standalone UTF-8 HTML view with origin", () => {
  const base = project();
  const fr: Annotation = {
    kind: "annotation", id: "anno-fr-reviewed", observation: "moon", language: "fr", state: "confirmed",
    version: fingerprint(base.capture),
    text: "Référence française : clarté, décembre, çà et là, guillemets « ».",
  };
  const review: ReviewDraft = { kind: "review", id: "review-fr", target: fr.id, observer: "tutor-one",
    at: 122, outcome: "accepted", snapshot: fingerprint(fr), text: "复核法语译注的重音字符与文案。" };
  const plan = planNotePackages(logs({ mini: [base.capture, fr, review] }, 1), "moon");
  assert.equal(plan.reviewed.length, 1);
  const html = renderGroupHtml(plan.groups[0]!, plan);
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<meta charset="utf-8">/);
  assert.ok(html.includes("Référence française : clarté, décembre, çà et là"));
  assert.ok(html.includes("mini#3"));
  assert.match(html, /mini#3 字节 \[\d+, \d+\)/);
});

test("CLI notes without output dir returns the full plan; with out dir writes all artifacts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pq-notes-cli-"));
  try {
    const scenarioDir = join(dir, "scenario");
    await writeNoteScenario(scenarioDir);
    const entries = Object.keys(SCENARIO.sources).map(source =>
      `${source}=${join(scenarioDir, `${source}.xml`)}`);
    const inline = await command(["notes", "1", "moon", ...entries]) as ReturnType<typeof planNotePackages>;
    assert.equal(inline.schema, "multilingual-observation-notes/1");
    assert.equal(inline.deliverable, true);
    assert.equal(inline.groups[0]?.units[0]?.id, "moon");
    assert.ok(typeof inline.groups[0]?.xml === "string");

    const outDir = join(dir, "out");
    const summary = await command(["pack-notes", "1", "moon", outDir, ...entries]) as {
      written: boolean;
      groups: { file: string; replayOk: boolean; bytes: number }[];
      pendingGroups: { file: string; replayOk: boolean; bytes: number }[];
      todos: { code: string }[]; totals: { todoCount: number };
    };
    assert.equal(summary.written, true);
    assert.equal(summary.groups.length, 1);
    assert.equal(summary.groups[0]?.replayOk, true);
    assert.ok(summary.groups[0]!.bytes <= 524288);
    assert.equal(summary.pendingGroups.length, 1);
    assert.equal(summary.pendingGroups[0]?.replayOk, true);
    assert.equal(summary.totals.todoCount, 3);
    for (const name of ["group-001.xml", "group-001.html", "pending-group-001.xml", "pending-group-001.html",
      "plan.json", "TODO.md"]) {
      const bytes = await readFile(join(outDir, name));
      assert.ok(bytes.length > 0, `${name} must exist`);
    }
    const savedPlan = JSON.parse(await readFile(join(outDir, "plan.json"), "utf8")) as ReturnType<typeof planNotePackages>;
    assert.equal(savedPlan.deliverable, true);
    const packet = readLog("cli-group", [await readFile(join(outDir, "group-001.xml"))]);
    assert.equal(packet.rejected, 0);
    assert.equal(packet.entries.length, 3);
    const pendingPacket = readLog("cli-pending", [await readFile(join(outDir, "pending-group-001.xml"))]);
    assert.equal(pendingPacket.rejected, 0);
    assert.equal(pendingPacket.entries.length, 1);
    assert.equal(pendingPacket.entries[0]!.record.id, "anno-fr-moon");

    const missing = await command(["notes", "1", "ghost-observation", ...entries]) as ReturnType<typeof planNotePackages>;
    assert.equal(missing.observation, null);
    assert.equal(missing.deliverable, false);
    assert.ok(missing.todos.some(todo => todo.code === "observation-missing"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("writePlanArtifacts records an exact-byte overflow todo in TODO.md", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pq-notes-todo-"));
  try {
    const plan = planNotePackages(logs(SCENARIO.sources, 1), "moon", { limitBytes: 256 });
    assert.ok(plan.todos.some(todo => todo.code === "packet-unit-too-large" && todo.excessBytes >= 1));
    await writePlanArtifacts(dir, plan);
    const todo = await readFile(join(dir, "TODO.md"), "utf8");
    assert.ok(todo.includes("packet-unit-too-large"));
    assert.ok(todo.includes("上限 256 B"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("conflicting annotation variants are reported once and never silently chosen", () => {
  const conflicted = logs({
    ...SCENARIO.sources,
    extra: [{ ...SCENARIO.zhNote, text: "冲突来源里的另一个中文注记版本，指纹不同。" }],
  }, 1);
  const plan = planNotePackages(conflicted, "moon");
  const disputes = plan.rejected.filter(row => row.id === "anno-zh-moon");
  assert.equal(disputes.length, 1);
  assert.equal(disputes[0]?.reason, "annotation-disputed");
  assert.ok(plan.todos.some(todo => todo.code === "annotation-disputed"));
  const packaged = plan.groups.flatMap(group => group.units.map(unit => unit.id));
  assert.ok(!packaged.includes("anno-zh-moon"), "no conflicted variant may be packaged");
  assert.ok(!packaged.includes("review-zh-moon"), "its confirmation must not travel without the note");
});

test("deterministic digest helper matches sha256 of the canonical group bytes", () => {
  const plan = planOf(1);
  const group = plan.groups[0]!;
  assert.equal(group.digest, hash(group.xml));
  assert.equal(serializeEvidence(SCENARIO.zhNote).length > 0, true);
});
