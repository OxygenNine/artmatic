/**
 * plugin-import.svelte.ts — 插件导入器（`importers[]`）的界面调度状态。
 *
 * 纪律：
 *  - 绝不劫持内置扩展名（音视频 / 图片 / 字体 / 字幕 / 工程包 / JSON）；
 *  - 单一匹配且无参数时直接执行；有参数或多插件同扩展名冲突时弹 `PluginImportRunModal`。
 */

import { appState } from '../app-state.svelte';
import { newProject } from '../project-actions';
import { tr } from '../../i18n/index.svelte';
import { resolveLabel } from '../../i18n/label';
import type { PluginActionArgs, PluginImporterDef } from '../../plugins/api-types';

const BUILTIN_EXTENSIONS = new Set([
  // video
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi',
  // audio
  '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac',
  // image
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg',
  // font
  '.ttf', '.otf', '.woff', '.woff2',
  // subtitle
  '.srt', '.ass', '.ssa', '.lrc', '.vtt',
  // project / package / lut
  '.artmatic', '.json', '.cube',
]);

export function isBuiltinImportExtension(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  return BUILTIN_EXTENSIONS.has(filename.slice(dot).toLowerCase());
}

export interface PendingPluginImport {
  file: File;
  candidates: { pluginId: string; importer: PluginImporterDef }[];
}

class PluginImportUi {
  pending = $state<PendingPluginImport | null>(null);
}

export const pluginImportUi = new PluginImportUi();

export function clearPendingPluginImport(): void {
  pluginImportUi.pending = null;
}

export async function runPendingPluginImport(
  pluginId: string,
  importerId: string,
  file: File,
  args: PluginActionArgs,
  targetMode: 'current' | 'new' = 'current',
): Promise<boolean> {
  const hadProject = appState.hasProject;
  const sourceProjectKey = hadProject ? appState.activeProjectId : '';
  const effectiveTarget = hadProject ? targetMode : 'new';
  let targetProjectKey = sourceProjectKey;
  if (effectiveTarget === 'new') {
    await newProject(false);
    targetProjectKey = appState.activeProjectId;
    if (hadProject && sourceProjectKey) {
      await appState.plugins.cloneProjectPluginTo(pluginId, sourceProjectKey, targetProjectKey);
    }
  }
  const entry = appState.plugins
    .importersFor(targetProjectKey)
    .find((x) => x.pluginId === pluginId && x.importer.id === importerId);
  const label = entry ? resolveLabel(entry.importer.name, tr) : importerId;
  const out = await appState.plugins.runImporter(
    pluginId,
    importerId,
    file,
    args,
    targetProjectKey,
    appState.store.project,
  );
  clearPendingPluginImport();
  if (out.ok) {
    appState.flash(tr('pl.import.done', { name: label }), 'success');
    return true;
  }
  appState.flash(tr('pl.import.failed', { detail: out.detail }), 'error');
  return false;
}

/**
 * 尝试将非内置文件交给匹配扩展名的插件导入器处理。
 * 返回 `true` = 已被插件导入器接管（已执行或已弹参选窗）。
 */
export async function handlePluginImportFile(file: File): Promise<boolean> {
  if (isBuiltinImportExtension(file.name)) return false;
  const candidates = appState.plugins.importersMatchingExtension(
    appState.hasProject ? appState.activeProjectId : '',
    file.name,
  );
  if (candidates.length === 0) return false;
  if (
    candidates.length === 1 &&
    candidates[0]!.importer.params.length === 0 &&
    !candidates[0]!.importer.targetProject
  ) {
    const only = candidates[0]!;
    await runPendingPluginImport(
      only.pluginId,
      only.importer.id,
      file,
      {},
      appState.hasProject ? 'current' : 'new',
    );
    return true;
  }
  pluginImportUi.pending = { file, candidates };
  return true;
}
