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

/** `import.meta.glob` 键：`./<id>/demo.json`。 */
export function demoIdFromPath(path: string, file: 'demo.json' | 'project.json'): string | null {
  const suffix = `/${file}`;
  if (!path.endsWith(suffix)) return null;
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return parts[parts.length - 2] ?? null;
}
