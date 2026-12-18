/**
 * agent-ops.ts — 范例库的纯逻辑：匹配 / 打分 / 分页（可在 Node 里单测）。
 *
 * 检索键按 `look-library-plan` 的约定：`when` 情境 / `mood` 气质 / `tags` 技法 /
 * `palette` 配色口径，外加自由词 `q`。显式筛选是 AND；`q` 的每个词都必须命中
 * （标题 > id > 标签与别名 > 描述），按分数降序、同分按 id 升序 —— 排序必须稳定，
 * 模型按页翻的时候才不会看到重复行。
 *
 * 所有值都接受中英文别名（见 `vocab.ts`）；结果附带全库可用筛选值 `facets`，
 * 模型不必预先记住词表。
 */

import type { DemoMetaView, DemoSearchQuery, DemoSearchView } from '../agent/types';
import {
  collectDemoFacets,
  demoMatchesQuery,
  scoreDemoQuery,
  type DemoQuery,
} from './vocab';

/** 每页条数。列表很小，但固定分页让 `page` / `pageCount` 有稳定语义。 */
export const DEMO_PAGE_SIZE = 20;

export function searchDemos(
  metas: readonly DemoMetaView[],
  query: DemoSearchQuery = {},
): DemoSearchView {
  const q: DemoQuery = {
    ...(query.q !== undefined ? { q: query.q } : {}),
    ...(query.when !== undefined ? { when: query.when } : {}),
    ...(query.mood !== undefined ? { mood: query.mood } : {}),
    ...(query.tags !== undefined ? { tags: query.tags } : {}),
    ...(query.palette !== undefined ? { palette: query.palette } : {}),
  };

  const scored: { meta: DemoMetaView; score: number }[] = [];
  for (const meta of metas) {
    if (!demoMatchesQuery(meta, q)) continue;
    scored.push({ meta, score: scoreDemoQuery(meta, q) });
  }

  scored.sort((a, b) => b.score - a.score || a.meta.id.localeCompare(b.meta.id));

  const total = scored.length;
  const pageCount = Math.max(1, Math.ceil(total / DEMO_PAGE_SIZE));
  const rawPage = Number(query.page ?? 1);
  const wanted = Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1;
  const page = Math.min(Math.max(1, wanted), pageCount);
  const start = (page - 1) * DEMO_PAGE_SIZE;
  const items = scored.slice(start, start + DEMO_PAGE_SIZE).map((x) => x.meta);

  return {
    items,
    total,
    page,
    pageCount,
    pageSize: DEMO_PAGE_SIZE,
    facets: collectDemoFacets(metas),
    active: null,
  };
}
