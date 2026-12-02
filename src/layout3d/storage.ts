/**
 * storage.ts — 草图存到工程目录的 `layouts/`（`<name>.json`）。
 *
 * ## 为什么草稿要能离开工程文件
 *
 * 片段里的 `doc` 是**工程内容**（存进 project.json，跟着打包走）。`layouts/`
 * 是另一件事：一套可以复用到别的片段 / 别的工程的草图库。两者不冲突 ——
 * 工程里那份永远是真相，`layouts/` 只是用来「导出一份留档 / 换个场景导入」。
 *
 * 与 `thumbs/` 的差别很重要：**它不是缓存**。删掉 `layouts/` 等于删掉用户
 * 保存的草图，所以它不在可丢弃目录清单里，也不该被清理逻辑碰。
 *
 * 纯 IO，不碰 store / DOM。
 */

import type { FsDirHandle } from '../project/fs';
import { readTextIfExists, resolveDir, writeBytesAtomic } from '../project/fs';
import { sanitizeLayoutDoc, type Layout3DDoc } from './document';

export const LAYOUTS_DIR = 'layouts';
export const LAYOUT_FILE_EXT = '.json';

/** 文件名：只留字母数字与 `- _ 空格`，其余换成 `-`（跨文件系统最安全的一档）。 */
export function layoutFileName(name: string): string {
  const base = name
    .trim()
    .replace(/[^\p{L}\p{N}\-_ ]/gu, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 60)
    .trim();
  return `${base || 'scene'}${LAYOUT_FILE_EXT}`;
}

export function layoutDisplayName(fileName: string): string {
  return fileName.endsWith(LAYOUT_FILE_EXT) ? fileName.slice(0, -LAYOUT_FILE_EXT.length) : fileName;
}

/** 写一份草图。已存在则覆盖（同名 = 同一份草图，改完再存是常态）。 */
export async function saveLayout(
  dir: FsDirHandle,
  name: string,
  doc: Layout3DDoc,
): Promise<{ ok: boolean; file: string; error?: string }> {
  const file = layoutFileName(name);
  try {
    const layouts = await resolveDir(dir, [LAYOUTS_DIR], true);
    const bytes = new TextEncoder().encode(JSON.stringify(doc, null, 2));
    await writeBytesAtomic(layouts, file, bytes, { verify: false });
    return { ok: true, file };
  } catch (err) {
    return { ok: false, file, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 目录里的草图文件名（按名字排序；目录不存在 = 空表，不报错）。 */
export async function listLayouts(dir: FsDirHandle): Promise<string[]> {
  try {
    const layouts = await resolveDir(dir, [LAYOUTS_DIR], false);
    const out = (await layouts.list())
      .filter((e) => e.kind === 'file' && e.name.endsWith(LAYOUT_FILE_EXT))
      .map((e) => e.name);
    return out.sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/**
 * 读一份草图。**一定返回可用的文档**：文件坏掉时 `ok:false` 并给空场景，
 * 不要抛到 UI（一次误点不该让编辑器崩掉）。
 */
export async function loadLayout(
  dir: FsDirHandle,
  file: string,
): Promise<{ ok: boolean; doc: Layout3DDoc; error?: string }> {
  try {
    const layouts = await resolveDir(dir, [LAYOUTS_DIR], false);
    const text = await readTextIfExists(layouts, file);
    if (!text) return { ok: false, doc: sanitizeLayoutDoc(null), error: 'empty' };
    const raw = JSON.parse(text) as unknown;
    // 兼容「直接存了文档」与「存了 {doc:...}」两种历史形状
    const doc = (raw as { doc?: unknown })?.doc ?? raw;
    return { ok: true, doc: sanitizeLayoutDoc(doc) };
  } catch (err) {
    return { ok: false, doc: sanitizeLayoutDoc(null), error: err instanceof Error ? err.message : String(err) };
  }
}
