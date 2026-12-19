/**
 * context.ts — `DemoAwareContext`：范例沙盒的路由层。
 *
 * ## 为什么是路由层而不是第二套控制平面
 *
 * 控制平面本来就每次调用都重新 `ctx.getStore()`，所以只要把注入的
 * `ControlContext` 解析结果在沙盒激活时指向沙盒，全部 130 多个工具就自动
 * 落在沙盒上，一行方法都不用改。`src/agent/` 因此不需要 import `src/demo/`，
 * 只认 `ControlContext.demos` 这个接缝。
 *
 * ## 沙盒不落盘、不进用户撤销栈、不碰用户的手势
 *
 * - 沙盒有自己的 `ProjectStore`（无目录句柄）和 `AssetStore`；
 * - 沙盒激活时 `stopTextEditing` / `cancelPendingGesture` 变成 no-op ——
 *   `beforeWrite()` 每次写都会调它们，而用户此刻可能在打字或拖拽，不该被打断；
 * - 会话事务与撤销永远绑用户工程：`getHomeStore()` 始终返回用户 store，
 *   控制平面的 `beginTx` / `endTx` / `cancelTx` / `undo` / `redo` 走它。
 * - 沙盒没有编辑器，所以 `getActiveTypoClipId` 必须返回 null（否则省略
 *   `clipId` 的排版工具会去用户工程里找片段）。
 */

import { ControlFailure } from '../agent/types';
import type {
  ControlContext,
  DemoControlSeam,
  DemoMetaView,
  DemoOpenView,
  DemoSearchQuery,
  DemoSearchView,
  ThreeProbeView,
} from '../agent/types';
import type { Project, SourceClip } from '../core/schema';
import type { ProjectStore } from '../core/project-store';
import type { AssetStore } from '../project/asset-store';
import type { Renderer } from '../engine/renderer';
import type { CaptureSurface } from '../render/capture-surface';
import type { MusicSampler } from '../core/modulation';
import { tr } from '../i18n/index.svelte';
import { searchDemos } from './agent-ops';
import { listDemoMetas, loadDemo } from './index';
import { DEMO_READING_METHOD, type DemoMeta, type LoadedDemo } from './types';

export interface DemoSandbox {
  store: ProjectStore;
  assets: AssetStore;
  renderer: Renderer;
  capture: CaptureSurface;
  /** 沙盒自己的播放头（秒）。与用户工程互不影响。 */
  playT: number;
  audioBuffer(assetId: string): AudioBuffer | null;
  musicSampler(): MusicSampler | null;
  threeRuntime(): { probe: (clip: SourceClip, w: number, h: number) => Promise<ThreeProbeView> } | null;
  release(): void;
}

export interface DemoAwareOptions {
  /** 建一台浏览器沙盒（`src/demo/sandbox.ts`）；单测注入假实现避免 WebGL。 */
  createSandbox(loaded: LoadedDemo): DemoSandbox | Promise<DemoSandbox>;
  /** 索引读取（缺省走 `./index.ts` 的懒加载 glob）。 */
  listMetas?: () => Promise<DemoMeta[]>;
  /** 条目加载（缺省走 `./index.ts::loadDemo`）。 */
  loadDemo?: (id: string) => Promise<LoadedDemo>;
  /** 匹配 / 分页（缺省走 `./agent-ops.ts::searchDemos`）。 */
  search?: (metas: readonly DemoMetaView[], query: DemoSearchQuery) => DemoSearchView;
}

function publicMeta(m: DemoMeta): DemoMetaView {
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    when: m.when,
    mood: m.mood,
    tags: m.tags,
    ...(m.palette ? { palette: m.palette } : {}),
    coverT: m.coverT,
    kind: m.kind,
    reading: [...DEMO_READING_METHOD],
  };
}

function openView(meta: DemoMeta, project: Project): DemoOpenView {
  let clips = 0;
  for (const track of project.tracks) clips += track.clips.length;
  return {
    ...publicMeta(meta),
    active: meta.id,
    sandbox: true,
    durationSec: project.duration,
    fps: project.fps,
    resolution: { ...project.resolution },
    tracks: project.tracks.length,
    clips,
  };
}

/**
 * 包一层 `ControlContext`：沙盒激活时把目标解析切到沙盒，其余接缝仍指向用户。
 *
 * 返回的对象可直接交给 `createControlPlane`。
 */
export function createDemoAwareContext(base: ControlContext, opts: DemoAwareOptions): ControlContext {
  const listMetas = opts.listMetas ?? listDemoMetas;
  const loadOne = opts.loadDemo ?? loadDemo;
  const runSearch = opts.search ?? searchDemos;

  let active: { sandbox: DemoSandbox; meta: DemoMeta } | null = null;
  let opening: Promise<DemoOpenView> | null = null;

  const demos: DemoControlSeam = {
    async index() {
      try {
        const metas = await listMetas();
        return metas.map(publicMeta);
      } catch (e) {
        throw new ControlFailure(
          'internal',
          tr('agent.demo.indexFailed', { detail: e instanceof Error ? e.message : String(e) }),
        );
      }
    },

    async search(query = {}) {
      let metas: DemoMeta[];
      try {
        metas = await listMetas();
      } catch (e) {
        throw new ControlFailure(
          'internal',
          tr('agent.demo.indexFailed', { detail: e instanceof Error ? e.message : String(e) }),
        );
      }
      const result = runSearch(metas.map(publicMeta), query);
      return { ...result, active: active?.meta.id ?? null };
    },

    async open(id) {
      const clean = typeof id === 'string' ? id.trim() : '';
      if (!clean) {
        throw new ControlFailure('invalid-argument', tr('agent.demo.needId'));
      }
      if (active) {
        throw new ControlFailure('conflict', tr('agent.demo.alreadyOpen', { id: active.meta.id }), {
          active: active.meta.id,
        });
      }
      if (opening) {
        throw new ControlFailure('conflict', tr('agent.demo.opening'));
      }
      const task = (async (): Promise<DemoOpenView> => {
        let loaded: LoadedDemo;
        try {
          loaded = await loadOne(clean);
        } catch (e) {
          const detail = e instanceof Error ? e.message : String(e);
          if (detail.startsWith('unknown demo:')) {
            throw new ControlFailure('not-found', tr('agent.demo.notFound', { id: clean }), {
              id: clean,
            });
          }
          if (detail.startsWith('invalid demo id:')) {
            throw new ControlFailure('invalid-argument', tr('agent.demo.badId', { id: clean }), {
              id: clean,
            });
          }
          throw new ControlFailure('internal', tr('agent.demo.loadFailed', { id: clean, detail }), {
            id: clean,
          });
        }
        let sandbox: DemoSandbox;
        try {
          sandbox = await opts.createSandbox(loaded);
        } catch (e) {
          throw new ControlFailure(
            'not-ready',
            tr('agent.demo.openFailed', {
              id: clean,
              detail: e instanceof Error ? e.message : String(e),
            }),
            { id: clean },
          );
        }
        active = { sandbox, meta: loaded.meta };
        return openView(loaded.meta, loaded.project);
      })();
      opening = task;
      try {
        return await task;
      } finally {
        opening = null;
      }
    },

    async close() {
      if (opening) {
        try {
          await opening;
        } catch {
          /* 打开失败时 active 本来就没变 */
        }
      }
      if (!active) return { closed: false, was: null };
      const was = active.meta.id;
      const sandbox = active.sandbox;
      active = null;
      sandbox.release();
      return { closed: true, was };
    },

    active() {
      return active ? { id: active.meta.id, title: active.meta.title } : null;
    },
  };

  return {
    ...base,
    getHomeStore: () => base.getHomeStore?.() ?? base.getStore(),
    getStore: () => (active ? active.sandbox.store : base.getStore()),
    getAssets: () => (active ? active.sandbox.assets : base.getAssets()),
    getRenderer: () => (active ? active.sandbox.renderer : base.getRenderer()),
    getCapture: () => (active ? active.sandbox.capture : base.getCapture?.() ?? null),
    getPlayT: () => (active ? active.sandbox.playT : base.getPlayT()),
    setPlayT: (t) => {
      if (active) {
        active.sandbox.playT = t;
        return;
      }
      base.setPlayT(t);
    },
    getAudioBuffer: (assetId) =>
      active ? active.sandbox.audioBuffer(assetId) : base.getAudioBuffer(assetId),
    getMusicSampler: () =>
      active ? active.sandbox.musicSampler() : base.getMusicSampler?.() ?? null,
    getThreeRuntime: () =>
      active ? active.sandbox.threeRuntime() : base.getThreeRuntime?.() ?? null,
    getActiveTypoClipId: () =>
      active ? null : base.getActiveTypoClipId?.() ?? null,
    stopTextEditing: () => {
      if (!active) base.stopTextEditing?.();
    },
    cancelPendingGesture: () => {
      if (!active) base.cancelPendingGesture();
    },
    demos,
  };
}
