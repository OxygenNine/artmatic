/**
 * global-plugins.ts — 应用级全局插件目录的解析。
 *
 * 桌面壳走主进程受限 IPC（`userData/plugins`，仅准入该目录本身，受保护不可删根）；
 * 浏览器（及未带 `globalPluginsDir` IPC 的旧桌面壳）退回 OPFS `global-plugins/`。
 * 返回的是**插件目录本身**（直接存放 `<id>.js` / `<id>.js.disabled`），配套
 * `project/plugins.ts` 的 `*InDir` / `*FromDir` 系列函数使用。
 */

import { platform } from '../platform/index';
import { hasOpfs, opfsRoot, resolveDir, type FsDirHandle } from './fs';
import { pathDir } from './path-dir';

export const GLOBAL_PLUGINS_OPFS_DIR = 'global-plugins';

/**
 * 打开（必要时创建）应用级全局插件目录句柄。
 * 环境既无桌面壳 IPC 也无 OPFS 时返回 null（全局插件仅在内存里工作）。
 */
export async function openGlobalPluginsDir(): Promise<FsDirHandle | null> {
  const nodeFs = platform.fs;
  if (nodeFs?.globalPluginsDir) {
    try {
      const p = await nodeFs.globalPluginsDir();
      if (p) return pathDir(p, nodeFs);
    } catch {
      /* 旧壳或异常：继续尝试 OPFS 回落 */
    }
  }
  if (!hasOpfs()) return null;
  try {
    const root = await opfsRoot();
    return await resolveDir(root, [GLOBAL_PLUGINS_OPFS_DIR], true);
  } catch {
    return null;
  }
}
