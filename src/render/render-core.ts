/**
 * render-core.ts — 合成根（composition root）：把「源解析 + 算法运行时 + 特效执行器
 * + 回放服务」装到一台 Renderer 上。
 *
 * 为什么单独一层：本模块 import `engine` + `algos` + `effects`，而
 * `algos/`、`effects/` 本就位于 `engine/` **之上**（见 effects/runner.ts、
 * algos/runtime.ts 的 import）。若把它塞进 `engine/`，就会形成
 * `engine → algos/effects → engine` 的层次倒挂。
 *
 *   core ← engine ← {effects, algos} ← render ← {ui, lab}
 *
 * 被两个宿主共用：
 *   - 主应用 `ui/app-state.svelte.ts::attachPreview`
 *   - 试炼场 `lab/lab-state.svelte.ts`
 * 所以这里的装配必须是**唯一真源**——两边各写一份的 bug 形态是
 * 「lab 里好好的，主应用里某类源不工作」，而且不会有任何报错。
 *
 * 刻意**不** import `typography/` `audio/` `exporters/`：
 * 那些是主应用专属，拉进来会把整棵排版/音频子树拖进 lab 的 bundle 图。
 * 主应用在自己的 attachPreview 里对返回的 renderer/sources 继续装它们。
 */

import { Renderer, type ExportSurface } from '../engine/renderer';
import { SourceManager } from '../engine/sources';
import { SpectrumTextures, type SpectrumSource } from '../engine/spectrum-texture';
import { WaveformTextures, type WaveformSource } from '../engine/waveform-texture';
import { BoxTracker } from '../engine/box-tracker';
import { GlyphAtlases } from '../engine/glyph-atlas';
import { CurveTextures } from '../engine/curve-texture';
import { LutTextures } from '../engine/lut-texture';
import { createVideoSourceManager, type VideoSourceManager } from '../engine/video-source';
import { BakeClient, type BakeResultCache } from '../algos/bake-client';
import { AlgoRuntime } from '../algos/runtime';
import { modTable } from '../core/modulation';
import { createEffectRunner } from '../effects/runner';
import { createTransitionRunner } from '../effects/transitions/runner';
import { createRecallService, type RecallService } from './recall';
import { createBakeSurface, type BakeSurface } from './bake-surface';
import { createExportSurface } from './export-surface';
import { createCaptureSurface, type CaptureSurface } from './capture-surface';
import { createThreeRuntime, type ThreeRuntime } from '../three/runtime';
import { createLayoutRuntime, type LayoutRuntime } from '../layout3d/runtime';
import { threeGeneratorProvider } from './three-source';
import type { AudioFeatureSource } from '../algos/feature-source';
import type { Kit } from '../engine/kit';
import type { Project } from '../core/schema';

/**
 * 装配只需要工程里的这几项：拍网格（曲线上下文）、种子（确定性随机）、
 * 帧率（`u_delta` = 1/fps）。
 */
export type RenderCoreProject = Pick<Project, 'beatGrid' | 'seed' | 'fps' | 'modulators'>;

export interface RenderCoreOpts {
  /**
   * **点访问**，不是传值。两个理由：
   *   - 主应用：`store.project` 会随切换工程而变，装配时取一次就冻住了；
   *   - lab：project 每帧重新合成，根本没有一个稳定的对象可以提前给。
   */
  getProject: () => RenderCoreProject;
  /**
   * 异步就绪回调（algo 烘焙 / 视频取帧）。主应用 → `store.invalidate()`
   * （只是能画了，工程内容没变）；lab → 请求重绘一帧。
   */
  onAlgoReady: () => void;
  /**
   * 插件提供的 three 代码（引用型片段的解析口）。
   *
   * 由装配点给：`agent/` 与 `render/` 都不认识插件宿主，而这条解析要在**每帧**
   * 的同步路径上走到（引用语义 = 改插件立刻生效，不能有缓存）。
   */
  getThreeCode?: (plugin: string, name: string) => string | null;
  /**
   * 频谱来源（`u_spectrum`）。**数据以接口注入**，所以这个文件依然不 import
   * `audio/` —— 「谁供数」是宿主的事：主应用给工程音频的频谱，lab 给合成频谱。
   * 不传也能跑：声明了 `u_spectrum` 的特效会读到一张零纹理（静音）。
   */
  spectrum?: SpectrumSource | null;
  /**
   * 波形来源（`u_wave`）：示波器那类样式要的是**原始样本**，频谱还原不出来
   * （相位已丢）。与 `spectrum` 同一条注入路径，不传 = 静音中线。
   */
  waveform?: WaveformSource | null;
  /**
   * 音频**特征**来源（rms / 分频 / onset 年龄 / 累积行程），供场景生成器读。
   * 与 `spectrum` 同样以接口注入（本文件依然不 import `audio/`）。
   * 不传也能跑：声明了这些 uniform 的场景会读到静音特征（画面偏暗、不脉动）。
   */
  features?: AudioFeatureSource | null;
  /**
   * 「这个 assetId 引用的媒体是不是**不存在**」的判据（「脱机媒体」占位符）。
   *
   * 与「素材还没加载好」必须分开：后者是每帧都在发生的正常状态（异步解码），
   * 给它画占位符会让正常加载满屏闪暗红。判据需要知道「仓里有没有这个素材」，
   * 那是宿主的知识（`engine` 不认识 `project/asset-store`），所以注入。
   * 不传 = 不画占位符（lab 的素材全是程序化生成，没有这个概念）。
   */
  isAssetOffline?: ((assetId: string) => boolean) | null;
  /**
   * 某条视频素材**第一次**解码失败（播放中取帧 / 导出取帧都算）。
   *
   * 由宿主变成一句用户能看见的话（主应用进底栏提示，lab 只在控制台）。
   * 不传 = 只记进 `stats().failures`（诊断用），界面沉默。
   */
  onVideoFailure?: (assetId: string, reason: string) => void;
  /** 可选共享的 CPU 侧烘焙缓存（离屏导出会话复用主预览结果，免重跑 Worker）。 */
  sharedBakeResults?: BakeResultCache;
}

export interface ExportRenderCore {
  renderer: Renderer;
  sources: SourceManager;
  video: VideoSourceManager;
  kit: Kit;
  spectrumTextures: SpectrumTextures;
  waveformTextures: WaveformTextures;
  tracker: BoxTracker;
  glyphs: GlyphAtlases;
  curves: CurveTextures;
  luts: LutTextures;
  bake: BakeClient;
  algos: AlgoRuntime;
  three: ThreeRuntime;
  layout: LayoutRuntime;
  recall: RecallService;
  /** 释放所有子运行时并显式丢失该离屏 WebGL2 上下文。 */
  dispose(): void;
}

export interface RenderCore {
  renderer: Renderer;
  sources: SourceManager;
  /** 视频取帧器。导出前要逐帧 `prepare()`，关闭工程时 `dispose()`。 */
  video: VideoSourceManager;
  kit: Kit;
  /** 频谱纹理池。宿主换音频来源时调 `setSource`。 */
  spectrumTextures: SpectrumTextures;
  /** 波形纹理（`u_wave`）。与频谱同一条注入路径；没有来源时恒为静音中线。 */
  waveformTextures: WaveformTextures;
  /**
   * 斑点追踪服务（`u_overlay`）。宿主**必须**在关工程时 `clear()` ——
   * 它持有每实例的探针目标与叠层纹理（见 `src/core/AGENTS.md` 的生命周期一条）。
   */
  tracker: BoxTracker;
  /**
   * 字形图集（`u_atlas`）。按 (字符序列, 字体) 缓存纹理，宿主不需要管它；
   * 暴露出来只为了诊断与 `clear()`。
   */
  glyphs: GlyphAtlases;
  /** 调色曲线表（`u_curve`）。与 `glyphs` 同一形态：谁装核心，谁就有。 */
  curves: CurveTextures;
  /**
   * `.cube` 查找表（`u_lut`）。
   *
   * 这里**故意不给它读取器**：`render-core` 不许 import `project/`（那会把
   * 台账 / 文件系统拖进 lab 的 bundle）。宿主（`app-state`）装配完再
   * `luts.setLoader(...)`；没设之前所有 LUT 都退化成「没载入」，画面原样。
   */
  luts: LutTextures;
  /** 烘焙客户端。暴露 `results` 供独立离屏导出核心复用 CPU 缓存。 */
  bake: BakeClient;
  /** 算法运行时。暴露出来是为了宿主能换特征来源（`setFeatureSource`）。 */
  algos: AlgoRuntime;
  /**
   * three 片段运行时（实验）。宿主**必须**在关工程 / 删片段时 `forget(clipId)` ——
   * 它按片段缓存场景与纹理，靠预算淘汰是淘汰不掉的。
   */
  three: ThreeRuntime;
  /**
   * 3D 草稿运行时。与 `three` 同一套生命周期：每个消费方 `bind()` 一份纹理，
   * 关工程 / 删片段时必须 `forget(clipId)`。
   */
  layout: LayoutRuntime;
  /**
   * 回放服务（闪回 / `recall` 型生成器）。宿主只在导出预热里用到 ——
   * `prepare()` 要把回放帧里的视频解到精确帧（见 `recall.ts`）。
   */
  recall: RecallService;
  /**
   * 预览缓存的**离屏烘焙面**（`bake-surface.ts`）：一帧渲进 FBO 再回读，
   * 与可见画布、预览那台合成器、主算法运行时全都互不干扰。
   */
  bakeSurface: BakeSurface;
  /** 项目导出的离屏面（`export-surface.ts`）：不占可见画布，支持真透明 Alpha。 */
  exportSurface: ExportSurface;
  /**
   * Agent 取帧的**离屏面**（`capture-surface.ts`）：任意尺寸出一帧，可见画布
   * 不动。取帧不再走 `setExportSize`，否则预览会在取帧期间变成一张放大的小图。
   */
  capture: CaptureSurface;
}

function assembleRenderCore(
  canvas: HTMLCanvasElement,
  opts: RenderCoreOpts,
) {
  // resolve / runEffect 先给空实现：Renderer 的构造要求它们在场，
  // 真正的实现在下面几行装配完才有（renderFrame 之前必须装完）。
  const renderer = new Renderer(canvas, () => null, () => {});
  const sources = new SourceManager(renderer.kit);
  sources.setAssetOfflineProbe(opts.isAssetOffline ?? null);
  const bake = new BakeClient(renderer.kit, opts.onAlgoReady, opts.sharedBakeResults);
  const algos = new AlgoRuntime(renderer.kit, bake);
  // 音频特征：与频谱同一条注入路径（见 RenderCoreOpts 的两条注释）。
  algos.setFeatureSource(opts.features ?? null);
  /*
   * 表达式里的音频量也从**同一个来源**取。走 `features.musicAt` 而不是另开一条
   * 注入口：多一条口子就多一个「某一侧忘了接 ⇒ 变量恒 0」的静默失败面，而
   * 生成器参数与 transform / 特效参数是两条不同的求值路径（`algos/runtime` 与
   * `engine/stack` + `effects/runner`），正好各需要一份。
   */
  const features = opts.features ?? null;
  const musicSampler = features?.musicAt ? (t: number) => features.musicAt!(t) : null;
  renderer.setMusicSampler(musicSampler);

  sources.setAlgoResolver((clip, t, frame) => {
    const p = opts.getProject();
    // 渲染尺寸是 renderer 的状态（预览 ≈960、导出 1920），不是片段的属性。
    return algos.resolve(
      clip,
      t,
      frame,
      p.beatGrid,
      p.seed,
      p.fps,
      renderer.kit.w,
      renderer.kit.h,
      modTable(p.modulators),
    );
  });

  /*
   * 视频：上传宽度取当前渲染宽度（预览 ≈960 时内存小一个量级，导出 1920
   * 时自动拿到全分辨率）。`kit.w` 是**取帧那一刻**的尺寸，不是装配时的。
   */
  const video = createVideoSourceManager(
    renderer.kit,
    (src, w, h) => sources.uploadImage(src, w, h),
    {
      onFrameReady: opts.onAlgoReady,
      // 速度曲线可以锚到拍：取帧要把网格带下去（见 core/speed.ts）。
      getGrid: () => opts.getProject().beatGrid,
      onFailure: opts.onVideoFailure,
    },
  );
  sources.setVideoResolver((clip, t) => video.frameFor(clip, t, renderer.kit.w));

  renderer.setResolver(sources.resolve);
  // 执行器本身无状态（历史都在 Compositor 的池子里），所以回放那台也复用它们。
  const runEffect = createEffectRunner(renderer.kit, () => opts.getProject().seed);
  const runTransition = createTransitionRunner(renderer.kit);
  renderer.setEffectRunner(runEffect);
  renderer.setTransitionRunner(runTransition);
  /*
   * 跳帧后让有状态模拟重新对齐（见 AlgoRuntime.alignSims），并清掉追踪状态。
   * 必须走 `Renderer.onSeek()` 这条唯一的路 —— 主应用与 lab 的每一个 seek
   * 入口都会经过它，各自记得调一次是不可能的维护方式。
   */
  const tracker = new BoxTracker(renderer.kit, () => opts.getProject().seed);
  renderer.setTracker(tracker);
  renderer.setSeekExtra(() => {
    algos.alignSims();
    tracker.reset();
  });

  const spectrumTextures = new SpectrumTextures(renderer.kit);
  spectrumTextures.setSource(opts.spectrum ?? null);
  renderer.setSpectrumTextures(spectrumTextures);
  /*
   * 波形：生成器侧的 `u_wave`。与频谱共用「谁供数」的注入方式，但**不给合成器** ——
   * 特效那边没有读波形的消费方，多绑一条就是白上传。
   */
  const waveformTextures = new WaveformTextures(renderer.kit);
  waveformTextures.setSource(opts.waveform ?? null);
  algos.setSpectrumTextures(spectrumTextures);
  algos.setWaveformTextures(waveformTextures);

  /*
   * 字形图集（`u_atlas`）：无条件建。它是纯 CPU 数据 + 一张纹理，没有跨帧
   * 状态，所以不需要注入口，也不需要 `onSeek` 清理 —— 与频谱「谁供数」不同。
   */
  const glyphs = new GlyphAtlases(renderer.kit);
  renderer.setGlyphAtlases(glyphs);
  const curves = new CurveTextures(renderer.kit);
  renderer.setCurveTextures(curves);
  const luts = new LutTextures(renderer.kit, () => null);
  renderer.setLutTextures(luts);
  /*
   * 蒙版素材（`MaskRef.kind === 'asset'`）：素材是普通 image，解析走素材管理器。
   * 与 `u_spectrum` 同一条「谁供数」的注入路径 —— `engine/` 不认识素材台账。
   */
  renderer.setMaskAssetResolver((assetId) => sources.resolveAssetImage(assetId));
  /*
   * `asset` 型参数（粒子精灵 / 发射密度图）：与蒙版同一份解析器、同一条
   * 注入路径。`AlgoRuntime` 不认识素材台账；`sources` 自己按 assetId 管
   * 纹理缓存与淘汰。回放那台独立 runtime 也要装（见 `recall.ts`）。
   */
  algos.setAssetResolver((assetId) => sources.resolveAssetImage(assetId));
  /*
   * 同一批素材的**像素**（没上传的那一份）。只有 `logo-sdf` 用：距离场是
   * 全局量，只能在 CPU 上算一遍再上传成纹理。与上一条同源同缓存身份，
   * 分成两条是因为消费方要的东西不一样（纹理 vs RGBA）。
   */
  algos.setAssetPixelsResolver((assetId) => sources.resolveAssetPixels(assetId));

  /*
   * three 片段（实验）。它的 `import('three')` 是懒的：工程里没有 three 片段时
   * 那 750 KB 一个字节都不下载。装在这里是因为三个消费方都要用同**一台**
   * 渲染器 —— 但各自 `bind()` 一份纹理（见 `three/runtime.ts` 文件头）：
   *
   *   main   → sources 的解析器
   *   recall → 闪回那台独立合成器
   *   bake   → 预览缓存的离屏烘焙面
   *
   * 漏掉后两个的表现是「闪回 / 缓存帧里混进主画面那一层」，不报错。
   */
  const three = createThreeRuntime(renderer.kit, {
    onReady: opts.onAlgoReady,
    getFps: () => opts.getProject().fps,
    // 种子进 `ctx.seed`：代码想要的「可复现随机」从它派生，而不是拿 Math.random
    // 假装有确定性（导出与预览是两次独立求值）。
    getSeed: () => opts.getProject().seed,
    // 素材纹理：three 有自己的上下文，主链那张用不了 —— 给它**已解码的源**，
    // 由它自己上传一份（按 assetId 缓存，素材换了才重建）。
    getImage: (assetId) => sources.resolveImageEntry(assetId),
    /*
     * 参数曲线 / 调制的求值上下文（three 片段与生成器共用一个 `resolveParam`）。
     * 取 `renderer.currentProject` 而不是 `opts.getProject()`：闪回（`recall`）
     * 与预览缓存（`bake`）渲的是**历史时刻的工程**，拿当前工程会让它们按
     * 播放头那一条曲线算 —— 而且只有回溯时才看得出来。
     */
    getResolveCtx: () => {
      const p = renderer.currentProject ?? opts.getProject();
      return {
        grid: p.beatGrid,
        fps: p.fps,
        seed: p.seed,
        mods: modTable(p.modulators),
        music: musicSampler,
      };
    },
    ...(opts.getThreeCode ? { getThreeCode: (ref) => opts.getThreeCode!(ref.plugin, ref.name) } : {}),
  });
  sources.setThreeResolver(three.bind('main'));
  /*
   * `kind:'three'` 生成器：同一台 three 运行时、同一个消费方（`'main'`）——
   * 生成器的画面与手写 three 片段在这里没有任何区别（缓存、回收、参数签名
   * 全共用）。少了这一行的表现是「新加的 three 生成器是一片空白」，而它的
   * 片段类型是 `algo`，与 three 片段那条分支完全不相干。
   */
  algos.setThreeSource(threeGeneratorProvider(three.bind('main')));

  /*
   * 3D 草稿：**自己一台 GL 上下文**（与 three 片段同一个理由，见 layout3d/runtime.ts）。
   * 三个消费方同样各绑一份。漏掉 recall / bake 的表现与 three 一模一样：
   * 闪回与缓存帧里那一层是空的，主画面完全正常。
   */
  const layout = createLayoutRuntime(renderer.kit, { onReady: opts.onAlgoReady });
  sources.setLayoutResolver(layout.bind('main'));

  /*
   * 回放（闪回）：`recall` 型生成器向它索取「时间轴上过去的整帧」。
   *
   * 装配在最后一步是必须的 —— 它要复用上面那一批（源管理器、视频、烘焙、
   * 频谱、字形），自己再起一台独立的 Compositor + AlgoRuntime（理由见
   * `recall.ts` 文件头）。工程从 `Renderer.currentProject` 取：那是「这一帧
   * 用的是哪份工程」的唯一权威。
   */
  const recall = createRecallService({
    kit: renderer.kit,
    getProject: () => renderer.currentProject,
    sources,
    video,
    bake,
    features: opts.features ?? null,
    spectrum: spectrumTextures,
    wave: waveformTextures,
    glyphs,
    curves,
    luts,
    runEffect,
    runTransition,
    three: three.bind('recall'),
    layout: layout.bind('recall'),
  });
  algos.setRecallProvider(recall.provider);

  return {
    renderer,
    sources,
    video,
    kit: renderer.kit,
    spectrumTextures,
    waveformTextures,
    tracker,
    glyphs,
    curves,
    luts,
    bake,
    algos,
    three,
    layout,
    recall,
    runEffect,
    runTransition,
    musicSampler,
  };
}

export function createRenderCore(
  canvas: HTMLCanvasElement,
  opts: RenderCoreOpts,
): RenderCore {
  const base = assembleRenderCore(canvas, opts);
  const {
    renderer,
    sources,
    video,
    kit,
    spectrumTextures,
    waveformTextures,
    tracker,
    glyphs,
    curves,
    luts,
    bake,
    algos,
    three,
    layout,
    recall,
    runEffect,
    runTransition,
    musicSampler,
  } = base;

  /*
   * 预览缓存的离屏烘焙面。**必须排在 recall 之后**：它要把闪回出口传给自己的
   * 那台独立运行时（烘焙帧里也可能有闪回片段）。
   *
   * `getProject` 与闪回走同一个权威（`Renderer.currentProject`）：它只被用来取
   * 求值上下文（beatGrid / seed / fps / modulators），不是「这一帧渲哪份工程」。
   */
  const bakeSurface = createBakeSurface({
    kit,
    getProject: () => renderer.currentProject,
    sources,
    bake,
    features: opts.features ?? null,
    spectrum: spectrumTextures,
    wave: waveformTextures,
    glyphs,
    curves,
    luts,
    runEffect,
    runTransition,
    recall: recall.provider,
    three: three.bind('bake'),
    layout: layout.bind('bake'),
  });

  const exportSurface = createExportSurface({
    kit,
    getProject: () => renderer.currentProject,
    sources,
    bake,
    features: opts.features ?? null,
    spectrum: spectrumTextures,
    wave: waveformTextures,
    glyphs,
    curves,
    luts,
    runEffect,
    runTransition,
    recall: recall.provider,
    three: three.bind('export'),
    layout: layout.bind('export'),
    music: musicSampler,
  });
  renderer.setExportSurface(exportSurface);

  return {
    renderer,
    sources,
    video,
    kit,
    spectrumTextures,
    waveformTextures,
    tracker,
    glyphs,
    curves,
    luts,
    bake,
    algos,
    three,
    layout,
    recall,
    bakeSurface,
    exportSurface,
    capture: createCaptureSurface({
      kit,
      // 主链那一份 resolver：与预览看到的是同一批纹理（见 capture-surface 文件头）。
      resolve: sources.resolve,
      sources,
      spectrum: spectrumTextures,
      glyphs,
      curves,
      luts,
      runEffect,
      runTransition,
      music: musicSampler,
    }),
  };
}

/** 精简的离屏导出核心：与 `createRenderCore` 共用装配，但跳过烘焙/导出/取帧辅助面。 */
export function createExportCore(
  canvas: HTMLCanvasElement,
  opts: RenderCoreOpts,
): ExportRenderCore {
  const {
    renderer,
    sources,
    video,
    kit,
    spectrumTextures,
    waveformTextures,
    tracker,
    glyphs,
    curves,
    luts,
    bake,
    algos,
    three,
    layout,
    recall,
  } = assembleRenderCore(canvas, opts);

  let disposed = false;
  return {
    renderer,
    sources,
    video,
    kit,
    spectrumTextures,
    waveformTextures,
    tracker,
    glyphs,
    curves,
    luts,
    bake,
    algos,
    three,
    layout,
    recall,
    dispose() {
      if (disposed) return;
      disposed = true;
      const safe = (fn: () => void) => {
        try {
          fn();
        } catch {
          /* 单项清理失败不能阻止后续 GL 上下文释放 */
        }
      };
      safe(() => three.dispose());
      safe(() => layout.dispose());
      safe(() => video.dispose());
      safe(() => bake.dispose());
      safe(() => tracker.clear());
      safe(() => luts.clear());
      safe(() => curves.clear());
      safe(() => glyphs.clear());
      safe(() => spectrumTextures.clear());
      safe(() => renderer.kit.gl.getExtension('WEBGL_lose_context')?.loseContext());
    },
  };
}
