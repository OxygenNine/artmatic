import { getCollection, type CollectionEntry } from 'astro:content';

/**
 * 已发布的新闻，按日期倒序。
 *
 * 列表页与动态路由必须用同一份判据：两边各写一次 `filter(!draft)` 的形态是
 * 「列表里有一篇、点进去 404」，而且只在发草稿时才暴露。
 */
export async function publishedNews(): Promise<CollectionEntry<'news'>[]> {
  const all = await getCollection('news', ({ data }) => !data.draft);
  return all.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}
