/**
 * types.ts — 范例库的内部数据形状（公共视图类型在 `agent/types.ts`）。
 */

import type { DemoMetaView } from '../agent/types';
import type { Project } from '../core/schema';

/** `demo.json` 的完整形状：视图字段 + 共享素材 id 列表。 */
export interface DemoMeta extends DemoMetaView {
  /** 引用的共享素材（`src/demo/shared`）；加载时登记进该会话的 AssetStore。 */
  assets: string[];
}

/** `loadDemo(id)` 的结果：元数据 + 已迁移 / 校验的工程。 */
export interface LoadedDemo {
  meta: DemoMeta;
  project: Project;
}

/**
 * 解读范例的固定方法清单（随索引与 `demo_open` 回执返回）。
 *
 * 模型学范例时最容易「看一眼说好看」；这三条把它拉回可复现的研究：
 * 单变量、坏例子、黑白做控制变量。
 */
export const DEMO_READING_METHOD: readonly string[] = [
  'Single-variable study: change one parameter / clip at a time, render before and after, and name what actually changed in the picture.',
  'Bad cases: read "What breaks it" in the description, then deliberately break one link (move the effects below the visuals, delete the realtime bed, remove a transition) and compare the failure.',
  'Monochrome as a control variable: compare palette:"mono" and palette:"color" entries that share tags to separate composition and rhythm from colour decisions.',
];

/** `import.meta.glob` 键：`./<id>/demo.json`。 */
export function demoIdFromPath(path: string, file: 'demo.json' | 'project.json'): string | null {
  const suffix = `/${file}`;
  if (!path.endsWith(suffix)) return null;
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return parts[parts.length - 2] ?? null;
}
