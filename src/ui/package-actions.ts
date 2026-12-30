/**
 * package-actions.ts — 工程面板的「打包 / 导入工程包」两个动作。
 *
 * 打包走 `platform.saveStream`（FSA 流式写），内存峰值与包大小无关；
 * 导入先校验清单与 CRC，再落到用户选的空目录，最后按普通工程打开。
 *
 * **导入拆成两个函数（选包 / 选目录）**：浏览器一次用户手势只够开一个选择器，
 * 理由与代价见 `pickProjectPackage` 的注释。
 */

import { appState } from './app-state.svelte';
import { platform } from '../platform/index';
import { packProject, unpackProject } from '../project/package';
import {
  createManagedProjectDir,
  hasDirectoryPicker,
  hasOpfs,
  isManagedOpfsMode,
  isNativeBacked,
  pickDirectory,
} from '../project/fs';
import { keyForHandle, putHandle } from '../project/handles';
import { openProjectDirectory, requestPersistentStorageOnce } from './project-actions';
import { formatBytes } from '../core/format';
import { tr } from '../i18n/index.svelte';

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function safeName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return base || 'project';
}

/**
 * 打包当前工程（收集全部未移除素材，含「未使用素材」）。
 *
 * 流式写：素材是一个一个从 `AssetStore.open()` 捞出来直接进 ZIP 的，
 * 不经过「先做一份完整 Blob」那一步。
 */
export async function packProjectNow(): Promise<boolean> {
  if (!appState.hasProject || appState.projectBusy) return false;
  const p = appState.activeProject;
  const filename = `${safeName(p.store.project.name)}.artmatic`;

  appState.flash(tr('app.packing'), 'info');
  appState.projectBusy = true;
  try {
    const stream = await platform.saveStream({
      suggestedName: filename,
      description: tr('app.packDescription'),
      mime: 'application/zip',
      ext: '.artmatic',
    });
    if (!stream) {
      appState.flash(tr('app.packNoStream'), 'error');
      return false;
    }
    const report = await packProject({
      project: p.store.project,
      store: p.assets,
      sink: (chunk) => stream.write(chunk),
    });
    await stream.close();
    if (report.missing.length) {
      appState.flash(
        tr('app.packedWithMissing', {
          n: report.missing.length,
          names: report.missing.slice(0, 3).join('、'),
        }),
        'info',
      );
    } else if (report.referencedPlugins.length) {
      appState.flash(
        tr('pl.flash.packPluginHint', {
          ids: report.referencedPlugins.join('、'),
        }),
        'info',
      );
    } else {
      appState.flash(tr('app.packed', { n: report.assets, size: formatBytes(report.bytes) }), 'success');
    }
    return true;
  } catch (e) {
    appState.flash(tr('app.packFailed', { detail: msg(e) }), 'error');
    return false;
  } finally {
    appState.projectBusy = false;
  }
}

/** 用户选好的包。两步之间只是把它从界面传回 `importProjectPackage`。 */
export interface PickedPackage {
  name: string;
  blob: Blob;
}

/**
 * 导入的第一半：选 `.artmatic` 包。**不碰目录选择器。**
 *
 * 分成两半不是排版口味，是浏览器的硬约束：`showDirectoryPicker`（见
 * `project/fs.ts::pickDirectory`）要求**瞬时用户激活**，一次手势只够开一个
 * 选择器。而选包走的是 `<input type=file>`，它 resolve 时那次手势已经用掉了 ——
 * 所以在同一个调用栈里接着开目录选择器必然抛：
 *
 *   SecurityError: Failed to execute 'showDirectoryPicker' on 'Window':
 *   Must be handling a user gesture to show a file picker.
 *
 * 修法只能是「两次手势」：这一半只选文件，把结果交回界面；界面弹一个确认框，
 * 用户点确认（新的手势）才进 `importProjectPackage`。那个确认框顺带把「下一步
 * 要选一个空文件夹」说清楚 —— 否则突然冒出一个目录选择器，用户会以为自己点错。
 */
export async function pickProjectPackage(): Promise<PickedPackage | null> {
  if (appState.projectBusy) return null;
  if (!platform.fs && !hasDirectoryPicker() && !hasOpfs()) {
    appState.flash(tr('err.platform.openDirUnsupported'), 'error');
    return null;
  }
  return platform.pickArchiveFile();
}

/**
 * 导入的第二半：选空目录 → 校验并解包 → 按普通工程打开。
 *
 * 在无 FSA、支持 OPFS 的托管模式下直接解包进 OPFS `projects/` 并打开。
 *
 * ⚠️ `pickDirectory()` 必须是 FSA 分支下面**第一个 `await`**，前面不许插任何异步步骤
 * （读包、申请权限都会用掉刚拿到的那次手势）。写完一段代码想往前挪东西时先看这里。
 *
 * **不自动执行包里的插件**：`unpackProject` 只会跳过并告警。
 */
export async function importProjectPackage(picked: PickedPackage): Promise<boolean> {
  const managed = isManagedOpfsMode(Boolean(platform.fs));
  const dest = managed
    ? await createManagedProjectDir(picked.name.replace(/\.artmatic$/i, ''))
    : await pickDirectory({ mode: 'readwrite', id: 'artmatic-import' });
  if (!dest) return false;

  appState.projectBusy = true;
  try {
    // 目标目录已有一份工程就不覆盖：用户很可能选错了目录。
    const existing = await dest.dir.list().catch(() => []);
    if (existing.some((i) => i.name === 'project.json' && i.kind === 'file')) {
      appState.flash(tr('app.importNotEmpty'), 'error');
      return false;
    }
    appState.flash(tr('app.importingPack'), 'info');
    const res = await unpackProject(picked.blob, dest.dir);
    const key =
      'key' in dest && typeof dest.key === 'string'
        ? dest.key
        : await keyForHandle(dest.raw, dest.dir.name);
    if (isNativeBacked(dest.dir)) await putHandle(key, dest.raw);
    if (managed) requestPersistentStorageOnce();
    // openProjectDirectory 内部的 openAt 会自行获取并释放 projectBusy，必须先放锁。
    appState.projectBusy = false;
    const ok = await openProjectDirectory(dest.dir, { raw: dest.raw, key });
    if (ok) {
      appState.flash(tr('app.imported', { name: res.project.name, n: res.assets }), 'success');
      for (const w of res.warnings.slice(0, 2)) appState.flash(w, 'info');
    }
    return ok;
  } catch (e) {
    appState.flash(tr('app.importPackFailed', { detail: msg(e) }), 'error');
    return false;
  } finally {
    appState.projectBusy = false;
  }
}
