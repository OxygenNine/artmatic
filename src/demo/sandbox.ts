/**
 * sandbox.ts — 范例沙盒的浏览器侧实现：无目录 `ProjectStore` + 独立 `AssetStore`
 * + **另一台**离屏 render core。
 *
 * 为什么不借主预览那台 `Renderer` / `CaptureSurface`：
 * - 主链的 `CaptureSurface` 绑死主链的 `AlgoRuntime` / `SourceManager`（有状态
 *   模拟与反馈历史会互相串）；沙盒是「另一份工程从 0 推到 t」，必须另起一台。
 * - 与三套缩略图渲染器同款做法：`createRenderCore(离屏 canvas, ...)`，只是
 *   沙盒需要完整工程（含拍网格 / 种子 / 帧率）与按请求尺寸取帧的能力。
 *
 * 沙盒工程不落盘：`ProjectStore` 没有目录句柄，`AssetStore` 只在内存里，
 * `release()` 时丢掉离屏 GL 上下文（不丢会一直占着浏览器的上下文名额）。
 *
 * 音频：共享音频（如 `demo-song`）在打开时按需生成 `AudioBuffer`，并预先跑完
 * 离线分析再建 render core —— 音频反应型生成器（场景流 / 丝弦等）第一帧就要
 * 读到与预览 / 导出同一份频谱与特征，不能先在零特征上出一帧暗图。
 */

import { ProjectStore } from '../core/project-store';
import { createAssetStore } from '../project/asset-store';
import { createRenderCore, type RenderCore } from '../render/render-core';
import { analyzeAsset } from '../audio/analysis';
import { FontRegistry } from '../typography/font-registry';
import { TypographyRuntime } from '../typography/runtime';
import { createOffscreenHost, createTextBackendRegistry } from '../typography/rasterizer';
import { resolveImageAsset } from '../typography/image-assets';
import { tr } from '../i18n/index.svelte';
import { allSharedAssetIds, loadSharedAudio, registerSharedAssets } from './shared';
import type { LoadedDemo } from './types';
import type { DemoSandbox } from './context';
import type { ThreeProbeView } from '../agent/types';
import type { Project, SourceClip } from '../core/schema';
import type { SpectrumSource } from '../engine/spectrum-texture';
import type { WaveformSource } from '../engine/waveform-texture';
import type { AudioFeatureSource } from '../algos/feature-source';

export type SandboxAudioSource = SpectrumSource & WaveformSource & AudioFeatureSource;

export interface BrowserSandboxOptions {
  /**
   * 音频来源工厂（`ui/project-audio.ts::ProjectAudio`）。由装配点注入：
   * `src/demo/` 不认识 `ui/`，而沙盒渲染要与预览读同一份频谱 / 特征。
   */
  createAudio?: (
    getProject: () => Project,
    bufferFor: (assetId: string) => AudioBuffer | null,
  ) => SandboxAudioSource;
  /** 排版脚本文案总开关，与主应用读同一份偏好；缺省关闭。 */
  scriptsEnabled?: () => boolean;
}

export async function createBrowserSandbox(
  loaded: LoadedDemo,
  opts: BrowserSandboxOptions = {},
): Promise<DemoSandbox> {
  if (typeof document === 'undefined') {
    throw new Error('demo sandbox requires a browser canvas / WebGL2 context');
  }
  const project = loaded.project;
  const store = new ProjectStore(project);
  const assets = createAssetStore();
  await registerSharedAssets(assets, allSharedAssetIds());

  const audioBuffers = new Map<string, AudioBuffer>();
  for (const id of loaded.meta.assets) {
    const buf = await loadSharedAudio(id);
    if (buf) audioBuffers.set(id, buf);
  }

  // 预热工程实际用到的音频的分析结果：首批音频反应帧就能读到非零特征。
  const referencedAudio = new Set<string>();
  for (const track of project.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      if (clip.kind === 'audio' && audioBuffers.has(clip.assetId)) referencedAudio.add(clip.assetId);
    }
  }
  await Promise.all(
    [...referencedAudio].map((id) =>
      analyzeAsset(id, audioBuffers.get(id)!).catch(() => null),
    ),
  );

  const audio =
    opts.createAudio && audioBuffers.size > 0
      ? opts.createAudio(
          () => store.project,
          (assetId) => audioBuffers.get(assetId) ?? null,
        )
      : null;
  const musicSampler = audio && audio.musicAt ? (t: number) => audio.musicAt!(t) : null;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(project.resolution.w));
  canvas.height = Math.max(2, Math.round(project.resolution.h));

  let core: RenderCore;
  try {
    core = createRenderCore(canvas, {
      getProject: () => store.project,
      // 烘焙 / 异步源就绪只是让沙盒能重画；没有订阅者，invalid 一下保持 store 活跃。
      onAlgoReady: () => store.invalidate(),
      // 登记过共享素材就视为在线，其余 id 画脱机占位。
      isAssetOffline: (assetId) => !assets.has(assetId),
      ...(audio ? { spectrum: audio, waveform: audio, features: audio } : {}),
    });
  } catch (e) {
    throw new Error(`cannot create sandbox renderer: ${e instanceof Error ? e.message : String(e)}`);
  }

  /*
   * 排版运行时：Demo 库的主力是纯文字工程，而 render-core 刻意不 import
   * typography（它同时服务没有排版子系统的 lab）。不在这里接上时，text / subtitle
   * 源全部返回 null —— 沙盒里的单帧与逐帧截图只剩黑底和时间戳，而且不报错。
   */
  const fonts = new FontRegistry();
  fonts.registerBundled();
  const textBackends = createTextBackendRegistry(createOffscreenHost(), fonts);
  const textRaster = new TypographyRuntime(core.kit, textBackends, fonts, {
    onReady: () => store.invalidate(),
    fps: () => store.project.fps,
    projectSeed: () => store.project.seed,
    scriptsEnabled: () => opts.scriptsEnabled?.() ?? false,
    // 沙盒取帧是暂停态：走 exact 烘焙路径，不启用播放期的分段镜头。
    isPlaying: () => false,
  });
  core.sources.setTextResolver(textRaster.resolve);
  textRaster.resolveImage = resolveImageAsset;
  textRaster.isImageOffline = (assetId) => !assets.has(assetId);
  textRaster.offlineLabel = tr('pool.offline');
  textRaster.customThemes = () => store.project.customThemes ?? [];
  textRaster.defaultTheme = () => store.project.typographyTheme;
  /*
   * 取帧预热（与主应用同一条）：capture 的 renderAndRead 前会 await
   * renderer.prepareFrame；文字位图是异步光栅化的，不预烘就会在首帧拿到 null。
   */
  core.renderer.setPrewarm(async (p, t) => {
    await textRaster.prewarmFrame(p, t);
    await core.video.prepareProject(p, t, core.kit.w);
    await core.recall.prepare(p, t, core.kit.w);
  });
  core.renderer.setFontPrewarm((p) => textRaster.prewarmFonts(p));

  let released = false;
  return {
    store,
    assets,
    renderer: core.renderer,
    capture: core.capture,
    playT: 0,
    audioBuffer: (assetId: string) => audioBuffers.get(assetId) ?? null,
    musicSampler: () => musicSampler,
    threeRuntime: (): { probe: (clip: SourceClip, w: number, h: number) => Promise<ThreeProbeView> } => ({
      probe: core.three.probe,
    }),
    release() {
      if (released) return;
      released = true;
      core.capture.release();
      try {
        core.three.dispose();
      } catch {
        /* 建出来但没用到 three：释放失败不该影响关闭 */
      }
      try {
        core.layout.dispose();
      } catch {
        /* 同上 */
      }
      try {
        core.video.dispose();
      } catch {
        /* 同上 */
      }
      try {
        textRaster.dispose();
      } catch {
        /* 排版后端在后，释放失败只影响宿主清理，不该阻止关闭 */
      }
      core.renderer.kit.gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
