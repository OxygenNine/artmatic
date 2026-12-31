/**
 * runtime.ts — 3D 草稿片段 → 一张可以当源用的纹理。
 *
 * 与 `three/runtime.ts` 同形（同步 resolve、每个消费方一张纹理、独立 WebGL 上下文），
 * 差别只有一处：**没有代码**，场景来自文档。所以这里不需要参数同步、不需要
 * `create()` 试跑，只需要「文档签名变了就重建对象树」。
 *
 * ## 为什么必须是独立的 GL 上下文
 *
 * 与 three 片段同一条理由：复用主链那台会与 `engine/` 的极简 Program/Target
 * 抽象互相踩状态，画面时好时坏且没有报错。代价是一次跨上下文的 `texImage2D`。
 *
 * ## 懒加载
 *
 * `three` 与 `build.ts` 都是**动态 import**：工程里没有 3D 草稿时，那 750 KB
 * 一个字节都不下载（与 three 片段同一条纪律）。所以本文件对 three 只有
 * `import type`，运行时构造函数全从 `ensure()` 拿回来的模块里取。
 */

import type { Kit } from '../engine/kit';
import type { SourceTexture } from '../engine/compositor';
import type { SourceClip } from '../core/schema';
import { sanitizeLayoutDoc, type Layout3DDoc } from './document';
import type { BuiltLayout } from './build';

/** 与 `SourceResolver` 同形：拿这一段在这一刻的画面，拿不到给 null。 */
export type LayoutResolver = (clip: SourceClip, t: number, frame: number) => SourceTexture | null;

export interface LayoutRuntime {
  bind(consumer: string): LayoutResolver;
  /** 预载 three 与布局构建模块（离屏导出首帧前避免异步载入导致缺层）。 */
  prewarm(): Promise<void>;
  /** 片段被删 / 关工程时回收它的场景与几何缓存。 */
  forget(clipId: string): void;
  dispose(): void;
}

interface Slot {
  tex: WebGLTexture;
  st: SourceTexture;
  sig: string;
  w: number;
  h: number;
}

interface Inst {
  sig: string;
  built: BuiltLayout;
  /** 场景根（`built.root` 挂在它下面，加灯光/背景都在这层做）。 */
  host: any;
  cache: { dispose(): void };
  slots: Map<string, Slot>;
  lastW: number;
  lastH: number;
}

type ThreeModule = typeof import('three');
type BuildModule = typeof import('./build');

export function createLayoutRuntime(kit: Kit, opts: { onReady: () => void }): LayoutRuntime {
  let three: ThreeModule | null = null;
  let builder: BuildModule | null = null;
  let loading: Promise<boolean> | null = null;
  let loadFailed = false;
  let renderer: any = null;
  let canvas: HTMLCanvasElement | null = null;
  const instances = new Map<string, Inst>();

  function ensure(): Promise<boolean> {
    if (three && builder) return Promise.resolve(true);
    if (loading) return loading;
    loading = Promise.all([import('three'), import('./build')])
      .then(([t, b]) => {
        three = t;
        builder = b;
        return true;
      })
      .catch(() => {
        // 只报一次失败，之后每帧直接 null（不要每帧重试一个打包错误）。
        loadFailed = true;
        return false;
      });
    return loading;
  }

  function ensureRenderer(): any {
    const m = three;
    if (!m) return null;
    if (renderer) return renderer;
    canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    renderer = new m.WebGLRenderer({
      canvas,
      /*
       * alpha + 直通 alpha：与 `three/runtime.ts` 同一条纪律
       * （`engine/blend.frag.ts` 按 `mix(main, text, a)` 算，预乘会让半透明边缘
       * 亮一圈）。`clearAlpha` 由「透明背景」开关决定。
       */
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(1);
    return renderer;
  }

  function dropInst(inst: Inst): void {
    inst.built.dispose();
    inst.cache.dispose();
    for (const slot of inst.slots.values()) kit.gl.deleteTexture(slot.tex);
    inst.slots.clear();
  }

  function build(doc: Layout3DDoc, w: number, h: number): Inst {
    const b = builder!;
    const cache = new b.GeometryCache();
    const built = b.buildLayoutScene(doc, { cache });
    const host = new (three as ThreeModule).Scene();
    host.add(built.root);
    return {
      sig: b.docSignature(doc),
      built,
      host,
      cache,
      slots: new Map(),
      // 从 0 起：`renderInst` 靠「和上一帧尺寸不同」决定 setSize（见 three/runtime 的同款注释）
      lastW: 0,
      lastH: 0,
    };
  }

  function syncCamera(inst: Inst, doc: Layout3DDoc, w: number, h: number): void {
    const cam: any = inst.built.camera;
    const aspect = w / Math.max(1, h);
    if (cam.isOrthographicCamera) {
      const hh = Math.max(0.05, doc.camera.orthoHeight) / 2;
      const hw = hh * aspect;
      cam.left = -hw; cam.right = hw; cam.top = hh; cam.bottom = -hh;
    } else {
      cam.aspect = aspect;
    }
    cam.updateProjectionMatrix();
  }

  function upload(consumer: string, inst: Inst, src: HTMLCanvasElement, w: number, h: number, sig: string): SourceTexture {
    const gl = kit.gl;
    let slot = inst.slots.get(consumer);
    if (!slot) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      slot = { tex, st: { tex, w, h }, sig: '', w: 0, h: 0 };
      inst.slots.set(consumer, slot);
    }
    // 翻转纪律照抄 `SourceManager.uploadImage`：canvas 源受 FLIP_Y 控制。
    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    slot.st = { tex: slot.tex, w, h };
    slot.sig = sig;
    slot.w = w;
    slot.h = h;
    return slot.st;
  }

  function bind(consumer: string): LayoutResolver {
    return (clip) => {
      if (clip.source.type !== 'layout') return null;
      const w = kit.w;
      const h = kit.h;
      if (!(w > 0 && h > 0)) return null;
      if (loadFailed) return null;
      if (!three || !builder) {
        void ensure().then((ok) => {
          if (ok) opts.onReady();
        });
        return null;
      }
      if (!ensureRenderer()) return null;
      const cnv = canvas;
      if (!cnv) return null;

      const doc = clip.source.doc;
      const sig = builder.docSignature(doc);
      let inst = instances.get(clip.id);
      if (!inst || inst.sig !== sig) {
        if (inst) dropInst(inst);
        inst = build(doc, w, h);
        instances.set(clip.id, inst);
      }
      if (inst.lastW !== w || inst.lastH !== h) {
        renderer.setSize(w, h, false);
        inst.lastW = w;
        inst.lastH = h;
      }
      syncCamera(inst, doc, w, h);

      const transparent = doc.scene.transparent === true;
      const clear = new (three as ThreeModule).Color(doc.scene.sky);
      inst.host.background = transparent ? null : clear;
      renderer.setClearColor(clear, transparent ? 0 : 1);

      const slot = inst.slots.get(consumer);
      if (slot && slot.sig === sig && slot.w === w && slot.h === h) return slot.st;

      try {
        renderer.render(inst.host, inst.built.camera);
      } catch {
        // 运行期异常不 latch：下一帧可能就好了（例如几何正在被淘汰）。
        return null;
      }
      return upload(consumer, inst, cnv, w, h, sig);
    };
  }

  return {
    bind,
    async prewarm() {
      await ensure();
    },
    forget(clipId) {
      const inst = instances.get(clipId);
      if (!inst) return;
      dropInst(inst);
      instances.delete(clipId);
    },
    dispose() {
      for (const inst of instances.values()) dropInst(inst);
      instances.clear();
      renderer?.dispose?.();
      renderer = null;
      canvas = null;
    },
  };
}
