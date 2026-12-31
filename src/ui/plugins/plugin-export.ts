/**
 * plugin-export.ts — 插件导出器运行期编排（`ExportContext`、预授权落盘、取消与互斥锁）。
 *
 * 关键时序约束：保存 / 选目录对话框必须在用户点击手势内最先弹出（`prepareExportTarget`），
 * 在进入 `exporter.run()` 前完成授权；统一占用 `export-gate.ts` 互斥锁。
 */

import { appState } from '../app-state.svelte';
import { tryAcquireExport } from '../../exporters/export-gate';
import { platform } from '../../platform/index';
import type { SaveStream } from '../../platform/types';
import {
  hasDirectoryPicker,
  pickDirectory,
  type FsDirHandle,
} from '../../project/fs';
import { pathDir } from '../../project/path-dir';
import { withExportFrame } from '../../render/export-frame';
import { runExport } from '../../exporters/export-runner';
import { Mp4Sink, probeMp4Codec } from '../../exporters/mp4-sink';
import { buildExportDoc } from '../../typography/element-export';
import { subtitleDocument } from '../../typography/subtitle-doc';
import { withCameraAt } from '../../typography/camera-tracks';
import { resolveActionArgs } from '../../plugins/action-args';
import {
  createExportOutput,
  sanitizeExportRelPath,
  throwIfExportAborted,
} from '../../plugins/export-output';
import type {
  PluginExportContext,
  PluginExportOutputMode,
} from '../../plugins/api-types';
import { tr } from '../../i18n/index.svelte';

export { createExportOutput, sanitizeExportRelPath };

/** 当前环境是否支持目录导出（桌面壳或 Chromium FSA）。 */
export function supportsDirectoryExport(): boolean {
  return Boolean(platform.fs) || hasDirectoryPicker();
}

/**
 * **必须在用户点击手势内最先调用**：弹出保存文件 / 选目录对话框。
 * 返回 null = 用户取消。
 */
export async function prepareExportTarget(
  mode: PluginExportOutputMode,
  suggestedBaseName: string,
  extensions: readonly string[],
): Promise<{ stream: SaveStream | null; dir: FsDirHandle | null } | null> {
  const base = suggestedBaseName.trim() || 'artmatic';
  if (mode === 'directory') {
    if (platform.fs) {
      const p = await platform.fs.pickProjectDir();
      if (!p) return null;
      return { stream: null, dir: pathDir(p, platform.fs) };
    }
    if (!hasDirectoryPicker()) {
      throw new Error(tr('pl.export.dirUnsupported'));
    }
    const picked = await pickDirectory({ mode: 'readwrite', id: 'artmatic-plugin-export' });
    if (!picked) return null;
    return { stream: null, dir: picked.dir };
  }

  if (mode === 'zip') {
    const stream = await platform.saveStream({
      suggestedName: `${base}.zip`,
      description: tr('err.export.fileTypeZip'),
      mime: 'application/zip',
      ext: '.zip',
    });
    return { stream, dir: null };
  }

  const ext = extensions[0] ?? '.bin';
  const stream = await platform.saveStream({
    suggestedName: base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`,
    description: ext,
    mime: 'application/octet-stream',
    ext,
  });
  return { stream, dir: null };
}

async function readAssetBlob(assetId: string): Promise<Blob | null> {
  const p = appState.activeProject;
  if (!p) return null;
  const open = p.assets.open(assetId);
  if (open) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of open) chunks.push(chunk);
    const parts = chunks.map((c) => {
      const ab = new ArrayBuffer(c.byteLength);
      new Uint8Array(ab).set(c);
      return ab;
    });
    return new Blob(parts);
  }
  const bytes = await p.assets.readAll(assetId).catch(() => null);
  if (bytes) {
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    return new Blob([ab]);
  }
  return null;
}

/** 运行一个插件导出器（先在手势内弹目标对话框，再抢导出锁与启动渲染/写出）。 */
export async function runPluginExporter(
  pluginId: string,
  exporterId: string,
  rawArgs: unknown,
  opts: { outputMode: PluginExportOutputMode; suggestedName: string },
): Promise<boolean> {
  if (!appState.hasProject) return false;
  const projectKey = appState.activeProjectId;
  const item = appState.plugins
    .exportersFor(projectKey)
    .find((x) => x.pluginId === pluginId && x.exporter.id === exporterId);
  if (!item) return false;

  // 1) 在用户手势激活期内先申请落盘目标（禁止在此之前 await 慢操作）。
  let target: { stream: SaveStream | null; dir: FsDirHandle | null } | null;
  try {
    target = await prepareExportTarget(
      opts.outputMode,
      opts.suggestedName || appState.project.name || 'artmatic',
      item.exporter.extensions,
    );
  } catch (e) {
    appState.flash(tr('pl.export.failed', { detail: e instanceof Error ? e.message : String(e) }), 'error');
    return false;
  }
  if (!target) return false;

  // 2) 占用统一导出互斥锁。
  const release = tryAcquireExport('ui');
  if (!release) {
    await target.stream?.abort().catch(() => {});
    return false;
  }

  const ctrl = new AbortController();
  appState.exportAbort = ctrl;
  appState.exportProgress = 0;

  const prepared = createExportOutput({
    mode: opts.outputMode,
    signal: ctrl.signal,
    stream: target.stream,
    dir: target.dir,
    onDownload: (blob, filename) => platform.download(blob, filename),
  });

  try {
    await appState.plugins.ensureActive(pluginId, projectKey);
    const api = appState.plugins.apiFor(pluginId, projectKey);
    if (!api) throw new Error('plugin not active');

    const project = appState.store.project;
    const resolved = resolveActionArgs(item.exporter, rawArgs, project);
    if (!resolved.ok) throw new Error(resolved.detail);

    const ctx: PluginExportContext = {
      signal: ctrl.signal,
      reportProgress(ratio: number): void {
        if (Number.isFinite(ratio)) {
          appState.exportProgress = Math.max(0, Math.min(1, ratio));
        }
      },
      assets: {
        meta: (assetId) => api.assets.meta(assetId),
        readBlob: readAssetBlob,
      },
      typography: {
        async rasterizeElement(clipId, elementId, rOpts) {
          throwIfExportAborted(ctrl.signal);
          const found = appState.store.findClip(clipId);
          if (!found) return null;
          const clip = found.clip;
          if (clip.kind === 'source' && clip.source.type === 'subtitle') {
            const rawW = rOpts?.size ? rOpts.size.w : appState.store.project.resolution.w;
            const rawH = rOpts?.size ? rOpts.size.h : appState.store.project.resolution.h;
            const w = Number.isFinite(rawW) ? Math.max(1, Math.min(4096, Math.round(rawW))) : appState.store.project.resolution.w;
            const h = Number.isFinite(rawH) ? Math.max(1, Math.min(4096, Math.round(rawH))) : appState.store.project.resolution.h;
            const doc = subtitleDocument(clip.source, { w, h });
            const duration = Math.max(0.001, clip.end - clip.start);
            const canvas = await appState.textRaster.rasterizeOnce(doc, doc.size.w, doc.size.h, 0, duration);
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (!blob) return null;
            return { blob, box: { x: 0, y: 0, w: doc.size.w, h: doc.size.h } };
          }
          if (clip.kind !== 'source' || clip.source.type !== 'text') return null;
          const doc = clip.source.doc;
          const localSec = rOpts?.static ? 0 : rOpts?.t !== undefined ? rOpts.t : 0;
          const scale =
            rOpts?.scale !== undefined && Number.isFinite(rOpts.scale) && rOpts.scale > 0
              ? Math.min(4, rOpts.scale)
              : 1;
          let built;
          if (rOpts?.static) {
            const targetEl = doc.elements.find((e) => e.id === elementId);
            if (!targetEl) return null;
            const staticDoc = {
              ...doc,
              elements: [
                {
                  ...targetEl,
                  animations: [],
                  opacity: 1,
                  flipX: false,
                  flipY: false,
                  frame: { ...targetEl.frame, rot: 0 },
                },
              ],
            };
            built = buildExportDoc(staticDoc, [elementId], { size: staticDoc.size });
          } else {
            built = buildExportDoc(doc, [elementId], withCameraAt(doc, localSec));
          }
          if (!built) return null;
          const w = Math.max(1, Math.round(built.box.w * scale));
          const h = Math.max(1, Math.round(built.box.h * scale));
          const duration = Math.max(0.001, clip.end - clip.start);
          const canvas = await appState.textRaster.rasterizeOnce(
            built.doc,
            w,
            h,
            localSec,
            duration,
          );
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
          if (!blob) return null;
          return { blob, box: built.box };
        },
      },
      eval: api.eval,
      async renderFrame(tSec, rOpts) {
        throwIfExportAborted(ctrl.signal);
        const renderer = appState.renderer;
        if (!renderer) throw new Error('Renderer not ready');
        const mime = rOpts?.format === 'webp' ? 'image/webp' : 'image/png';
        const blob = await withExportFrame(
          renderer,
          appState.store.project,
          tSec,
          async (canvas) => {
            const b = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, mime, rOpts?.quality),
            );
            if (!b) throw new Error('Failed to encode rendered frame');
            return b;
          },
          {
            onlyTrackId: rOpts?.onlyTrackId,
            size: rOpts?.size,
            replay: rOpts?.replay,
          },
        );
        throwIfExportAborted(ctrl.signal);
        return blob;
      },
      async renderVideo(range, vOpts) {
        throwIfExportAborted(ctrl.signal);
        const renderer = appState.renderer;
        if (!renderer) throw new Error('Renderer not ready');
        const proj = appState.store.project;
        const targetFps =
          vOpts?.fps !== undefined && Number.isFinite(vOpts.fps) && vOpts.fps > 0
            ? Math.max(1, Math.min(120, Math.round(vOpts.fps)))
            : proj.fps;
        const exportProj = targetFps === proj.fps ? proj : { ...proj, fps: targetFps };
        const even = (n: number): number => Math.max(2, Math.min(4096, Math.round(n / 2) * 2));
        const size = {
          w: even(vOpts?.size?.w ?? proj.resolution.w),
          h: even(vOpts?.size?.h ?? proj.resolution.h),
        };
        const choice = await probeMp4Codec({ w: size.w, h: size.h, fps: exportProj.fps });
        if (!choice) return null;
        const total = Math.max(1, Math.ceil(exportProj.duration * exportProj.fps));
        const fromSec = Number.isFinite(range.fromSec) ? range.fromSec : 0;
        const toSec = Number.isFinite(range.toSec) ? range.toSec : exportProj.duration;
        const from = Math.min(Math.max(0, Math.floor(fromSec * exportProj.fps)), total - 1);
        const to = Math.min(Math.max(from + 1, Math.ceil(toSec * exportProj.fps)), total);
        const sink = new Mp4Sink({
          audio: null,
          stream: null,
          ...(vOpts?.bitrate !== undefined ? { bitrate: vOpts.bitrate } : {}),
        });
        try {
          const out = await runExport(renderer, exportProj, {
            sink,
            codec: choice.codec,
            size,
            frameRange: { from, to },
            onlyTrackId: vOpts?.onlyTrackId,
            onProgress: vOpts?.onProgress,
            signal: ctrl.signal,
          });
          throwIfExportAborted(ctrl.signal);
          return out instanceof Blob ? out : null;
        } finally {
          appState.refreshPreview();
        }
      },
      output: prepared.output,
    };

    await item.exporter.run(api, resolved.args, ctx);
    await prepared.finalize();
    appState.flash(tr('pl.export.done', { name: item.exporter.id }), 'success');
    return true;
  } catch (e) {
    await prepared.abort();
    if (ctrl.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
      appState.flash(tr('pl.export.cancelled'), 'info');
    } else {
      const detail = e instanceof Error ? e.message : String(e);
      appState.plugins.reportExporterFailure(pluginId, exporterId, detail, projectKey);
      appState.flash(tr('pl.export.failed', { detail }), 'error');
    }
    return false;
  } finally {
    appState.exportProgress = null;
    appState.exportAbort = null;
    appState.refreshPreview();
    release();
  }
}
