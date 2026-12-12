import { hash, limits } from "../xml/tokenizer.js";

export type TableName = "session" | "capture" | "weather" | "audit" | "lecturer" | "reservation";

export interface Session {
  kind: "session";
  id: string;
  classId: string;
  telescope: string;
  starts: number;
  until: number;
  region: string;
  limit: number;
}

export interface Capture {
  kind: "capture";
  id: string;
  session: string;
  from: number;
  to: number;
  label: string;
  signal: number;
  imageDigest: string;
}

export interface Weather {
  kind: "weather";
  id: string;
  telescope: string;
  from: number;
  to: number;
  clarity: number;
  calibrator: string;
}

export interface Audit {
  kind: "audit";
  id: string;
  target: string;
  observer: string;
  at: number;
  outcome: "accepted" | "rejected";
  snapshot: string;
}

export interface Lecturer {
  kind: "lecturer";
  id: string;
  educator: string;
  classId: string;
  scope: "capture" | "session";
  from: number;
  to: number;
}

export interface Reservation {
  kind: "reservation";
  id: string;
  classId: string;
  learner: string;
  session: string;
  created: number;
  seats: number;
}

/**
 * 同一笔观测（capture）的多语言注记。
 * language 必须是教学语言登记表中的已知代码；version 钉住所注观测的规范指纹，
 * 防止把错误版本的说明当作有效注记。state 只是来源自述，是否已审核由 review 记录独立佐证。
 */
export interface Annotation {
  kind: "annotation";
  id: string;
  observation: string;
  language: string;
  state: "confirmed" | "pending";
  version: string;
  text: string;
}

/**
 * 复核稿：一条针对注记（或观测）的独立复核，正文是复核文案本身，
 * snapshot 钉住被复核内容的规范指纹；原件位置由读取层写入的 witness 字节范围给出。
 * 同一条复核稿可以跨越任意读取小块到达，解析结果与一次性读入完全一致。
 */
export interface ReviewDraft {
  kind: "review";
  id: string;
  target: string;
  observer: string;
  at: number;
  outcome: "accepted" | "rejected";
  snapshot: string;
  text: string;
}

export type Evidence = Session | Capture | Weather | Audit | Lecturer | Reservation | Annotation | ReviewDraft;
export type Original = { origin: string; ordinal: number; from: number; to: number; canonical: string };
export type SignedItem<T extends Evidence = Evidence> = { record: T; witnesses: Original[] };

export function code(value: unknown) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,35}$/.test(value)) {
    throw new RangeError("invalid record identifier");
  }
  return value;
}

export function count(value: unknown, lower: number, upper: number, label: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < lower || value > upper) {
    throw new RangeError("invalid " + label);
  }
  return value;
}

function numeric(value: unknown, label: string, lower: number, upper: number) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,8})$/.test(value)) {
    throw new RangeError("invalid " + label);
  }
  return count(Number(value), lower, upper, label);
}

export function digest(value: unknown) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new RangeError("invalid evidence digest");
  }
  return value;
}

/** 注记/复核文案：NFC 归一、去掉元件排版空白，禁止换行与控制字符，按真实 UTF-8 字节限长。 */
export function noteText(raw: string, label: string) {
  const text = raw.trim().normalize("NFC");
  if (!text || /[\n\r\t]/.test(text)) {
    throw new RangeError("invalid " + label + " text");
  }
  if (Buffer.byteLength(text, "utf8") > limits.text) {
    throw new RangeError(label + " text exceeds byte limit");
  }
  return text;
}

function exact(row: Record<string, string>, keys: string[]) {
  if (Object.keys(row).length !== keys.length || !keys.every(k => Object.hasOwn(row, k))) {
    throw new RangeError("unknown fields for record");
  }
}

export function parseEvidence(kind: string, attrs: Record<string, string>, text: string): Evidence {
  const id = code(attrs.id);
  const bodyKinds = kind === "capture" || kind === "annotation" || kind === "review";
  if (!bodyKinds && text.trim().length) {
    throw new RangeError("unexpected record contents");
  }
  if (kind === "session") {
    exact(attrs, ["id", "class", "telescope", "starts", "until", "region", "limit"]);
    const starts = numeric(attrs.starts, "start time", 0, 1_000_000);
    return { kind, id, classId: code(attrs.class), telescope: code(attrs.telescope), starts,
      until: numeric(attrs.until, "end time", starts + 1, 1_000_000), region: code(attrs.region),
      limit: numeric(attrs.limit, "seat limit", 1, 100) };
  }
  if (kind === "capture") {
    exact(attrs, ["id", "session", "from", "to", "signal", "image"]);
    const from = numeric(attrs.from, "capture start", 0, 1_000_000);
    const label = text.trim().normalize("NFC");
    if (!label || Buffer.byteLength(label) > 160 || /[\n\r\t]/u.test(label)) {
      throw new RangeError("invalid capture label");
    }
    return { kind, id, session: code(attrs.session), from, to: numeric(attrs.to, "capture end", from + 1, 1_000_000),
      signal: numeric(attrs.signal, "signal score", 0, 100), imageDigest: digest(attrs.image), label };
  }
  if (kind === "weather") {
    exact(attrs, ["id", "telescope", "from", "to", "clarity", "calibrator"]);
    const from = numeric(attrs.from, "weather start", 0, 1_000_000);
    return { kind, id, telescope: code(attrs.telescope), from,
      to: numeric(attrs.to, "weather end", from + 1, 1_000_000),
      clarity: numeric(attrs.clarity, "clarity score", 0, 100), calibrator: code(attrs.calibrator) };
  }
  if (kind === "audit") {
    exact(attrs, ["id", "target", "observer", "at", "outcome", "snapshot"]);
    const outcome = attrs.outcome;
    if (outcome !== "accepted" && outcome !== "rejected") {
      throw new RangeError("unknown observation approval");
    }
    return { kind, id, target: code(attrs.target), observer: code(attrs.observer),
      at: numeric(attrs.at, "audit minute", 0, 1_000_000), outcome, snapshot: digest(attrs.snapshot) };
  }
  if (kind === "lecturer") {
    exact(attrs, ["id", "educator", "class", "scope", "from", "to"]);
    const from = numeric(attrs.from, "credential start", 0, 1_000_000);
    if (attrs.scope !== "capture" && attrs.scope !== "session") {
      throw new RangeError("unknown teaching authority");
    }
    return { kind, id, educator: code(attrs.educator), classId: code(attrs.class), scope: attrs.scope, from,
      to: numeric(attrs.to, "credential end", from + 1, 1_000_000) };
  }
  if (kind === "reservation") {
    exact(attrs, ["id", "class", "session", "learner", "created", "seats"]);
    return { kind, id, classId: code(attrs.class), session: code(attrs.session), learner: code(attrs.learner),
      created: numeric(attrs.created, "reservation minute", 0, 1_000_000), seats: numeric(attrs.seats, "reserved seats", 1, 12) };
  }
  if (kind === "annotation") {
    exact(attrs, ["id", "observation", "language", "state", "version"]);
    if (attrs.state !== "confirmed" && attrs.state !== "pending") {
      throw new RangeError("invalid annotation confirmation state");
    }
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(attrs.language)) {
      throw new RangeError("invalid annotation language tag");
    }
    return { kind, id, observation: code(attrs.observation), language: attrs.language, state: attrs.state,
      version: digest(attrs.version), text: noteText(text, "annotation") };
  }
  if (kind === "review") {
    exact(attrs, ["id", "target", "observer", "at", "outcome", "snapshot"]);
    if (attrs.outcome !== "accepted" && attrs.outcome !== "rejected") {
      throw new RangeError("unknown review outcome");
    }
    return { kind, id, target: code(attrs.target), observer: code(attrs.observer),
      at: numeric(attrs.at, "review minute", 0, 1_000_000), outcome: attrs.outcome,
      snapshot: digest(attrs.snapshot), text: noteText(text, "review draft") };
  }
  throw new RangeError("unknown observation record");
}

export const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");
const escape = escapeXml;
export function fingerprint(value: Evidence) {
  return hash(serializeEvidence(value));
}

export function serializeEvidence(row: Evidence): string {
  const values: Record<string, string | number> = { id: row.id };
  let body = "";
  if (row.kind === "session") {
    Object.assign(values, { class: row.classId, telescope: row.telescope, starts: row.starts, until: row.until,
      region: row.region, limit: row.limit });
  } else if (row.kind === "capture") {
    Object.assign(values, { session: row.session, from: row.from, to: row.to, signal: row.signal, image: row.imageDigest });
    body = escape(row.label.normalize("NFC"));
  } else if (row.kind === "weather") {
    Object.assign(values, { telescope: row.telescope, from: row.from, to: row.to,
      clarity: row.clarity, calibrator: row.calibrator });
  } else if (row.kind === "audit") {
    Object.assign(values, { target: row.target, observer: row.observer, at: row.at,
      outcome: row.outcome, snapshot: row.snapshot });
  } else if (row.kind === "lecturer") {
    Object.assign(values, { educator: row.educator, class: row.classId, scope: row.scope, from: row.from, to: row.to });
  } else if (row.kind === "reservation") {
    Object.assign(values, { class: row.classId, session: row.session, learner: row.learner, created: row.created, seats: row.seats });
  } else if (row.kind === "annotation") {
    Object.assign(values, { observation: row.observation, language: row.language, state: row.state, version: row.version });
    body = escape(row.text.normalize("NFC"));
  } else {
    Object.assign(values, { target: row.target, observer: row.observer, at: row.at, outcome: row.outcome, snapshot: row.snapshot });
    body = escape(row.text.normalize("NFC"));
  }
  const attrs = Object.keys(values).sort().map(key => " " + key + '="' + escape(String(values[key])) + '"').join("");
  return body ? "<" + row.kind + attrs + ">" + body + "</" + row.kind + ">" : "<" + row.kind + attrs + "/>";
}
