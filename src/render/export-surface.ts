/**
 * export-surface.ts — 项目导出的**离屏导出面**：独立 Compositor + 独立 AlgoRuntime
 * + RGBA8 离屏目标 + 离屏 2D Canvas。
 *
 * ## 为什么要单独一面
 *
 * 早先 `runExport` 与 `withExportFrame` 直接复用主渲染器的可见 WebGL 画布
 * （`setExportSize`），导致两个结构性问题：
 *  1. 导出期间可见画布被改尺寸并征用，预览界面冻住或瞬间变糊；
 *  2. 主画布以 `alpha: false` 创建，对它 `toBlob('image/png')` 会把透明背景拍平成
 *     不透明纯黑底（单轨导出、字幕与透明叠加层全部失效）。
 *
 * 这一面沿用 `bake-surface.ts` 的隔离模式，将导出渲染搬到独立的 RGBA8 FBO 再回读到
 * 离屏 2D Canvas：可见画布一个像素都不动，且 PNG 输出可保留真实直通 Alpha。
 */

import { Compositor, type EffectRunner, type SourceResolver, type TransitionRunner } from '../engine/compositor';
import type { Kit, Target } from '../engine/kit';
import type { ExportSurface } from '../engine/renderer';
import type { BuildStackOptions } from '../engine/stack';
import type { SourceManager } from '../engine/sources';
import type { SpectrumTextures } from '../engine/spectrum-texture';
import type { WaveformTextures } from '../engine/waveform-texture';
import type { GlyphAtlases } from '../engine/glyph-atlas';
import type { CurveTextures } from '../engine/curve-texture';
import type { LutTextures } from '../engine/lut-texture';
import type { BakeClient } from '../algos/bake-client';
import { AlgoRuntime, type RecallProvider } from '../algos/runtime';
import { threeGeneratorProvider } from './three-source';
import type { AudioFeatureSource } from '../algos/feature-source';
import { modTable, type MusicSampler } from '../core/modulation';
import type { Project } from '../core/schema';
import { finalizeExportRgba } from './export-alpha';

export interface ExportSurfaceArgs {
  kit: Kit;
  /** 点访问：与 `bake-surface` / `recall` 同一权威（`Renderer.currentProject`）。 */
  getProject: () => Project | null;
  sources: SourceManager;
  bake: BakeClient;
  features: AudioFeatureSource | null;
  spectrum: SpectrumTextures | null;
  wave: WaveformTextures | null;
  glyphs: GlyphAtlases | null;
  curves: CurveTextures | null;
  luts: LutTextures | null;
  runEffect: EffectRunner;
  runTransition: TransitionRunner;
  recall: RecallProvider | null;
  /** three 解析器，导出面专用实例（避免与预览 / 烘焙相互覆盖帧状态）。 */
  three: SourceResolver | null;
  /** 3D 草稿解析器，导出面专用实例。 */
  layout: SourceResolver | null;
  /** 表达式音频采样器，与预览共用同一份以保持求值一致。 */
  music: MusicSampler | null;
}

export function createExportSurface(a: ExportSurfaceArgs): ExportSurface {
  const algos = new AlgoRuntime(a.kit, a.bake);
  algos.setFeatureSource(a.features);
  algos.setSpectrumTextures(a.spectrum);
  algos.setWaveformTextures(a.wave);
  algos.setAssetResolver((assetId) => a.sources.resolveAssetImage(assetId));
  algos.setAssetPixelsResolver((assetId) => a.sources.resolveAssetPixels(assetId));
  algos.setRecallProvider(a.recall);
  algos.setThreeSource(threeGeneratorProvider(a.three));

  let curW = 1;
  let curH = 1;
  let dst: Target | null = null;
  let buf = new Uint8Array(0);
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) throw new Error('Failed to create 2D context for export surface');

  const resolve: SourceResolver = (clip, t, frame) => {
    if (clip.source.type === 'three') return a.three?.(clip, t, frame) ?? null;
    if (clip.source.type === 'layout') return a.layout?.(clip, t, frame) ?? null;
    if (clip.source.type !== 'algo') return a.sources.resolveAt(clip, t, frame, curW, curH);
    const p = a.getProject();
    if (!p) return null;
    return algos.resolve(
      clip,
      t,
      frame,
      p.beatGrid,
      p.seed,
      p.fps,
      curW,
      curH,
      modTable(p.modulators),
    );
  };

  const comp = new Compositor(a.kit, resolve, a.runEffect, a.runTransition);
  comp.spectrum = a.spectrum;
  comp.glyphs = a.glyphs;
  comp.curves = a.curves;
  comp.luts = a.luts;
  comp.music = a.music;
  comp.maskAsset = (assetId) => a.sources.resolveAssetImage(assetId);
  // 导出成片不画追踪辅助框（与 bake-surface / capture-surface 一致）。

  return {
    canvas,

    prepare(w: number, h: number): void {
      curW = Math.max(1, Math.min(4096, Math.round(w)));
      curH = Math.max(1, Math.min(4096, Math.round(h)));
      if (!dst) dst = a.kit.target(curW, curH);
      else dst.resize(curW, curH);
      if (canvas.width !== curW) canvas.width = curW;
      if (canvas.height !== curH) canvas.height = curH;
      comp.clearFeedback();
      algos.alignSims();
    },

    renderFrame(
      project: Project,
      t: number,
      opts?: BuildStackOptions,
      transparent = false,
    ): HTMLCanvasElement {
      if (!dst) {
        this.prepare(project.resolution.w, project.resolution.h);
      }
      a.kit.pollPrograms();
      // flipY = true：readPixels 行序直接为自上而下，禁止再次 flipRows。
      comp.render(project, t, opts, dst!, true);

      const bytes = curW * curH * 4;
      if (buf.length !== bytes) buf = new Uint8Array(bytes);
      const gl = a.kit.gl;
      dst!.bind();
      gl.readPixels(0, 0, curW, curH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const pixels = finalizeExportRgba(buf, Boolean(transparent));
      ctx2d.putImageData(new ImageData(pixels, curW, curH), 0, 0);
      return canvas;
    },

    release(): void {
      dst?.dispose();
      dst = null;
      buf = new Uint8Array(0);
    },

    forget(clipId: string): void {
      algos.forget(clipId);
    },
  };
}
