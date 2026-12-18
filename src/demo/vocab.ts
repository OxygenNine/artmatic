/**
 * vocab.ts — 范例库的检索词表与匹配逻辑（纯函数，UI / Agent / CLI 共用）。
 *
 * 检索键按 `look-library-plan` 的约定：
 *  - `when` 情境（这张画面要放在片子的什么位置 / 承担什么任务）
 *  - `mood` 气质（视觉 temperament，不是特效名）
 *  - `tags` 具体技法（可以参考什么），不再写 bake / sim / realtime 这类引擎名
 *  - `palette` 配色口径（黑白控制变量 / 彩色）
 *
 * 所有筛选值都接受规范值或中英文别名（例如 when: "标题卡" = title-card）。
 * 别名表放在 `vocab-data.json`（数据不是界面文案，也不该被中文落查当成文案）。
 * 输入非法时退回普通归一化匹配，不静默丢弃条件。
 */

import type { MessageKey } from '../i18n/locales';
import vocabRaw from './vocab-data.json?raw';

export type DemoPalette = 'mono' | 'color';

export interface DemoVocabTerm {
  value: string;
  labelKey: MessageKey;
  /** 中英文别名：给筛选归一化与自由词命中用（规范值本身自动加入）。 */
  aliases: readonly string[];
}

interface VocabData {
  when: Record<string, string[]>;
  mood: Record<string, string[]>;
  palette: Record<string, string[]>;
  tags: Record<string, string[]>;
}

const VOCAB_DATA = JSON.parse(vocabRaw) as VocabData;

const WHEN_LABELS: Record<string, MessageKey> = {
  'type-only': 'app.demoWhenTypeOnly',
  'shape-only': 'app.demoWhenShapeOnly',
  'footage-bg': 'app.demoWhenFootageBg',
  'footage-subject': 'app.demoWhenFootageSubject',
  'title-card': 'app.demoWhenTitleCard',
  'lyrics-space': 'app.demoWhenLyricsSpace',
  transition: 'app.demoWhenTransition',
  color: 'app.demoWhenColor',
  rhythm: 'app.demoWhenRhythm',
};

const MOOD_LABELS: Record<string, MessageKey> = {
  minimal: 'app.demoMoodMinimal',
  bold: 'app.demoMoodBold',
  graphic: 'app.demoMoodGraphic',
  editorial: 'app.demoMoodEditorial',
  classical: 'app.demoMoodClassical',
  cinematic: 'app.demoMoodCinematic',
  dark: 'app.demoMoodDark',
  bright: 'app.demoMoodBright',
  energetic: 'app.demoMoodEnergetic',
  retro: 'app.demoMoodRetro',
};

const PALETTE_LABELS: Record<string, MessageKey> = {
  mono: 'app.demoPaletteMono',
  color: 'app.demoPaletteColor',
};

function buildTerms(
  values: Record<string, string[]>,
  labels: Record<string, MessageKey>,
): readonly DemoVocabTerm[] {
  return Object.entries(values).map(([value, aliases]) => ({
    value,
    labelKey: labels[value]!,
    aliases,
  }));
}

export const DEMO_WHEN_TERMS = buildTerms(VOCAB_DATA.when, WHEN_LABELS);
export const DEMO_MOOD_TERMS = buildTerms(VOCAB_DATA.mood, MOOD_LABELS);
export const DEMO_PALETTE_TERMS = buildTerms(VOCAB_DATA.palette, PALETTE_LABELS);

/** 技法的中英文别名（规范值本身自动可查）。没收录的 tag 按原样归一化匹配。 */
const TAG_ALIASES: Record<string, readonly string[]> = VOCAB_DATA.tags;

export function normalizeDemoTerm(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-');
}

type FacetKind = 'when' | 'mood' | 'palette';

function buildAliasIndex(terms: readonly DemoVocabTerm[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const term of terms) {
    map.set(normalizeDemoTerm(term.value), term.value);
    for (const alias of term.aliases) {
      const key = normalizeDemoTerm(alias);
      if (!map.has(key)) map.set(key, term.value);
    }
  }
  return map;
}

const WHEN_INDEX = buildAliasIndex(DEMO_WHEN_TERMS);
const MOOD_INDEX = buildAliasIndex(DEMO_MOOD_TERMS);
const PALETTE_INDEX = buildAliasIndex(DEMO_PALETTE_TERMS);

function buildTagIndex(): Map<string, string> {
  const map = new Map<string, string>();
  for (const [canonical, aliases] of Object.entries(TAG_ALIASES)) {
    map.set(normalizeDemoTerm(canonical), canonical);
    for (const alias of aliases) {
      const key = normalizeDemoTerm(alias);
      if (!map.has(key)) map.set(key, canonical);
    }
  }
  return map;
}

const TAG_INDEX = buildTagIndex();

function termsOf(kind: FacetKind): readonly DemoVocabTerm[] {
  return kind === 'when' ? DEMO_WHEN_TERMS : kind === 'mood' ? DEMO_MOOD_TERMS : DEMO_PALETTE_TERMS;
}

function indexOf(kind: FacetKind): Map<string, string> {
  return kind === 'when' ? WHEN_INDEX : kind === 'mood' ? MOOD_INDEX : PALETTE_INDEX;
}

/** 把任意中英文别名归一成规范值；未知值返回 null。 */
export function canonicalFacetValue(kind: FacetKind, raw: string): string | null {
  const key = normalizeDemoTerm(raw);
  if (!key) return null;
  return indexOf(kind).get(key) ?? null;
}

export function canonicalTag(raw: string): string | null {
  const key = normalizeDemoTerm(raw);
  if (!key) return null;
  return TAG_INDEX.get(key) ?? null;
}

export function vocabTerm(kind: FacetKind, value: string): DemoVocabTerm | undefined {
  const canonical = canonicalFacetValue(kind, value) ?? normalizeDemoTerm(value);
  return termsOf(kind).find((t) => t.value === canonical);
}

function aliasTextForFacet(kind: FacetKind, value: string): string {
  const canonical = canonicalFacetValue(kind, value) ?? normalizeDemoTerm(value);
  const term = termsOf(kind).find((t) => t.value === canonical);
  if (!term) return value;
  return [term.value, ...term.aliases].join(' ');
}

function aliasTextForTag(tag: string): string {
  const canonical = canonicalTag(tag) ?? normalizeDemoTerm(tag);
  const aliases = TAG_ALIASES[canonical] ?? [];
  return [tag, canonical, ...aliases].join(' ');
}

export interface DemoSearchable {
  id: string;
  title: string;
  description: string;
  when: readonly string[];
  mood: readonly string[];
  tags: readonly string[];
  palette?: string | null;
}

export interface DemoQuery {
  q?: string;
  when?: string;
  mood?: string;
  tags?: readonly string[];
  palette?: string;
}

function queryTerms(q: string | undefined): string[] {
  const raw = (q ?? '').normalize('NFKC').trim().toLowerCase();
  if (!raw) return [];
  return raw
    .split(/\s+/)
    .map((x) => x.replace(/_/g, '-'))
    .filter(Boolean);
}

function metaFacetCanonical(kind: FacetKind, meta: DemoSearchable): string[] {
  const values =
    kind === 'when' ? meta.when : kind === 'mood' ? meta.mood : meta.palette ? [meta.palette] : [];
  return values.map((v) => canonicalFacetValue(kind, v) ?? normalizeDemoTerm(v));
}

function metaTagCanonical(meta: DemoSearchable): string[] {
  return meta.tags.map((t) => canonicalTag(t) ?? normalizeDemoTerm(t));
}

/** 自由词 / 结构化筛选统一判定：显式维度和 q 的每个词都必须命中。 */
export function demoMatchesQuery(meta: DemoSearchable, query: DemoQuery): boolean {
  const when = (query.when ?? '').trim();
  if (when) {
    const want = canonicalFacetValue('when', when) ?? normalizeDemoTerm(when);
    if (!metaFacetCanonical('when', meta).includes(want)) return false;
  }
  const mood = (query.mood ?? '').trim();
  if (mood) {
    const want = canonicalFacetValue('mood', mood) ?? normalizeDemoTerm(mood);
    if (!metaFacetCanonical('mood', meta).includes(want)) return false;
  }
  const palette = (query.palette ?? '').trim();
  if (palette) {
    const want = canonicalFacetValue('palette', palette) ?? normalizeDemoTerm(palette);
    if (!metaFacetCanonical('palette', meta).includes(want)) return false;
  }
  if ((query.tags ?? []).length > 0) {
    const own = new Set(metaTagCanonical(meta));
    for (const raw of query.tags ?? []) {
      const want = canonicalTag(raw) ?? normalizeDemoTerm(raw);
      if (!want || !own.has(want)) return false;
    }
  }
  const terms = queryTerms(query.q);
  if (terms.length === 0) return true;
  const hay = searchHaystack(meta);
  for (const term of terms) {
    if (
      !hay.title.includes(term) &&
      !hay.id.includes(term) &&
      !hay.facets.includes(term) &&
      !hay.desc.includes(term)
    ) {
      return false;
    }
  }
  return true;
}

export function scoreDemoQuery(meta: DemoSearchable, query: DemoQuery): number {
  const terms = queryTerms(query.q);
  if (terms.length === 0) return 1;
  const hay = searchHaystack(meta);
  let score = 0;
  for (const term of terms) {
    if (hay.title.includes(term)) score += 8;
    if (hay.id.includes(term)) score += 4;
    if (hay.facets.includes(term)) score += 3;
    if (hay.desc.includes(term)) score += 1;
  }
  return score;
}

function searchHaystack(meta: DemoSearchable): {
  title: string;
  id: string;
  facets: string;
  desc: string;
} {
  const facetParts = [
    ...meta.when.map((v) => aliasTextForFacet('when', v)),
    ...meta.mood.map((v) => aliasTextForFacet('mood', v)),
    ...meta.tags.map((v) => aliasTextForTag(v)),
    ...(meta.palette ? [aliasTextForFacet('palette', meta.palette)] : []),
  ];
  return {
    title: meta.title.trim().toLowerCase(),
    id: meta.id.trim().toLowerCase(),
    facets: facetParts.join(' ').toLowerCase(),
    desc: meta.description.trim().toLowerCase(),
  };
}

export interface DemoFacets {
  when: string[];
  mood: string[];
  tags: string[];
  palette: string[];
}

/** 全库可用筛选值（规范值、升序），让 Agent 先看到词表再筛选。 */
export function collectDemoFacets(metas: readonly DemoSearchable[]): DemoFacets {
  const when = new Set<string>();
  const mood = new Set<string>();
  const tags = new Set<string>();
  const palette = new Set<string>();
  for (const meta of metas) {
    for (const v of meta.when) when.add(canonicalFacetValue('when', v) ?? normalizeDemoTerm(v));
    for (const v of meta.mood) mood.add(canonicalFacetValue('mood', v) ?? normalizeDemoTerm(v));
    for (const v of meta.tags) tags.add(canonicalTag(v) ?? normalizeDemoTerm(v));
    if (meta.palette) {
      palette.add(canonicalFacetValue('palette', meta.palette) ?? normalizeDemoTerm(meta.palette));
    }
  }
  return {
    when: [...when].sort(),
    mood: [...mood].sort(),
    tags: [...tags].sort(),
    palette: [...palette].sort(),
  };
}

/** 供测试 / 诊断：所有规范值列表。 */
export const DEMO_VOCAB = {
  when: DEMO_WHEN_TERMS.map((t) => t.value),
  mood: DEMO_MOOD_TERMS.map((t) => t.value),
  palette: DEMO_PALETTE_TERMS.map((t) => t.value),
} as const;
