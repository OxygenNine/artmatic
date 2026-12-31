/**
 * runtime.ts — 排版层的运行时：文档 → 位图 → GL 纹理 → 合成链。
 *
 * 与已有 BakeClient 完全同构的桥接（同步 resolver ↔ 异步光栅化）：
 *   缓存命中 → 同步返回纹理
 *   未命中   → 返回 null（这一层这帧缺席）+ 异步光栅化 → onReady() →
 *              store.invalidate() → 下一帧 rAF 重绘
 *
 * 唯一超出 BakeClient 的地方是导出：导出的紧循环没有「缺席一帧」的余地，
 * 所以 renderer.prepareFrame / prewarmFonts 暴露了可 await 的预热入口。
 *
 * 缓存键 = (docHash, 输出尺寸, 本地帧号)。静态文档的帧号是 null ——
 * 一张标题卡整个片段生命期只光栅化一次。
 *
 * ## 淘汰的两条不变量（2026-10-12）
 *
 * 1. **预算按机器派生**（`limits.textRasterMB`，见 `core/capacity.ts`），
 *    不再是写死的 48 MB。
 * 2. **不许淘汰「这一帧在屏的层」**（`protectedKeys`）。上限与「这一帧要画什么」
 *    冲突时保画面，并把超支报进 `stats().overBudget`。
 *
 * 第 2 条是踩出来的：导出期条目上限写死 2，而一帧有 3 层排版时每帧必有一层被
 * 淘汰，导出态又没有「缺帧顶上」的回退 ⇒ 那一层这帧真的没有，表现是逐帧闪烁。
 * **上限必须罩得住当前实际要画的东西** —— 换成字节预算也一样，所以两条都要在。
 */

import { drawSizeFor } from '../engine/placement.frag';
import { buildStack, transitionSources, walkOps } from '../engine/stack';
import { getLimits, mbToBytes } from '../core/capacity';
import type { CameraLayer, SourceTexture } from '../engine/compositor';
import type { Kit } from '../engine/kit';
import type { TextResolver } from '../engine/sources';
import type { Project, SourceClip } from '../core/schema';
import { docHash, frameKeyFor, rasterKey, rasterKeyForDoc } from './cache-key';
import { depthRuns, parallaxOf, rasterDensity, type Parallax } from './camera';
import { cameraMarginOverTrack, hasCameraAnimation, withCameraAt } from './camera-tracks';
import type { TypographyDocument } from './document';
import type { TypographyTheme } from './theme';
import type { FontProvider } from './font-provider';
import type { RasterRequest, TextBackendRegistry } from './rasterizer';
import { hasRenderTypoHooks } from './hook-registry';
import { subtitleDocument } from './subtitle-doc';

/**
 * 片段 → 这一帧要光栅化的文档。
 *
 * 排版片段直接给文档；字幕片段按**当前渲染尺寸**现合成一份单元素文档
 * （见 `subtitle-doc.ts`）。其余源类型返回 null。
 */
function docOfClip(clip: SourceClip, w: number, h: number): TypographyDocument | null {
  if (clip.source.type === 'text') return clip.source.doc;
  if (clip.source.type === 'subtitle') return subtitleDocument(clip.source, { w, h });
  return null;
}

/**
 * 合成器施镜头时最多拆几段（`docs/typography-perf.md` §B2）。
 *
 * 每段是一张**全画布**位图（含留边），内存与一次性捕获成本都随段数线性涨；
 * 超过这个数就退回「镜头烘进位图」——那条路每帧一次捕获，但只有一张位图。
 */
export const MAX_LIVE_RUNS = 4;
/**
 * 留边的量化步长（文档 px）。
 *
 * 留边进缓存键，而它是镜头轨道的函数 —— 不量化的话拖一下 zoom 滑杆，
 * 每跨一个像素就重烘每一段。量化到 64 px 之后只有跨格子才重烘一次。
 */
const COVER_STEP = 64;

/**
 * 条目数的**次级**上限：只防「一帧一个新键」那种抖动，容量主要由字节预算管
 * （`limits.textRasterMB`，按机器派生）与「不许淘汰在屏层」那条不变量管。
 */
export const MAX_RASTER_ENTRIES = 32;
/**
 * 导出期条目数的**下限**（真正的上限是 `exportKeep`，见 `prewarmFrame`）。
 *
 * 原意是「导出是顺序的，留着历史纯属浪费显存」，所以压到 2。但**上限必须罩得住
 * 这一帧真的会被画到的排版层个数**：一帧有 3 层排版（本项目就是「字幕 + 上下黑边 +
 * 标题卡」，黑边与字幕是静态文档、标题卡是动画文档）时，写死 2 会让三层每帧互相
 * 淘汰 —— 每帧必有一层被淘汰，而导出态**没有**「缺帧用最近一帧顶上」那条回退
 * （见 `resolve`），于是那一层这帧真的没有。表现是逐帧闪烁，且哪一层缺是竞态决定的。
 */
export const EXPORT_ENTRIES = 2;

export type { TextResolver };

interface CacheEntry {
  tex: WebGLTexture;
  w: number;
  h: number;
  bytes: number;
  used: number;
}

/** 「镜头下放到合成器」的一段：一份**不含镜头**的文档 + 它覆盖的文档矩形。 */
interface LiveRun {
  /** 该段独有的元素子文档（`camera` 已摘掉）。 */
  doc: TypographyDocument;
  depth: number;
  /** 段位图的文档哈希（镜头轨道不进哈希，见 `cache-key.ts::hashableDoc`）。 */
  hash: string;
  /** 覆盖的文档矩形（含留边），文档 px。 */
  coverW: number;
  coverH: number;
}

interface LivePlan {
  docW: number;
  docH: number;
  /** 画布外留边（量化后，文档 px，四边各一份），见 `css.ts::coverStyle`。 */
  cover: { x: number; y: number };
  runs: LiveRun[];
}

export interface TypographyRuntimeOptions {
  /** 新的位图就绪时调用 —— 与 BakeClient 一样接到 `store.invalidate()`。 */
  onReady: () => void;
  /** 取当前工程 fps。用回调而不是字段，避免「忘了同步」这一类 bug。 */
  fps: () => number;
  /**
   * 工程种子（`Project.seed`）。脚本的 `ctx.rand(i)` 由它派生。
   * 函数而不是数字：切工程后这里必须读到新工程的那份。
   */
  projectSeed: () => number;
  /**
   * 脚本总开关（UiPrefs.runTypoScripts）。**函数**：偏好改了立刻生效，
   * 不需要重建 runtime；键里的模式盐也跟着变（见 `keyFor`）。
   */
  scriptsEnabled: () => boolean;
  /**
   * 播放头是否在走。**函数**同理：播放 / 暂停是每次 rAF 都在变的状态。
   * 只有超采样密度读它（见 `densityFor`），导出期不读。
   */
  isPlaying: () => boolean;
}

export class TypographyRuntime {
  /** 0.25 / 0.5 / 1 = 低画质预览档。默认 1（跟随渲染尺寸）。 */
  previewScale = 1;

  private readonly entries = new Map<string, CacheEntry>();
  /** 在飞的捕获；存 Promise 让导出的 prewarmFrame 能等待同一帧。 */
  private readonly inflight = new Map<string, Promise<void>>();
  /**
   * 在飞中的**去重槽位**（`片段 id | 位图尺寸`）。
   *
   * 只给预览的 `schedule` 用，见那里的注释：同一层同时只该有一单在飞。
   * 导出的 `bakeNow` 不写它 —— 导出要的是「这一帧必须烘出来」，不是「少排队」。
   */
  private readonly inflightSlots = new Set<string>();
  /**
   * `docHash|WxH` → 该文档在该尺寸下**最近一次**已烘焙好的条目键。
   *
   * 动画文档的缓存键含帧号 ⇒ 播放头每前进一帧就是一次 miss，而光栅化是异步的，
   * 等它完成时播放头往往已经走到下一帧 —— 于是每一帧都错过、偶尔命中上一帧的产物，
   * 表现成「隔一帧消失一帧」的频闪。这里保留最近一帧，缺帧时**用它顶上**（与视频
   * 取帧「缺帧用最近的帧顶上」同构）：只落后一帧，不闪。导出走 `prewarmFrame`
   * 逐帧 await，永远是命中，不会用到这条回退。
   */
  private readonly latest = new Map<string, string>();
  private readonly livePlans = new WeakMap<
    TypographyDocument,
    { duration: number; plan: LivePlan | null }
  >();
  private clock = 0;
  /**
   * 完成的捕获次数（`upload` 的次数），只给 `stats()` 读。
   *
   * 排版唯一的性能量是**捕获次数**（单次 13–30ms，见 `docs/typography-perf.md`），
   * 而它从外面看不见：命中率、在飞去重、帧率量化都在这一层生效，画面看起来
   * 完全一样。没有这个读数就只能靠「主线程卡不卡」猜。
   */
  private rasters = 0;
  private exportMode = false;
  private exportSize: { w: number; h: number } | null = null;
  /** `dispose()` 之后不再上传：在飞的捕获回来时 GL 上下文可能已经换掉了。 */
  private disposed = false;
  /**
   * 导出期允许常驻的条目数。由 `prewarmFrame` 按「这一帧会被画到的排版层」抬高
   * （见 EXPORT_ENTRIES 的注释）：写死数字会在层数多于一帧的上限时每帧互相淘汰。
   */
  private exportKeep = EXPORT_ENTRIES;

  /*
   * 「这一帧在屏的层」—— 淘汰时**必须保住**的那些键。
   *
   * 这是本模块的第二条不变量（第一条是「预算按机器派生」）：**上限必须罩得住
   * 当前实际要画的东西**。只要它俩冲突，正确的做法是保住画面对不对，而不是
   * 让上限赢 —— 上限赢的表现是「某一层隔帧消失」，用户看到的是闪烁，
   * 而我们是**静默**地少画了一层。
   *
   * 判据是「当前帧 ∪ 上一帧」：`resolve` 是在渲染中被逐个调用的，淘汰却可能发生在
   * 两帧之间（异步光栅化落地时 upload → evict）。此刻屏幕上还是上一帧的画面，
   * 所以上一帧的集合同样不许动 —— 这正是老注释里「保留当前帧 ±1」想表达的意思。
   */
  private live = new Set<string>();
  private livePrev = new Set<string>();
  private liveT = Number.NaN;
  /** 预算罩不住在屏层时置位（保画面优先）；读数在 `stats()` 里，别静默。 */
  private overBudget = false;

  private markLive(key: string, t: number): void {
    if (t !== this.liveT) {
      this.liveT = t;
      this.livePrev = this.live;
      this.live = new Set();
    }
    this.live.add(key);
  }

  /** 不许被淘汰的键集合（当前帧 ∪ 上一帧）。 */
  private protectedKeys(): Set<string> {
    if (this.livePrev.size === 0) return this.live;
    if (this.live.size === 0) return this.livePrev;
    return new Set([...this.live, ...this.livePrev]);
  }

  constructor(
    private readonly kit: Kit,
    private readonly backends: TextBackendRegistry,
    private readonly fonts: FontProvider,
    private readonly opts: TypographyRuntimeOptions,
  ) {}

  /* ------------------------------------------------------------ 同步解析 */

  readonly resolve: TextResolver = (clip, t, renderW, renderH) => {
    const composed = docOfClip(clip, renderW, renderH);
    if (!composed) return null;
    const localSec = t - clip.start;
    // 镜头动画在这一帧的值（没有轨道时原样返回，零成本）。
    const doc = withCameraAt(composed, localSec);

    /*
     * 播放期：镜头由合成器施加，每段位图是**不含镜头**的静态图 ——
     * 镜头动多少帧都不再捕获（`docs/typography-perf.md` §B2）。
     *
     * 段没齐就走下面的 exact 路（这一帧仍出图，不出现「半个排版层」）。
     * 导出不走这里：`liveActive()` 把 `exportMode` 挡掉，成片永远是烘进位图的那张。
     */
    const plan = this.livePlanFor(clip);
    if (plan && this.liveActive()) {
      const live = this.resolveLive(plan, clip, doc, localSec, renderW, renderH, t);
      if (live) return live;
    }

    const size = this.rasterSizeFor(clip, doc.size.w, doc.size.h, renderW, renderH);
    const key = this.keyFor(doc, localSec, size.w, size.h);
    // 先记「这一帧要它」再判命中：**没命中也是要**（下一帧就会命中），
    // 而淘汰正好可能落在这两帧之间。
    this.markLive(key, t);

    const hit = this.entries.get(key);
    if (hit) {
      hit.used = ++this.clock;
      return { tex: hit.tex, w: hit.w, h: hit.h };
    }

    this.schedule(key, doc, size.w, size.h, localSec, clip.end - clip.start, clip.id);

    // 预览缺帧时用同一个文档+尺寸下最近烘焙好的那一帧顶上，避免「隔一帧消失一帧」。
    // 导出不走这条（prewarmFrame 已逐帧 await，必命中）。
    if (!this.exportMode) {
      const sizeKey = sizeKeyOf(key);
      const fb = this.latest.get(sizeKey);
      if (fb) {
        const e = this.entries.get(fb);
        if (e) {
          e.used = ++this.clock;
          return { tex: e.tex, w: e.w, h: e.h };
        }
        this.latest.delete(sizeKey);
      }
    }
    return null; // 这一层这帧缺席；准备好后 onReady 会触发下一帧重绘
  };

  private keyFor(doc: TypographyDocument, localSec: number, w: number, h: number): string {
    const localFrame = Math.round(localSec * this.opts.fps());
    const scripts = this.opts.scriptsEnabled();
    const hooks = hasRenderTypoHooks();
    return rasterKeyForDoc(doc, w, h, frameKeyFor(doc, localFrame, scripts, hooks), {
      scriptsActive: scripts,
      hooksActive: hooks,
      density: this.densityFor(doc, w, h),
      theme: this.defaultTheme(),
    });
  }

  /**
   * 光栅化的**超采样密度**（1..2）—— 策略在 `camera.ts::rasterDensity`
   * （纯函数、有单测），这里只负责把「此刻的播放 / 导出状态」与机器上限喂进去。
   *
   * `preview = false` 是一次性烘焙（`rasterizeOnce`）：那是「转为图片」的产物，
   * 会被当素材反复看，不能因为此刻正在播放就少超采样。
   */
  private densityFor(doc: TypographyDocument, w: number, h: number, preview = true): number {
    return rasterDensity(doc, w, h, {
      playing: preview && this.opts.isPlaying(),
      exporting: this.exportMode,
      oneShot: !preview,
      edge: getLimits().rasterEdge,
    });
  }

  /**
   * 光栅化的目标像素尺寸。
   *
   * 关键点：**不需要任何 `if (isExport)` 分支**。`renderW/renderH` 就是
   * kit.w/kit.h —— 预览时它已经是适配后的小尺寸，导出时它就是输出分辨率
   * （renderer.setExportSize）。所以「0.25x 预览 / 1.00x 导出」是这条式子的
   * 自然结果，而不是一个要维护的开关。
   *
   * 尺寸按文档宽高比推导：纹理的宽高比与文档一致时，compositor 的
   * drawSizeFor 算出来的摆放尺寸与光栅分辨率无关 —— 也就是说调 previewScale
   * 只影响清晰度，不影响版式。
   */
  private rasterSizeFor(
    clip: SourceClip,
    docW: number,
    docH: number,
    renderW: number,
    renderH: number,
  ): { w: number; h: number } {
    const [dW, dH] = drawSizeFor(clip.fit, renderW, renderH, docW, docH, 1, 1);
    const kW = dW / docW;
    const kH = dH / docH;
    const s = this.previewScale;
    // 边长上限来自机器能力（`limits.rasterEdge`）：8K 工程在大显存机器上放宽，
    // 小机器上维持 4096 别把一张位图做成几百 MB。
    const edge = getLimits().rasterEdge;
    return {
      w: clampInt(docW * kW * s, edge),
      h: clampInt(docH * kH * s, edge),
    };
  }

  /* ---------------------------------------------------- 镜头下放到合成器 */

  /**
   * 只在**播放中**换这条路。暂停 / 拖动 / 导出 / 一次性烘焙都走 `exact`：
   * 那条路把镜头烘进位图，清晰度是 `cameraDensity` 给的全质。
   */
  private liveActive(): boolean {
    return !this.exportMode && this.opts.isPlaying();
  }

  /**
   * 这条片段能不能走「合成器施镜头」。`null` = 不能，退回烘进位图。
   *
   * 判据全部是**结构性**的（与帧无关），所以整条片段的选路是稳定的 ——
   * 逐帧改主意会让画面在两条路径之间来回跳（清晰度不同，能看出来）。
   *
   * 每条否决理由对应的失效形态都不报错，只能靠这里挡住：
   *  - **没有镜头轨道** → 位图本来就只烘一次，换路只赔清晰度；
   *  - **元素动画 / 脚本 / 插件钩子** → 位图逐帧变，分段只会把 1 次捕获变成 N 次；
   *  - **非 normal 的 mix-blend-mode** → 它的背景板可能在别的段里；
   *  - **一个组合的成员被拆到两段** → 底板会画两次，每次只框住半个组；
   *  - **留边超出上限** → 5% 的 zoom 要 20× 外扩，烘不起。
   */
  private livePlanFor(clip: SourceClip): LivePlan | null {
    if (clip.source.type !== 'text') return null;
    const doc = clip.source.doc;
    const duration = clip.end - clip.start;
    const cached = this.livePlans.get(doc);
    if (cached && cached.duration === duration) return cached.plan;
    const plan = this.buildLivePlan(doc, duration);
    this.livePlans.set(doc, { duration, plan });
    return plan;
  }

  private buildLivePlan(doc: TypographyDocument, duration: number): LivePlan | null {
    if (!hasCameraAnimation(doc)) return null;
    if (hasRenderTypoHooks()) return null;
    if (this.opts.scriptsEnabled() && (doc.scripts ?? []).some((s) => s.enabled && s.code.trim())) {
      return null;
    }
    if (doc.elements.some((e) => e.animations.length > 0)) return null;
    if (doc.elements.some((e) => e.visible && e.blend !== 'normal')) return null;

    const cap = 0.5 * Math.max(doc.size.w, doc.size.h);
    const margin = cameraMarginOverTrack(doc, duration);
    if (margin.x > cap || margin.y > cap) return null;
    const cover = {
      x: Math.min(cap, Math.ceil(Math.max(0, margin.x) / COVER_STEP) * COVER_STEP),
      y: Math.min(cap, Math.ceil(Math.max(0, margin.y) / COVER_STEP) * COVER_STEP),
    };

    const runs = depthRuns(doc);
    if (runs.length === 0 || runs.length > MAX_LIVE_RUNS) return null;
    // 组合的底板只有一个框：成员被拆到两段就会出现两个框。
    const runOf = new Map<string, number>();
    runs.forEach((r, i) => {
      for (const id of r.ids) runOf.set(id, i);
    });
    const groupRun = new Map<string, number>();
    for (const el of doc.elements) {
      if (!el.visible || !el.groupId) continue;
      const r = runOf.get(el.id);
      if (r === undefined) continue;
      const prev = groupRun.get(el.groupId);
      if (prev !== undefined && prev !== r) return null;
      groupRun.set(el.groupId, r);
    }

    // 段位图**不含镜头**：`camera` 摘掉之后 `parallaxSignature` 恒为空，
    // 元素样式也不会带视差（`css.ts::parallaxTransform` 见不到相机就原样返回）。
    const bare: TypographyDocument = { ...doc, camera: undefined };
    const coverW = doc.size.w + cover.x * 2;
    const coverH = doc.size.h + cover.y * 2;
    const live: LiveRun[] = [];
    for (const run of runs) {
      const keep = new Set(run.ids);
      const runDoc: TypographyDocument = {
        ...bare,
        elements: bare.elements.filter((e) => keep.has(e.id)),
      };
      live.push({
        doc: runDoc,
        depth: run.depth,
        // 镜头轨道不进哈希：位图与镜头无关，留着会让拖 zoom 重烘每一段。
        hash: docHash(runDoc, true),
        coverW,
        coverH,
      });
    }
    return { docW: doc.size.w, docH: doc.size.h, cover, runs: live };
  }

  /**
   * 取这一帧的分段位图。**任何一段缺席就整体返回 null** —— 画一半的话，
   * 摇镜头时元素会逐个浮现（而且是在播放中间，比整层晚一帧更坏）。
   */
  private resolveLive(
    plan: LivePlan,
    clip: SourceClip,
    doc: TypographyDocument,
    localSec: number,
    renderW: number,
    renderH: number,
    t: number,
  ): SourceTexture | null {
    const size = this.rasterSizeFor(clip, plan.docW, plan.docH, renderW, renderH);
    const k = size.w / Math.max(1, plan.docW);
    const edge = getLimits().rasterEdge;
    const scripts = this.opts.scriptsEnabled();
    const hooks = hasRenderTypoHooks();
    const layers: CameraLayer[] = [];
    let missing = false;
    for (const run of plan.runs) {
      const w = Math.max(1, Math.min(edge, Math.round(run.coverW * k)));
      const h = Math.max(1, Math.min(edge, Math.round(run.coverH * k)));
      // 静态键：段位图与 `t` 无关（选路时已经挡住元素动画 / 脚本 / 钩子）。
      const key = rasterKey({
        docHash: run.hash,
        w,
        h,
        frame: null,
        scriptsActive: scripts,
        hooksActive: hooks,
        ...(doc.theme ? {} : { theme: this.defaultTheme() }),
      });
      this.markLive(key, t);
      const hit = this.entries.get(key);
      if (hit) {
        hit.used = ++this.clock;
        layers.push({
          tex: hit.tex,
          w: hit.w,
          h: hit.h,
          coverW: run.coverW,
          coverH: run.coverH,
          cam: parallaxOf(doc, { depth: run.depth }),
        });
      } else {
        missing = true;
        this.scheduleLive(run, key, w, h, clip, plan.cover);
      }
    }
    if (missing || layers.length === 0) return null;
    return {
      tex: layers[0]!.tex,
      w: layers[0]!.w,
      h: layers[0]!.h,
      layers,
      docW: plan.docW,
      docH: plan.docH,
    };
  }

  /**
   * 烘一段。与 `schedule` 同一套纪律（同层只留一单），但键是静态的：
   * 一次烘焙之后整条片段不再产生捕获。
   *
   * `localSec` / `duration` 传 0 / 片段长度：段位图里没有任何逐帧的东西
   * （元素动画、脚本、钩子都被选路挡住了），传 t 只会让「同一键不同 t」
   * 看起来有意义而实际没有。
   */
  private scheduleLive(
    run: LiveRun,
    key: string,
    w: number,
    h: number,
    clip: SourceClip,
    cover: { x: number; y: number },
  ): void {
    if (this.inflight.has(key)) return;
    const slot = `${clip.id}|live|${run.hash.slice(0, 8)}|${w}x${h}`;
    if (this.inflightSlots.has(slot)) return;
    this.inflightSlots.add(slot);
    const job = (async () => {
      try {
        const canvas = await this.backends
          .pick()
          .rasterize(
            this.requestFor(run.doc, w, h, 0, Math.max(1, clip.end - clip.start), true, {
              density: 1,
              cover,
            }),
          );
        this.upload(key, canvas, w, h);
        if (!this.disposed) this.opts.onReady();
      } catch (err) {
        console.error('[typo] 光栅化失败', err);
      } finally {
        this.inflight.delete(key);
        this.inflightSlots.delete(slot);
      }
    })();
    this.inflight.set(key, job);
  }

  /* ------------------------------------------------------------ 异步烘焙 */

  /**
   * 一份光栅化请求。三处调用（异步 / 导出预热 / 单帧烘焙）共用它 ——
   * 每处各拼一份的形态是「预览跑脚本、导出不跑」这类最难发现的差异。
   */
  private requestFor(
    doc: TypographyDocument,
    w: number,
    h: number,
    localSec: number,
    duration: number,
    preview = true,
    over?: { density?: number; cover?: { x: number; y: number } },
  ): RasterRequest {
    return {
      doc,
      width: w,
      height: h,
      // 密度只影响清晰度、不影响版式：后端按它提高截图分辨率再缩回目标尺寸。
      density: over?.density ?? this.densityFor(doc, w, h, preview),
      ...(over?.cover ? { cover: over.cover } : {}),
      localSec,
      fps: this.opts.fps(),
      duration,
      seed: this.opts.projectSeed(),
      scriptsActive: this.opts.scriptsEnabled(),
      resolveImage: this.resolveImage,
      isImageOffline: this.isImageOffline,
      offlineLabel: this.offlineLabel,
      customThemes: this.customThemes(),
      defaultTheme: this.defaultTheme(),
    };
  }

  /**
   * 预览的异步烘焙。
   *
   * **同一层已经有在飞的，就别再排**（`docs/typography-perf.md` A1）：后端是一条
   * 串行链，每单 13–30ms，而播放时播放头每帧都换一个精确键 ⇒ rAF 每帧排一单、
   * 链越积越长，主线程被这些**注定被丢弃**的捕获占满，表现是交互发黏，
   * 而画面并不会更好（晚到的帧本来就用 `latest` 顶上；那一单落地后
   * `onReady` 再触发一次重绘，真正需要的那一帧到那一刻才排）。
   *
   * 去重槽位是 **`(片段 id, 位图尺寸)`**，不是缓存桶（`sizeKeyOf`）：
   * 桶只认 `docHash|WxH|模式盐`，而**同一份文档可以被两条片段各用一次**
   * （复制粘贴出来的标题卡，起点不同、时间上重叠）—— 它们在同一个桶里却是
   * 两个不同的 `localSec`，按桶去重会让其中一层显示**另一层的那一帧**。
   * 桶里那些「同一条片段的别的帧」才是该被跳过的过期候选。
   *
   * 导出期整条不吃（`prewarmFrame` 逐帧 await，跳过就是那一帧真的没有）。
   */
  private schedule(
    key: string,
    doc: TypographyDocument,
    w: number,
    h: number,
    localSec: number,
    duration: number,
    clipId: string,
  ): void {
    if (this.inflight.has(key)) return;
    const slot = `${clipId}|${w}x${h}`;
    if (!this.exportMode && this.inflightSlots.has(slot)) return;
    this.inflightSlots.add(slot);
    const backend = this.backends.pick();
    const job = backend
      .rasterize(this.requestFor(doc, w, h, localSec, duration))
      .then((canvas) => {
        this.upload(key, canvas, w, h);
        if (!this.disposed) this.opts.onReady();
      })
      .catch((err) => {
        console.error('[typo] 光栅化失败', err);
      })
      .finally(() => {
        this.inflight.delete(key);
        this.inflightSlots.delete(slot);
      });
    this.inflight.set(key, job);
  }

  /** 图片素材的 URL 解析。由编辑器注册；未注册时该元素这帧缺席。 */
  resolveImage: (assetId: string) => string | null = () => null;
  /**
   * 图片素材「脱机」判据（引用不存在 → 画面给暗红占位符）。
   * 与 `resolveImage` 返回 null 是两件事，见 `BuildDocOptions.isImageOffline`。
   */
  isImageOffline: (assetId: string) => boolean = () => false;
  /** 占位符文字（「脱机媒体」，宿主从 i18n 注入；空 = 只画图标）。 */
  offlineLabel = '';
  /**
   * 工程自定义配色方案。**函数而不是数组**：宿主会在切换工程后换掉返回内容
   * （数组是值，切了工程这里还留着上一份 —— 「A 工程的自定义配色跑进 B 工程」）。
   * 每次光栅化请求时才读，见 `RasterRequest.customThemes`。
   */
  customThemes: () => TypographyTheme[] = () => [];
  /**
   * 工程默认色板 id：文档没有 `doc.theme` 时继承它（`Project.typographyTheme`）。
   * 同样是函数 —— 切工程后不能留上一份（与 `customThemes` 同一条理由）。
   */
  defaultTheme: () => string | undefined = () => undefined;

  /* ------------------------------------------------------------ 导出预热 */

  /**
   * 把命中 t 的所有排版层预烘到当前渲染尺寸。
   *
   * 这是本模块对既有结构唯一的侵入（导出循环里多一次 await）。
   * 它与 `await sink.submit` 同类：是渲染前准备 + 协作式背压，
   * 不是第二个时钟 —— 硬约束 1.1 禁止的是「用 rAF 驱动导出」。
   *
   * 走 `buildStack` 而不是自己遍历 tracks，与 `video-source.ts::prepareProject`
   * 是同一条纪律：**要烘的是这一帧真的会被画到的那些层**，而转场会在片段自己的
   * span 之外求值（窗口前半段的入画片段 `localSec < 0`）—— 自己按
   * `t ∈ [clip.start, clip.end)` 筛会漏掉它，而导出态没有「缺帧顶上」那条回退，
   * 漏掉就是那一侧真的没有（动画文档每帧都是新键，等异步光栅化回来时这一帧早过去了）。
   */
  async prewarmFrame(project: Project, t: number, targetSize?: { w: number; h: number }): Promise<void> {
    const rw = targetSize?.w ?? this.exportSize?.w ?? this.kit.w;
    const rh = targetSize?.h ?? this.exportSize?.h ?? this.kit.h;
    const jobs: Promise<void>[] = [];
    const keys = new Set<string>();
    const bake = (clip: SourceClip): void => {
      const composed = docOfClip(clip, rw, rh);
      if (!composed) return;
      const localSec = t - clip.start;
      const doc = withCameraAt(composed, localSec);
      const size = this.rasterSizeFor(clip, doc.size.w, doc.size.h, rw, rh);
      const key = this.keyFor(doc, localSec, size.w, size.h);
      if (keys.has(key)) return;
      keys.add(key);
      const hit = this.entries.get(key);
      if (hit) {
        // 命中也要**刷新使用时刻**：否则「静态文档这一帧要用」不会体现在 LRU 顺序里，
        // 它会被下一次 upload 当成最旧的一条淘汰掉（正是逐帧闪烁的另一半）。
        hit.used = ++this.clock;
        return;
      }
      jobs.push(this.bakeNow(key, doc, size.w, size.h, localSec, clip.end - clip.start));
    };
    walkOps(buildStack(project, t), (op) => {
      if (op.type === 'source') bake(op.source.clip);
      else if (op.type === 'transition') {
        for (const side of transitionSources(op)) bake(side.clip);
      }
    });
    // 上限必须罩得住这一帧的全部排版层（见 EXPORT_ENTRIES 的注释）。
    this.exportKeep = Math.max(EXPORT_ENTRIES, keys.size);
    await Promise.all(jobs);
  }

  private async bakeNow(
    key: string,
    doc: TypographyDocument,
    w: number,
    h: number,
    localSec: number,
    duration: number,
  ): Promise<void> {
    // 同键已在飞就等它；直接返回会让紧接着的 renderFrame 缺这一层。
    const running = this.inflight.get(key);
    if (running) return running;

    const job = (async () => {
      try {
        const canvas = await this.backends
          .pick()
          .rasterize(this.requestFor(doc, w, h, localSec, duration));
        this.upload(key, canvas, w, h);
      } catch (err) {
        console.error('[typo] 预热失败', err);
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, job);
    return job;
  }

  /** ADR-003 规则 ③：导出前必须等字体就绪。 */
  async prewarmFonts(project: Project): Promise<void> {
    for (const track of project.tracks) {
      if (track.kind !== 'visual') continue;
      for (const clip of track.clips) {
        // 隐藏的片段不参与这一帧，导出也不会光栅化它 —— 不必为它等字体。
        if (clip.hidden) continue;
        if (clip.kind !== 'source') continue;
        // 字体与尺寸无关：字幕按参考画布合成一份即可（只需要字族 / 字形）。
        const doc = docOfClip(clip, 1920, 1080);
        if (doc) await this.fonts.ensure(doc);
      }
    }
  }

  /**
   * 强制光栅化一张（「烘焙为 PNG 素材」/ 舞台的实时预览用），不经过缓存。
   *
   * `duration` 缺省按 `localSec` 兜底：调用方（测试钩子 / 烘焙）不一定知道
   * 片段长度，而脚本的 `ctx.duration` 不能是 0（模板会拿它做归一化）。
   *
   * **不算预览**：一次性烘焙的产物会变成素材被反复使用，不能因为「此刻正在
   * 播放」就少超采样（见 `densityFor` 的 `preview`）。
   */
  async rasterizeOnce(
    doc: TypographyDocument,
    width: number,
    height: number,
    localSec: number,
    duration = Math.max(1, localSec),
  ): Promise<HTMLCanvasElement> {
    return this.backends
      .pick()
      .rasterize(this.requestFor(withCameraAt(doc, localSec), width, height, localSec, duration, false));
  }

  enterExportMode(size?: { w: number; h: number }): void {
    this.exportMode = true;
    this.exportSize = size ?? null;
    // 从这里到第一帧 `prewarmFrame` 之间没有「本帧要画的层」这个概念，
    // 先用下限清一遍历史；真正的上限由 prewarmFrame 按帧抬高。
    this.exportKeep = EXPORT_ENTRIES;
    this.evict(EXPORT_ENTRIES, 0);
  }

  exitExportMode(): void {
    this.exportMode = false;
    this.exportSize = null;
    this.evict(MAX_RASTER_ENTRIES, mbToBytes(getLimits().textRasterMB));
  }

  dispose(opts?: { keepBackends?: boolean }): void {
    this.disposed = true;
    for (const e of this.entries.values()) this.kit.gl.deleteTexture(e.tex);
    this.entries.clear();
    this.latest.clear();
    this.inflight.clear();
    this.inflightSlots.clear();
    this.live.clear();
    this.livePrev.clear();
    if (!opts?.keepBackends) this.backends.dispose();
  }

  /** 测试钩子（`overBudget` / `live` 让「预算不够」这件事可见，而不是静默缺层）。 */
  stats(): {
    entries: number;
    bytes: number;
    budgetMB: number;
    live: number;
    overBudget: boolean;
    /** 累计完成的捕获次数（只增不减，`dispose` 才归零）。 */
    rasters: number;
    /**
     * 排队中（含正在跑）的捕获单数。
     *
     * 这是「主线程有没有被排满」的唯一读数：播放时逐帧换键，若每帧都排一单，
     * 这个数会**一直涨**（每单 13–30ms，而播放头不等它），表现是交互发黏、
     * 而画面并不会更好。预览层按槽位去重之后它应当**稳定在在屏的排版层数量级**
     * （同一层在播、同一时刻只有一单）。
     */
    pending: number;
  } {
    let bytes = 0;
    for (const e of this.entries.values()) bytes += e.bytes;
    return {
      entries: this.entries.size,
      bytes,
      budgetMB: this.exportMode ? 0 : getLimits().textRasterMB,
      live: this.protectedKeys().size,
      overBudget: this.overBudget,
      rasters: this.rasters,
      pending: this.inflight.size,
    };
  }

  /* ------------------------------------------------------------ 纹理上传 */

  private upload(key: string, canvas: HTMLCanvasElement, w: number, h: number): void {
    if (this.disposed) return;
    const gl = this.kit.gl;
    const old = this.entries.get(key);
    if (old) gl.deleteTexture(old.tex);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // **必须翻转**：纹理坐标 v=0 对应层的底部（VERT_QUAD 里 vUv = aPos*0.5+0.5），
    // 而 texImage2D 默认把图像的第一行放到 v=0。不翻的话文字和图形全上下颠倒。
    // 注意这把整个 GL 上传状态改了，用完立刻还原，免得影响别处的上传路径。
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    // 线性过滤：光栅化尺寸是照着显示尺寸算的，通常是 1:1 或略微缩小，
    // 用 NEAREST 会在 previewScale < 1 时把笔画打碎。
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const bytes = w * h * 4;
    const entry: CacheEntry = { tex, w: canvas.width, h: canvas.height, bytes, used: ++this.clock };
    this.entries.set(key, entry);
    this.rasters += 1;
    // 记成该「文档+尺寸」的最近一帧，供 resolve 在缺帧时回退（见 latest 的说明）。
    this.latest.set(sizeKeyOf(key), key);

    // 预算：导出期只限条目数（历史对顺序导出没用），预览期按机器的 `textRasterMB`。
    // 两边的条目上限都由「这一帧要画的层数」兜底 —— 见 `exportKeep` 与 `protectedKeys`。
    this.evict(
      this.exportMode ? this.exportKeep : MAX_RASTER_ENTRIES,
      this.exportMode ? 0 : mbToBytes(getLimits().textRasterMB),
      key,
    );
  }

  /**
   * 淘汰超出预算的条目（按最近使用时间）。`maxBytes` 为 0 表示只限条目数。
   *
   * **在屏的层不参与淘汰**（见 `protectedKeys`）：预算与「这一帧要画什么」冲突时
   * 保画面。若因此仍然超额，就把 `overBudget` 置位并**停手** —— 让它在 `stats()`
   * 里可见，而不是继续删到画面缺层。走到这一步表示机器能力与工程规模不匹配，
   * 该调 `textRasterMB` 或降排版层数，不该由淘汰逻辑替用户决定「哪一层可以消失」。
   *
   * `justUploaded` 必须保住：光栅化是**先落地、后渲染**，`resolve` 要到
   * `renderFrame` 里才 `markLive`。导出时 `live` / `livePrev` 还停在前两帧上，
   * 于是「刚落地的那一帧」成了唯一可淘汰的条目 —— 被删掉之后 `resolve` 必然
   * miss，这一帧的排版层整层缺席（导出成片纯黑）；而且 resolve 还会再排一次
   * 光栅化，串行链上白白多烘一张。
   */
  private evict(maxEntries: number, maxBytes: number, justUploaded?: string): void {
    let keep: Set<string>;
    if (this.exportMode && justUploaded) {
      /*
       * 导出**上传**时：屏幕上看的是前两帧，`live` / `livePrev` 保护不到
       * 刚落地的这一帧 —— 只剩它可淘汰，就是黑帧的成因。此刻唯一必须
       * 保住的就是它（导出是顺序的，历史没有保留价值）。
       */
      keep = new Set([justUploaded]);
    } else {
      /*
       * 其余时机（预览上传 / 进退出导出态）仍然按「在屏层不参与淘汰」：
       * `enterExportMode` 会先做一次清历史，但**不许删到在屏层**——那时
       * `prewarmFrame` 还没跑，删掉就只能等下一帧重新烘。
       */
      keep = new Set(this.protectedKeys());
      if (justUploaded) keep.add(justUploaded);
    }
    this.overBudget = false;
    while (this.entries.size > maxEntries || (maxBytes > 0 && this.totalBytes() > maxBytes)) {
      let victimKey: string | null = null;
      let oldest = Infinity;
      for (const [k, e] of this.entries) {
        if (keep.has(k)) continue;
        if (e.used < oldest) {
          oldest = e.used;
          victimKey = k;
        }
      }
      if (!victimKey) {
        this.overBudget = true;
        return;
      }
      const victim = this.entries.get(victimKey)!;
      this.kit.gl.deleteTexture(victim.tex);
      this.entries.delete(victimKey);
    }
  }

  private totalBytes(): number {
    let sum = 0;
    for (const e of this.entries.values()) sum += e.bytes;
    return sum;
  }
}

function clampInt(v: number, max: number): number {
  const n = Math.round(v);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, max);
}

/**
 * 缓存键里的「文档 + 尺寸 + 模式」桶键（`docHash|WxH|模式盐`）。
 *
 * **不能再用 `lastIndexOf('|')` 切**：键现在是
 * `docHash|WxH|frame|模式盐|逐帧盐`，切最后一个分隔符得到的是「某一帧」，
 * `latest` 会退化成每帧一条记录 —— 缺帧回退失效（隔帧闪烁）且 Map 无限涨。
 *
 * 第 3 段（帧号）**跳过**：它就是我们要跨过去找上一帧的那个维度。
 * 第 5 段（`cache-key.ts::frameSalt`：镜头视差 + 超采样密度）也**不进桶** ——
 * 那两个量在镜头有关键帧时每帧都不同，进桶就等于每帧一个新桶，回退永远落空：
 * 播放时排版整层消失、偶尔赶上就闪一下，暂停又正常（2026-11-05 修的就是这个）。
 */
function sizeKeyOf(key: string): string {
  const parts = key.split('|');
  // 文档 + 尺寸 + 模式盐：切开关之后不能拿上一个模式的图顶上。
  return `${parts[0] ?? ''}|${parts[1] ?? ''}|${parts[3] ?? ''}`;
}
