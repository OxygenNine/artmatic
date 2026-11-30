/**
 * capture-surface.ts — Agent 取帧的**离屏面**：一帧渲进任意尺寸的 FBO，回读成 RGBA。
 *
 * ## 为什么要单独一面
 *
 * 取帧曾经走 `setExportSize`：把**可见 canvas** 的 `width/height` 改成截图尺寸，
 * 渲完再改回来。两个后果都不是报错能暴露的：
 *
 *  1. 那几百毫秒里预览是一张被 CSS 拉大的小图 —— 用户看到「画质突然掉到 180p」；
 *  2. `ui_screenshot` 用 snapDOM 截 `#app`，正好截到这个窗口，于是一张糊图被
 *     当成「界面长什么样」发给了模型。
 *
 * 这一面把输出搬到离屏目标：主画布一个像素都不会被动，预览照常按 rAF 画。
 *
 * ## 为什么是「第二台 Compositor + 共用主链的 SourceManager」
 *
 * 与 `bake-surface.ts` / `recall.ts` 同一条理由，但取舍不同：
 *
 *  · **不能借外层那台的 ping-pong**：两层交替走会把中间结果覆盖掉，而取帧的
 *    尺寸又和预览不同（`ensure()` 会 resize 全部目标 = 10 次纹理重建）。
 *  · **必须共用 `AlgoRuntime`**（所以这里不 new）：有状态模拟的画面是「从 0 推到
 *    t」的结果，另起一台会在每次取帧时从 0 重跑一遍，t=20s 时不可接受。
 *    `Renderer.onSeek()` 已经在跳帧时对齐过它，取帧只是再对齐一次（幂等）。
 *  · **共用 SourceManager**：图片 / 视频 / 排版 / solid 的纹理都不带「当前帧」
 *    之外的状态，复用既省解码也省光栅化。代价是这些子系统按**预览尺寸**准备
 *    （见 `render-size` 那条待办）：请求尺寸小于预览时是降采样，没问题；
 *    大于预览时会被放大 —— 那是已知的上限，不是这条链路的 bug。
 *
 * ## 行序
 *
 * `flipY = true` 的 passthrough 让回读直接是**自上而下**（`bake-surface` 同款），
 * 所以调用方**不要再翻一次**。双重翻转的图只会被人眼发现，测试抓不到。
 */

import { Compositor, type EffectRunner, type SourceResolver, type TransitionRunner } from '../engine/compositor';
import type { Kit, Target } from '../engine/kit';
import type { SourceManager } from '../engine/sources';
import type { SpectrumTextures } from '../engine/spectrum-texture';
import type { GlyphAtlases } from '../engine/glyph-atlas';
import type { CurveTextures } from '../engine/curve-texture';
import type { LutTextures } from '../engine/lut-texture';
import type { MusicSampler } from '../core/modulation';
import type { Project } from '../core/schema';

export interface CaptureSurfaceArgs {
  kit: Kit;
  /** 主链那一份 resolver（`SourceManager.resolve`）—— 与预览看到的是同一批纹理。 */
  resolve: SourceResolver;
  sources: SourceManager;
  spectrum: SpectrumTextures | null;
  glyphs: GlyphAtlases | null;
  curves: CurveTextures | null;
  luts: LutTextures | null;
  runEffect: EffectRunner;
  runTransition: TransitionRunner;
  /** 表达式里的音频量：与预览同一个采样器（否则同一 t 两个画面）。 */
  music: MusicSampler | null;
}

/** 一帧的像素。`rgba` 是 **RGBA、自上而下** 的行序。 */
export interface CapturedFrame {
  w: number;
  h: number;
  rgba: Uint8Array;
}

export interface CaptureSurface {
  /**
   * 渲一帧到离屏目标并回读。
   *
   * **同步**：GL 命令与一次 `readPixels` 都在这里完成。调用方负责串行
   * （控制平面用 `serialView`），因为目标只有一张、尺寸会跟着请求变。
   *
   * `seek: true` = 「这一帧是跳过来的」，先清掉本面的反馈历史（回响 / 拖尾）。
   * 与 `Renderer.onSeek()` 同义，但**只清这张面**：用户正在看的那台合成器的
   * 拖尾一根都不会被碰。串行取一段帧时每格都传 —— 与原来的行为逐像素一致。
   */
  renderAndRead(
    project: Project,
    t: number,
    size: { w: number; h: number },
    opts?: { seek?: boolean },
  ): CapturedFrame;
  /** 这一帧之后还有 program 在编译吗（首帧缺层的判据，见 `renderFrameBlocking`）。 */
  pendingCompiles(): number;
  release(): void;
}

export function createCaptureSurface(a: CaptureSurfaceArgs): CaptureSurface {
  const comp = new Compositor(a.kit, a.resolve, a.runEffect, a.runTransition);
  comp.spectrum = a.spectrum;
  comp.glyphs = a.glyphs;
  comp.curves = a.curves;
  comp.luts = a.luts;
  comp.music = a.music;
  comp.maskAsset = (assetId) => a.sources.resolveAssetImage(assetId);
  /*
   * `comp.tracker` 刻意留在 null：斑点追踪是预览的辅助叠层（每实例跨帧状态），
   * 与 `bake-surface` / `recall` 同一条取舍 —— 一张给模型看的图里不该有一条
   * 抖动的追踪框。
   */

  let dst: Target | null = null;
  let buf = new Uint8Array(0);

  return {
    renderAndRead(
      project: Project,
      t: number,
      size: { w: number; h: number },
      opts?: { seek?: boolean },
    ): CapturedFrame {
      const w = Math.max(2, Math.round(size.w));
      const h = Math.max(2, Math.round(size.h));
      if (!dst) dst = a.kit.target(w, h);
      else dst.resize(w, h);
      if (opts?.seek) comp.clearFeedback();
      comp.render(project, t, undefined, dst, true);

      const bytes = w * h * 4;
      if (buf.length !== bytes) buf = new Uint8Array(bytes);
      const gl = a.kit.gl;
      dst.bind();
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      // 绑回默认帧缓冲：后面谁先渲都是它自己的事，但别把状态漏给别人。
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      /*
       * 拷贝一份再交出去：`buf` 会在下一帧被覆盖，而调用方（`lastFrame`）
       * 会把结果留到下一次工具调用才读 —— 交引用等于让「读回上一帧」读到未来。
       */
      return { w, h, rgba: buf.slice(0, bytes) };
    },

    pendingCompiles(): number {
      return a.kit.pendingCompiles;
    },

    release(): void {
      dst?.dispose();
      dst = null;
      buf = new Uint8Array(0);
    },
  };
}
