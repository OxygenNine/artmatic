/**
 * bake-client.ts — 主线程侧烘焙请求 / 缓存 / 纹理上传。
 *
 * 缓存键 = genId + params + seed 的哈希。命中即返回纹理；未命中发
 * Worker 请求并返回 null——这一帧该层缺席，烘好后经 onReady 回调
 * 触发一次重绘（bump version）。
 *
 * R8 + NEAREST：二值纹理用 LINEAR 会出灰边；UNPACK_ALIGNMENT=1
 * 在 kit 里已经设好（行宽非 4 倍数必需的坑在那里已埋）。
 */

import type { Kit } from '../engine/kit';
import type { BakeResult } from './types';

export interface BakedTexture {
  tex: WebGLTexture;
  w: number;
  h: number;
  frontMax: number;
}

/** 跨上下文共享的 CPU 侧烘焙结果缓存（不含 GL 纹理对象）。 */
export type BakeResultCache = Map<string, BakeResult>;

interface Pending {
  hash: string;
  promise: Promise<void>;
  resolve: () => void;
}

export class BakeClient {
  private worker: Worker | null = null;
  private reqId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly cache = new Map<string, BakedTexture>();
  /** CPU 侧烘焙原始字节缓存，可由主渲染核心传入以在离屏导出时免启 Worker。 */
  readonly results: BakeResultCache;
  /** 同一键的失败是确定性的；不记下来就会每帧重发。 */
  private readonly failed = new Set<string>();
  private disposed = false;

  constructor(
    private readonly kit: Kit,
    private readonly onReady: () => void,
    sharedResults?: BakeResultCache,
  ) {
    this.results = sharedResults ?? new Map();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => {
      console.error('[bake] worker error', e.message);
      // 崩溃时不清理，请求会永远挂在 pending；顺手把在飞的都记为失败。
      for (const p of this.pending.values()) {
        this.failed.add(p.hash);
        p.resolve();
      }
      this.pending.clear();
    };
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as
        | { type: 'done'; reqId: number; result: BakeResult }
        | { type: 'error'; reqId: number; message: string };
      const p = this.pending.get(msg.reqId);
      if (!p) return;
      this.pending.delete(msg.reqId);
      if (msg.type === 'error') {
        this.failed.add(p.hash);
        console.error(`[bake] ${msg.message}`);
        p.resolve();
        return;
      }
      this.results.set(p.hash, msg.result);
      if (this.disposed) {
        p.resolve();
        return;
      }
      const tex = this.uploadR8(msg.result);
      this.cache.set(p.hash, tex);
      p.resolve();
      this.onReady();
    };
    this.worker = worker;
    return worker;
  }

  /** 请求烘焙结果：命中纹理缓存或共享 CPU 缓存直接上传返回，否则懒启 Worker。 */
  request(hash: string, genId: string, params: Record<string, number | string>, seed: number): BakedTexture | null {
    if (this.disposed || this.failed.has(hash)) return null;
    const hit = this.cache.get(hash);
    if (hit) return hit;
    const raw = this.results.get(hash);
    if (raw) {
      const tex = this.uploadR8(raw);
      this.cache.set(hash, tex);
      return tex;
    }
    const already = [...this.pending.values()].some((p) => p.hash === hash);
    if (!already) {
      const reqId = ++this.reqId;
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      this.pending.set(reqId, { hash, promise, resolve });
      this.ensureWorker().postMessage({ type: 'bake', reqId, genId, params, seed });
    }
    return null;
  }

  /** 等待所有在飞的烘焙请求完成（导出首帧预热用）。 */
  async waitPending(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending.values()].map((p) => p.promise));
    }
  }

  private uploadR8(result: BakeResult): BakedTexture {
    const gl = this.kit.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, result.w, result.h, 0, gl.RED, gl.UNSIGNED_BYTE, result.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return { tex, w: result.w, h: result.h, frontMax: result.frontMax };
  }

  dispose(): void {
    this.disposed = true;
    for (const p of this.pending.values()) p.resolve();
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    for (const tex of this.cache.values()) this.kit.gl.deleteTexture(tex.tex);
    this.cache.clear();
    this.failed.clear();
  }
}
