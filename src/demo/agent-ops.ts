/**
 * agent-ops.ts — 范例库的纯逻辑：匹配 / 打分 / 分页（可在 Node 里单测）。
 *
 * 检索键是三组显式标签（`when` 情境 / `mood` 情绪 / `tags` 技法）+ 自由词 `q`。
 * 显式筛选是 AND；`q` 的每个词都必须命中（标题 > id > 标签 > 描述），按分数
 * 降序、同分按 id 升序 —— 排序必须稳定，模型按页翻的时候才不会看到重复行。
 */

import type { DemoMetaView, DemoSearchQuery, DemoSearchView } from '../agent/types';

/** 每页条数。列表很小，但固定分页让 `page` / `pageCount` 有稳定语义。 */
export const DEMO_PAGE_SIZE = 20;

function lower(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

function listOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** 一条元数据的可检索文本（全部小写）。 */
function haystack(meta: DemoMetaView): { title: string; id: string; tags: string; desc: string } {
  return {
    title: lower(meta.title),
    id: lower(meta.id),
    tags: [...listOf(meta.when), ...listOf(meta.mood), ...listOf(meta.tags)].join(' ').toLowerCase(),
    desc: lower(meta.description),
  };
}

export function searchDemos(
  metas: readonly DemoMetaView[],
  query: DemoSearchQuery = {},
): DemoSearchView {
  const q = lower(query.q);
  const when = lower(query.when);
  const mood = lower(query.mood);
  const tags = listOf(query.tags).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];

  const scored: { meta: DemoMetaView; score: number }[] = [];
  for (const meta of metas) {
    if (when && !listOf(meta.when).some((x) => x.toLowerCase() === when)) continue;
    if (mood && !listOf(meta.mood).some((x) => x.toLowerCase() === mood)) continue;
    if (tags.length > 0) {
      const own = new Set(listOf(meta.tags).map((x) => x.toLowerCase()));
      if (!tags.every((t) => own.has(t))) continue;
    }

    let score = terms.length > 0 ? 0 : 1;
    if (terms.length > 0) {
      const hay = haystack(meta);
      let all = true;
      for (const term of terms) {
        let termScore = 0;
        if (hay.title.includes(term)) termScore += 8;
        if (hay.id.includes(term)) termScore += 4;
        if (hay.tags.includes(term)) termScore += 3;
        if (hay.desc.includes(term)) termScore += 1;
        if (termScore === 0) {
          all = false;
          break;
        }
        score += termScore;
      }
      if (!all) continue;
    }
    scored.push({ meta, score });
  }

  scored.sort((a, b) => b.score - a.score || a.meta.id.localeCompare(b.meta.id));

  const total = scored.length;
  const pageCount = Math.max(1, Math.ceil(total / DEMO_PAGE_SIZE));
  const rawPage = Number(query.page ?? 1);
  const wanted = Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1;
  const page = Math.min(Math.max(1, wanted), pageCount);
  const start = (page - 1) * DEMO_PAGE_SIZE;
  const items = scored.slice(start, start + DEMO_PAGE_SIZE).map((x) => x.meta);

  return { items, total, page, pageCount, pageSize: DEMO_PAGE_SIZE, active: null };
}
