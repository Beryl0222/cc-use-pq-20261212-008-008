/**
 * 教学包允许的注记语言登记表。
 *
 * 任务要求“未知语言……不能充数”：只有登记在案的语言代码才可能成为有效注记；
 * 来源里出现的其它语言标签会被分类为 unknown-language 缺陷并进入待办，
 * 不会被编进任何教学文本组，也不会计入注记数量。
 */
export interface LanguageInfo {
  /** 与 XML 属性一致的小写主语言代码（schema 仅接受 2-3 位主码或带子标签形式）。 */
  code: string;
  /** 英文名称，用于机器可读报告。 */
  label: string;
  /** 该语言的本地自称，用于独立观看页面。 */
  native: string;
  /** 是否使用带重音的拉丁字母（本任务的另一语言为法语）。 */
  accentedLatin?: boolean;
}

export const NOTE_LANGUAGES: readonly LanguageInfo[] = [
  { code: "zh", label: "Chinese", native: "中文" },
  { code: "fr", label: "French", native: "Français", accentedLatin: true },
  { code: "es", label: "Spanish", native: "Español", accentedLatin: true },
  { code: "de", label: "German", native: "Deutsch", accentedLatin: true },
  { code: "it", label: "Italian", native: "Italiano", accentedLatin: true },
  { code: "pt", label: "Portuguese", native: "Português", accentedLatin: true },
  { code: "en", label: "English", native: "English" },
  { code: "ja", label: "Japanese", native: "日本語" },
  { code: "ko", label: "Korean", native: "한국어" },
  { code: "ru", label: "Russian", native: "Русский" },
];

const BY_CODE = new Map(NOTE_LANGUAGES.map(info => [info.code, info]));

export function isKnownLanguage(code: string): boolean {
  return BY_CODE.has(code);
}

export function languageInfo(code: string): LanguageInfo | undefined {
  return BY_CODE.get(code);
}

export function languageLabel(code: string): string {
  return BY_CODE.get(code)?.label ?? code;
}

/** 报告中使用的语言展示名，例如 “fr (French / Français)”。 */
export function languageDisplay(code: string): string {
  const info = BY_CODE.get(code);
  return info ? `${code} · ${info.label} · ${info.native}` : code;
}
