/**
 * palette-catalog.ts — 内置配色方案的**给 Agent 的描述**（纯数据）。
 *
 * 配色方案只有色值是不够的：模型能读出 `#156082`，读不出这套方案适合什么。
 * 这里每条一句话写「气质 + 适合的题材」，让模型在选色板阶段就能按意图挑，
 * 而不是凭名字或颜色值猜。自定义方案没有目录条目，描述存在方案自己的
 * `description` 字段上。
 *
 * `tests/unit/typography-theme.test.ts` 守卫「每个内置方案都有一条描述」。
 */

import type { TypographyTheme } from './theme';

/** id → 英文描述（给模型读；界面不直接展示）。 */
export const PALETTE_DESCRIPTIONS: Record<string, string> = {
  office: 'Balanced modern Office default: deep navy/teal ink with warm orange and fresh green accents. Safe for corporate explainers, product demos and clean titles.',
  'office-2013': 'Classic Office 2013-2022 blue, orange, grey, gold and green. Neutral and highly legible for documents, slides and infographics.',
  'office-2007': 'Legacy Office 2007 earthy blue, terracotta, olive and muted purple. Warm editorial tone, good for nostalgia and print-style layouts.',
  grayscale: 'Strict greyscale ramp from black to white. Use for typographic, editorial or monochrome looks and let footage provide the only colour.',
  'blue-warm': 'Deep indigo and navy with soft sky blue and cool dusty accents. Calm tech, night-sky or measured documentary mood.',
  blue: 'Clean ocean blues with teal and lime accents on deep navy. Crisp, optimistic product, travel or science look.',
  'blue-ii': 'Aqua and cyan blues with teal accents on cool slate. Digital, glassy, futuristic and data-driven.',
  'blue-green': 'Desaturated slate blue-green with dusty teal and soft blue. Measured, atmospheric and cinematic.',
  green: 'Vegetal greens with lime, teal and ocean accents. Growth, nature, renewable energy and fresh editorial energy.',
  'yellow-green': 'Bright yellow-green to cyan with deep green ink. Spring, playful, energetic and sporty.',
  yellow: 'Warm gold and amber with earthy reds on charcoal. Sunlit, vintage warmth and golden-hour footage.',
  'yellow-orange': 'Soft gold, peach and clay with brown ink. Warm paper, food, craft and retro poster feel.',
  orange: 'Burnt orange, rust and sage on muted forest ink. Autumnal, handcrafted and grounded.',
  'orange-red': 'Terracotta red-orange with warm greys and brown. Bold, earthy and editorial.',
  'red-orange': 'Vivid red-orange and gold with deep burgundy. Loud, urgent, festival and action energy.',
  red: 'Dark steel ink with crimson, amber and muted rose. Dramatic, serious and high-contrast.',
  magenta: 'Hot magenta and purple with cyan and electric blue. Club, neon, pop and music-video energy.',
  violet: 'Muted lavender, slate blue and grey-teal. Soft, atmospheric and ethereal.',
  'violet-ii': 'Rich violet and purple with electric blue and slate. Synthwave, night and retro-future.',
  median: 'Muted dusty blue, terracotta, olive and sand. Balanced neutral for editorial layouts and mixed footage.',
  paper: 'Cream paper ground with sage, gold and soft purple. Print, stationery and calligraphic poster feel.',
  caption: 'Grey base with sky blue, lime, orange and yellow. Clear annotation and caption legibility.',
  slipstream: 'Deep navy with sky blue, cyan, green and orange-red. Energetic glitch, racing and sports look.',
};

/** 一条方案的 Agent 描述（内置查目录，自定义读字段，都没有给空串）。 */
export function paletteDescription(theme: TypographyTheme | null | undefined): string {
  if (!theme) return '';
  return theme.description ?? PALETTE_DESCRIPTIONS[theme.id] ?? '';
}
