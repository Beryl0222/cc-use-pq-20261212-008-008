import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { full, project } from "./fixtures.js";
import { fingerprint, type Annotation, type Evidence, type ReviewDraft } from "../src/observations/schema.js";
import { hash } from "../src/xml/tokenizer.js";

export const SCENARIO_ID = "pq-20261212-008-008";
export const SCENARIO_FOLDER = SCENARIO_ID;

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 复核场景的真实数据目录（仓库内 examples/pq-20261212-008-008）。
 * 编译产物在 dist/examples 下，向上两级回到仓库根；直接以源码运行时则就地取目录。
 */
export function resolveScenarioDir(): string {
  const candidates = [
    join(here, "..", "..", "examples", SCENARIO_FOLDER),
    join(here, SCENARIO_FOLDER),
  ];
  return candidates.find(path => existsSync(path)) ?? candidates[0]!;
}

export const SCENARIO_DIR = resolveScenarioDir();

/**
 * 同一笔观测 moon 的多语言注记场景：
 * - 中文注记 anno-zh-moon 有独立 accepted 复核稿（快照逐字匹配），属于已审核内容；
 * - 法语注记 anno-fr-moon 使用带重音字符，且没有任何独立复核，属于待确认译注；
 * - anno-xx-moon 使用未知语言；anno-zh-stale 引用错误版本指纹；二者都不得充数；
 * - review-zh-moon 是同一条复核稿的文案，可在任意读取小块下等价重组。
 */
export function notesProject() {
  const base = project();

  const zhNote: Annotation = {
    kind: "annotation",
    id: "anno-zh-moon",
    observation: base.capture.id,
    language: "zh",
    state: "confirmed",
    version: fingerprint(base.capture),
    text: "中文注记：月海 & 土星同框，雨海纹理清晰、信号 72；本条注记已经独立复核稿逐字确认，可进入教学包。",
  };

  const frNote: Annotation = {
    kind: "annotation",
    id: "anno-fr-moon",
    observation: base.capture.id,
    language: "fr",
    state: "pending",
    version: fingerprint(base.capture),
    text: "Traduction française provisoire : « Mer de la Pluie et Saturne » ; ciel clair (clarté 79 %), "
      + "observation de décembre, lumière rasante sur les cratères.",
  };

  const unknownLanguageNote: Annotation = {
    kind: "annotation",
    id: "anno-xx-moon",
    observation: base.capture.id,
    language: "xx",
    state: "pending",
    version: fingerprint(base.capture),
    text: "Unknown-language placeholder that must never be counted as a teaching note.",
  };

  const staleVersionNote: Annotation = {
    kind: "annotation",
    id: "anno-zh-stale",
    observation: base.capture.id,
    language: "zh",
    state: "confirmed",
    version: hash(SCENARIO_ID + "-wrong-version"),
    text: "中文注记（旧版本）：此说明引用了错误的观测指纹，属于错误版本说明，不能充数。",
  };

  const zhReview: ReviewDraft = {
    kind: "review",
    id: "review-zh-moon",
    target: zhNote.id,
    observer: base.authorize.educator,
    at: base.captureReview.at,
    outcome: "accepted",
    snapshot: fingerprint(zhNote),
    text: "复核稿：已将中文注记逐字对照 field-log 中 moon 观测原件的规范指纹与真实字节范围，"
      + "文案一致、复核人具备独立授课授权；同意编入按真实字节计量的 512 KiB 教学转交包。"
      + "法语译注 anno-fr-moon 尚未经过独立确认，不得随已审核包交付。",
  };

  const sources: Record<string, Evidence[]> = {
    "class-log": [base.session, base.reservation],
    "field-log": [base.capture, base.sky],
    "teacher-log": [base.authorize, base.authorizeGroup, base.captureReview, base.sessionReview],
    "notes-log": [zhNote, frNote, unknownLanguageNote, staleVersionNote, zhReview],
  };

  return { base, zhNote, frNote, unknownLanguageNote, staleVersionNote, zhReview, sources };
}

/** 把场景写成每个来源一个真实 UTF-8 XML 文件（与台账同方言，可被 CLI 直接读取）。 */
export async function writeNoteScenario(dir: string = SCENARIO_DIR): Promise<string[]> {
  const scenario = notesProject();
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (const [source, rows] of Object.entries(scenario.sources)) {
    const path = join(dir, `${source}.xml`);
    await writeFile(path, full(rows), "utf8");
    files.push(path);
  }
  return files;
}

// 允许 `node dist/examples/notes-scenario.js [dir]` 重新生成静态场景文件。
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const target = process.argv[2] ?? SCENARIO_DIR;
  const written = await writeNoteScenario(target);
  console.log(JSON.stringify({ scenario: SCENARIO_ID, dir: target, written }, null, 2));
}
