/**
 * system-fonts.ts — 运行系统常见的预装字体候选（纯数据 + 分页）。
 *
 * 这是一张**候选目录**，不是「已安装清单」：控制平面用 `familyRenders()` 逐个
 * 校验之后才排页，缺的字体不会混进样张。不依赖 Local Font Access，所以不需要
 * 用户手势，也不会在首次调用时卡三秒。
 */

import { FONT_SAMPLE_CJK } from '../i18n/locales/zh-CN/typography';

export type FontOs = 'windows' | 'macos' | 'other';
export type FontRole = 'display' | 'text' | 'mono';
export type FontScript = 'cjk' | 'latin';

export interface SystemFontDef {
  family: string;
  role: FontRole;
  scripts: readonly FontScript[];
}

/** 一页 20 族（4 列 × 5 行），比早期的 2×4 紧凑一倍多。 */
export const FONT_PAGE_SIZE = 20;
export const SAMPLE_CJK = FONT_SAMPLE_CJK;
export const SAMPLE_LATIN = 'The quick brown fox 0123';

export const SYSTEM_FONTS_WINDOWS: readonly SystemFontDef[] = [
  { family: 'Microsoft YaHei', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'DengXian', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'SimSun', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'SimHei', role: 'display', scripts: ['cjk', 'latin'] },
  { family: 'KaiTi', role: 'display', scripts: ['cjk', 'latin'] },
  { family: 'FangSong', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Segoe UI', role: 'text', scripts: ['latin'] },
  { family: 'Arial', role: 'text', scripts: ['latin'] },
  { family: 'Georgia', role: 'text', scripts: ['latin'] },
  { family: 'Times New Roman', role: 'text', scripts: ['latin'] },
  { family: 'Bahnschrift', role: 'display', scripts: ['latin'] },
  { family: 'Impact', role: 'display', scripts: ['latin'] },
  { family: 'Consolas', role: 'mono', scripts: ['latin'] },
  { family: 'Cascadia Mono', role: 'mono', scripts: ['latin'] },
  { family: 'Courier New', role: 'mono', scripts: ['latin'] },
];

export const SYSTEM_FONTS_MACOS: readonly SystemFontDef[] = [
  { family: 'PingFang SC', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Hiragino Sans GB', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Heiti SC', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Songti SC', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Kaiti SC', role: 'display', scripts: ['cjk', 'latin'] },
  { family: 'STFangsong', role: 'text', scripts: ['cjk', 'latin'] },
  { family: 'Avenir Next', role: 'display', scripts: ['latin'] },
  { family: 'Helvetica Neue', role: 'text', scripts: ['latin'] },
  { family: 'Georgia', role: 'text', scripts: ['latin'] },
  { family: 'Times', role: 'text', scripts: ['latin'] },
  { family: 'Futura', role: 'display', scripts: ['latin'] },
  { family: 'Optima', role: 'display', scripts: ['latin'] },
  { family: 'Menlo', role: 'mono', scripts: ['latin'] },
  { family: 'Courier New', role: 'mono', scripts: ['latin'] },
];

export function detectFontOs(raw: string | null | undefined): FontOs {
  const s = String(raw ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin') || s.includes('iphone') || s.includes('ipad')) return 'macos';
  return 'other';
}

export function systemFontDefs(os: FontOs): readonly SystemFontDef[] {
  if (os === 'windows') return SYSTEM_FONTS_WINDOWS;
  if (os === 'macos') return SYSTEM_FONTS_MACOS;
  return [];
}

export function fontSampleFor(def: SystemFontDef, custom?: string): string {
  const wanted = custom?.trim();
  if (wanted) return wanted;
  return def.scripts.includes('cjk') ? SAMPLE_CJK : SAMPLE_LATIN;
}

/** 排序：先按推荐角色（标题 → 正文 → 等宽），同角色按本地化族名。 */
export function sortFontDefs(defs: readonly SystemFontDef[]): SystemFontDef[] {
  const rank: Record<FontRole, number> = { display: 0, text: 1, mono: 2 };
  return defs.slice().sort((a, b) => rank[a.role] - rank[b.role] || a.family.localeCompare(b.family));
}

export interface FontPage {
  page: number;
  pageCount: number;
  total: number;
  items: SystemFontDef[];
}

/** 分页。页号越界返回 null（调用方据此报出总页数，而不是静默回到首页）。 */
export function sliceFontPage(defs: readonly SystemFontDef[], pageRaw?: number): FontPage | null {
  const total = defs.length;
  const pageCount = Math.max(1, Math.ceil(total / FONT_PAGE_SIZE));
  const page = pageRaw === undefined ? 1 : Math.trunc(Number(pageRaw));
  if (!Number.isFinite(page) || page < 1 || page > pageCount) return null;
  const from = (page - 1) * FONT_PAGE_SIZE;
  return { page, pageCount, total, items: defs.slice(from, from + FONT_PAGE_SIZE) };
}
