/**
 * thumbnails.ts — 三套预渲染缩略图的 URL 索引（选择器与 Agent 共用）。
 *
 * glob 只留这一份：UI 的 `thumb-assets.ts` 与 Agent 的联系表工具都从这里取 URL。
 * 各自复制一份 glob 的下场是新增资源只在一边出现，另一边静默缺图。
 */

const FILES = import.meta.glob<string>(
  ['./effect-thumbnails/*.webp', './transition-thumbnails/*.webp', './algo-thumbnails/*.webp'],
  { eager: true, query: '?url', import: 'default' },
);

function indexBy(prefix: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [path, url] of Object.entries(FILES)) {
    if (!path.includes(`/${prefix}/`)) continue;
    out[path.replace(/^.*\//, '').replace(/\.webp$/, '')] = url;
  }
  return out;
}

const EFFECT = indexBy('effect-thumbnails');
const TRANSITION = indexBy('transition-thumbnails');
const ALGO = indexBy('algo-thumbnails');

export function effectThumbUrl(id: string): string | null {
  return EFFECT[id] ?? null;
}

export function transitionThumbUrl(id: string): string | null {
  return TRANSITION[id] ?? null;
}

export function algoThumbUrl(id: string): string | null {
  return ALGO[id] ?? null;
}

export function effectThumbAssetIds(): string[] {
  return Object.keys(EFFECT);
}

export function transitionThumbAssetIds(): string[] {
  return Object.keys(TRANSITION);
}

export function algoThumbAssetIds(): string[] {
  return Object.keys(ALGO);
}
