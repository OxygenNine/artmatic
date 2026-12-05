import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

/**
 * 新闻稿。
 *
 * 与 `docs` 分开是刻意的：文档进侧栏、进搜索索引、按目录自动排序；新闻是按
 * 日期倒序的一串一次性文章，两者除了「都是 markdown」没有共同点。混在一起
 * 的代价是每篇发布稿都要在 frontmatter 里写一份 `sidebar: hidden`。
 */
const news = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/news' }),
  schema: ({ image }) =>
    z.object({
      /** 版本号。列表卡片与页面标题都用它。 */
      version: z.string(),
      title: z.string(),
      date: z.coerce.date(),
      /** 列表卡片上的一段话。 */
      summary: z.string(),
      /** 正文开头的大字导语。 */
      lede: z.string(),
      /** 页顶通栏图。 */
      banner: image(),
      /** 列表卡片缩略图（省略 = 用 banner）。 */
      cover: image().optional(),
      /** 没写完的稿子：`true` 时不进列表、不生成页面。 */
      draft: z.boolean().default(false),
    }),
});

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  news,
};
