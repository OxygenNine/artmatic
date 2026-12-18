/**
 * agent-demo.test.ts — 范例沙盒 P0 的守卫（纯逻辑 / 真 ProjectStore，无 WebGL）。
 *
 * 覆盖：路由切换、沙盒写不落用户工程、会话事务不悬空、沙盒里撤销类与
 * home-only 工具被拒、纯检索逻辑、共享素材登记、真实条目 JSON 校验。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createControlPlane, type AgentControlPlane } from '../../src/agent/control-plane';
import type { ControlContext, ControlResult, DemoMetaView } from '../../src/agent/types';
import { createDemoAwareContext, type DemoSandbox } from '../../src/demo/context';
import { searchDemos } from '../../src/demo/agent-ops';
import { listDemoIndex, loadDemo } from '../../src/demo/index';
import { DEMO_VOCAB } from '../../src/demo/vocab';
import { registerSharedAssets, SHARED_ASSETS, DEMO_MASCOT_ID } from '../../src/demo/shared';
import type { DemoMeta, LoadedDemo } from '../../src/demo/types';
import { ProjectStore } from '../../src/core/project-store';
import { createAssetStore, type AssetStore } from '../../src/project/asset-store';
import { createBlankProject, createDemoProject } from '../../src/core/demo-project';
import { SCHEMA_VERSION } from '../../src/core/schema';
import { tr } from '../../src/i18n/index.svelte';

/* --------------------------------------------------------------- 测试台 */

const META: DemoMeta = {
  id: 'sample',
  title: 'Sample Glitch',
  description: 'A sample demo for tests. What to reference: curve-driven glitch.',
  when: ['no-footage', 'beat-sync'],
  mood: ['dark', 'energetic'],
  tags: ['glitch', 'audio'],
  palette: 'color',
  coverT: 2,
  kind: 'builtin',
  assets: ['demo-song'],
};

interface Harness {
  cp: AgentControlPlane;
  ctx: ControlContext;
  base: ControlContext;
  userStore: ProjectStore;
  userAssets: AssetStore;
  sandboxes: DemoSandbox[];
  created: { meta: DemoMeta; project: unknown }[];
  calls: { stop: number; cancel: number; setPlayT: number[] };
  baseRenderer: object;
  baseCapture: object;
  baseAudio: AudioBuffer;
  baseMusic: (t: number) => number;
  baseThree: { probe: (...args: unknown[]) => Promise<never> };
}

function makeHarness(): Harness {
  const userStore = new ProjectStore(createBlankProject('user'));
  const userAssets = createAssetStore();
  const calls = { stop: 0, cancel: 0, setPlayT: [] as number[] };
  const baseRenderer = { which: 'base-renderer' };
  const baseCapture = { which: 'base-capture' };
  const baseAudio = { buffer: 'base' } as unknown as AudioBuffer;
  const baseMusic = ((t: number) => ({ rms: t }) as never) as never;
  const baseThree = { probe: async () => ({ ok: true }) as never };
  let basePlayT = 3;

  const base: ControlContext = {
    getStore: () => userStore,
    getAssets: () => userAssets,
    getRenderer: () => baseRenderer as never,
    getCapture: () => baseCapture as never,
    getPlayT: () => basePlayT,
    setPlayT: (t) => {
      basePlayT = t;
      calls.setPlayT.push(t);
    },
    getAudioBuffer: () => baseAudio,
    getMusicSampler: () => baseMusic,
    getThreeRuntime: () => baseThree,
    getActiveTypoClipId: () => 'user-text-clip',
    getUiContext: () => ({ page: 'timeline' }) as never,
    readAgentMemo: async () => null,
    writeAgentMemo: async () => ({ ok: true, rev: 'r1' }),
    listProjects: () => [],
    saveProject: async () => true,
    openProject: async () => true,
    newProject: async () => null,
    cancelPendingGesture: () => {
      calls.cancel += 1;
    },
    stopTextEditing: () => {
      calls.stop += 1;
    },
    refreshPreview: () => {},
  };

  const sandboxes: DemoSandbox[] = [];
  const created: { meta: DemoMeta; project: unknown }[] = [];
  const metas = [META];

  const ctx = createDemoAwareContext(base, {
    listMetas: async () => metas,
    loadDemo: async (id) => {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`invalid demo id: ${id}`);
      if (id !== 'sample') throw new Error(`unknown demo: ${id}`);
      const project = createDemoProject();
      const loaded: LoadedDemo = { meta: META, project };
      created.push(loaded);
      return loaded;
    },
    createSandbox: (loaded) => {
      const store = new ProjectStore(loaded.project);
      const assets = createAssetStore();
      const sandboxRenderer = { which: 'sandbox-renderer' };
      const sandboxCapture = { which: 'sandbox-capture' };
      const audio = { buffer: 'sandbox' } as unknown as AudioBuffer;
      const music = ((t: number) => ({ rms: t * 2 })) as never;
      const three = { probe: async () => ({ ok: true, checked: 'syntax' }) as never };
      const sb: DemoSandbox = {
        store,
        assets,
        renderer: sandboxRenderer as never,
        capture: sandboxCapture as never,
        playT: 7,
        audioBuffer: (id) => (id === 'sandbox-audio' ? audio : null),
        musicSampler: () => music,
        threeRuntime: () => three as never,
        release: () => {},
      };
      sandboxes.push(sb);
      void registerSharedAssets(assets, loaded.meta.assets);
      return sb;
    },
  });

  const cp = createControlPlane(ctx);
  return {
    cp,
    ctx,
    base,
    userStore,
    userAssets,
    sandboxes,
    created,
    calls,
    baseRenderer,
    baseCapture,
    baseAudio,
    baseMusic,
    baseThree,
  };
}

async function ok<T>(p: Promise<ControlResult<T>>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.data;
}

async function errCode<T>(p: Promise<ControlResult<T>>): Promise<string> {
  const r = await p;
  if (r.ok) throw new Error(`expected failure, got ${JSON.stringify(r.data)}`);
  return r.error.code;
}

/* ------------------------------------------------------------- 路由 */

describe('DemoAwareContext 路由', () => {
  it('打开沙盒后 getStore / getAssets / 渲染 / 播放头指向沙盒，用户接缝不变', async () => {
    const h = makeHarness();
    const opened = await ok(h.cp.demoOpen('sample'));
    expect(opened.sandbox).toBe(true);
    expect(opened.id).toBe('sample');
    expect(h.sandboxes).toHaveLength(1);
    const sb = h.sandboxes[0]!;

    expect(h.ctx.getStore()).toBe(sb.store);
    expect(h.ctx.getHomeStore?.()).toBe(h.userStore);
    expect(h.ctx.getAssets()).toBe(sb.assets);
    expect(h.ctx.getRenderer()).toBe(sb.renderer);
    expect(h.ctx.getCapture?.()).toBe(sb.capture);
    expect(h.ctx.getPlayT()).toBe(7);
    h.ctx.setPlayT(9);
    expect(sb.playT).toBe(9);
    expect(h.ctx.getPlayT()).toBe(9);
    expect(h.calls.setPlayT).toEqual([]);
    expect(h.ctx.getAudioBuffer('sandbox-audio')).not.toBeNull();
    expect(h.ctx.getAudioBuffer('other')).toBeNull();
    const sampler = h.ctx.getMusicSampler?.();
    expect((sampler as unknown as (t: number) => { rms: number })(2).rms).toBe(4);
    expect(h.ctx.getThreeRuntime?.()).not.toBeNull();

    // 沙盒没有编辑器；用户 UI 上下文仍指向用户
    expect(h.ctx.getActiveTypoClipId?.()).toBeNull();
    expect(h.ctx.getUiContext?.()).toEqual({ page: 'timeline' } as never);

    // 沙盒激活时两个手势钩子变 no-op（beforeWrite 每次写都会调它们）
    h.ctx.stopTextEditing?.();
    h.ctx.cancelPendingGesture();
    expect(h.calls).toMatchObject({ stop: 0, cancel: 0 });

    // 关闭后一切回到用户
    const closed = await ok(h.cp.demoClose());
    expect(closed).toEqual({ closed: true, was: 'sample' });
    expect(h.ctx.getStore()).toBe(h.userStore);
    expect(h.ctx.getAssets()).toBe(h.userAssets);
    expect(h.ctx.getRenderer()).toBe(h.baseRenderer);
    expect(h.ctx.getCapture?.()).toBe(h.baseCapture);
    expect(h.ctx.getPlayT()).toBe(3);
    expect(h.ctx.getAudioBuffer('x')).toBe(h.baseAudio);
    expect(h.ctx.getMusicSampler?.()).toBe(h.baseMusic);
    expect(h.ctx.getThreeRuntime?.()).toBe(h.baseThree);
    expect(h.ctx.getActiveTypoClipId?.()).toBe('user-text-clip');
    h.ctx.stopTextEditing?.();
    h.ctx.cancelPendingGesture();
    expect(h.calls).toMatchObject({ stop: 1, cancel: 1 });
    expect(h.ctx.getHomeStore?.()).toBe(h.userStore);
  });

  it('同一时刻只允许一个沙盒；未知 id 为 not-found', async () => {
    const h = makeHarness();
    await ok(h.cp.demoOpen('sample'));
    expect(await errCode(h.cp.demoOpen('sample'))).toBe('conflict');
    expect(await errCode(h.cp.demoOpen('nope'))).toBe('conflict');
    await ok(h.cp.demoClose());
    expect(await errCode(h.cp.demoOpen('nope'))).toBe('not-found');
    expect(await errCode(h.cp.demoOpen('../escape'))).toBe('invalid-argument');
    expect(await errCode(h.cp.demoOpen('   '))).toBe('invalid-argument');
    expect(h.sandboxes).toHaveLength(1);
  });

  it('demo_search 返回索引并标出当前沙盒', async () => {
    const h = makeHarness();
    const before = await ok(h.cp.demoSearch({ q: 'glitch' }));
    expect(before.items.map((x) => x.id)).toEqual(['sample']);
    expect(before.active).toBeNull();
    await ok(h.cp.demoOpen('sample'));
    const after = await ok(h.cp.demoSearch({ q: 'glitch' }));
    expect(after.active).toBe('sample');
    const caps = await ok(h.cp.getCapabilities());
    expect(caps.demos?.map((x) => x.id)).toEqual(['sample']);
  });
});

/* --------------------------------------------------------- 沙盒写入隔离 */

describe('沙盒写入不落用户工程', () => {
  it('改沙盒工程不影响用户工程、用户撤销栈与内容版本', async () => {
    const h = makeHarness();
    const userBefore = JSON.stringify(h.userStore.project);
    const userVersion = h.userStore.version;
    const userDocVersion = h.userStore.docVersion;

    await ok(h.cp.demoOpen('sample'));
    const patch = await ok(h.cp.setProject({ name: 'sandbox-renamed' }));
    expect(patch.changed).toContain('name');
    expect(h.ctx.getStore()!.project.name).toBe('sandbox-renamed');

    expect(h.userStore.project.name).toBe('user');
    expect(JSON.stringify(h.userStore.project)).toBe(userBefore);
    expect(h.userStore.version).toBe(userVersion);
    expect(h.userStore.docVersion).toBe(userDocVersion);
    expect(h.userStore.canUndo()).toBe(false);
    expect(h.userStore.canRedo()).toBe(false);

    // 沙盒素材仓也不是用户那份
    expect(h.ctx.getAssets()).not.toBe(h.userAssets);
    expect(h.userAssets.has('demo-song')).toBe(false);

    await ok(h.cp.demoClose());
    expect(h.ctx.getStore()).toBe(h.userStore);
    expect(h.userStore.project.name).toBe('user');
    expect(h.userStore.canUndo()).toBe(false);
  });
});

/* --------------------------------------------------------- 事务 / 撤销 */

describe('沙盒里的事务与撤销', () => {
  it('会话事务包住整轮：中途开沙盒后 endTx 仍关用户工程，不悬空', async () => {
    const h = makeHarness();
    await ok(h.cp.beginTx('session'));
    await ok(h.cp.setProject({ name: 'user-edit' }));
    await ok(h.cp.demoOpen('sample'));
    await ok(h.cp.setProject({ name: 'sandbox-edit' }));

    // 模型不能按事务 / 撤销：它们永远属于用户工程
    expect(await errCode(h.cp.beginTx())).toBe('unsupported');
    expect(await errCode(h.cp.endTx('x'))).toBe('unsupported');
    expect(await errCode(h.cp.cancelTx())).toBe('unsupported');
    expect(await errCode(h.cp.undo())).toBe('unsupported');
    expect(await errCode(h.cp.redo())).toBe('unsupported');
    expect(h.cp.txState()).toEqual({ open: true, owner: 'session' });

    const ended = await ok(h.cp.endTx('agent: turn', 'session'));
    expect(ended.changed).toBe(true);
    expect(h.cp.txState()).toEqual({ open: false, owner: null });

    // 用户工程只有一笔（整轮）可撤销；沙盒的改动不在用户栈里
    expect(h.userStore.project.name).toBe('user-edit');
    expect(h.userStore.canUndo()).toBe(true);
    expect(h.userStore.undo()).toBe(true);
    expect(h.userStore.project.name).toBe('user');
    expect(h.userStore.canUndo()).toBe(false);
    expect(h.ctx.getStore()!.project.name).toBe('sandbox-edit');

    const closed = await ok(h.cp.demoClose());
    expect(closed).toEqual({ closed: true, was: 'sample' });
    expect(h.ctx.getStore()).toBe(h.userStore);
  });

  it('沙盒激活时 session 的 beginTx / endTx 仍落在用户工程上', async () => {
    const h = makeHarness();
    await ok(h.cp.demoOpen('sample'));
    await ok(h.cp.beginTx('session'));
    expect(h.cp.txState()).toEqual({ open: true, owner: 'session' });
    await ok(h.cp.setProject({ name: 'sandbox-name' })); // 不在用户事务里
    const ended = await ok(h.cp.endTx('agent: turn', 'session'));
    expect(ended.changed).toBe(false);
    expect(h.cp.txState().open).toBe(false);
    expect(h.userStore.project.name).toBe('user');
    expect(h.userStore.canUndo()).toBe(false);
    expect(h.ctx.getStore()!.project.name).toBe('sandbox-name');
  });

  it('沙盒里 home-only 操作一律 unsupported', async () => {
    const h = makeHarness();
    await ok(h.cp.demoOpen('sample'));
    expect(await errCode(h.cp.saveProject())).toBe('unsupported');
    expect(await errCode(h.cp.openProject())).toBe('unsupported');
    expect(await errCode(h.cp.newProject({}))).toBe('unsupported');
    expect(await errCode(h.cp.importMedia({ url: 'https://example.com/a.mp3' }))).toBe('unsupported');
    expect(await errCode(h.cp.mediaPoolOp({ op: 'cleanup_orphans' }))).toBe('unsupported');
    expect(await errCode(h.cp.export({ format: 'png' }))).toBe('unsupported');
    expect(await errCode(h.cp.pluginInstall('p'))).toBe('unsupported');
    expect(await errCode(h.cp.pluginRemove('p'))).toBe('unsupported');
    expect(await errCode(h.cp.writeAgentMemo('note', 'x'))).toBe('unsupported');
    expect(await errCode(h.cp.writeAgentMemo('plan', 'x'))).toBe('unsupported');
    expect(await ok(h.cp.readAgentMemo('note'))).toBeNull();
    await ok(h.cp.demoClose());
  });
});

/* ------------------------------------------------------------- 纯检索 */

describe('searchDemos', () => {
  const entries: DemoMetaView[] = [
    {
      id: 'alpha',
      title: 'Alpha Glitch',
      description: 'A dark glitch loop',
      when: ['no-footage'],
      mood: ['dark'],
      tags: ['glitch', 'realtime'],
      coverT: 1,
      kind: 'builtin',
    },
    {
      id: 'beta',
      title: 'Beta Title',
      description: 'Typography on a beat',
      when: ['title-card'],
      mood: ['electric'],
      tags: ['typography', 'beat'],
      coverT: 2,
      kind: 'builtin',
    },
  ];

  it('q 匹配标题 / 标签 / 描述，按分数排序', () => {
    expect(searchDemos(entries, { q: 'glitch' }).items.map((x) => x.id)).toEqual(['alpha']);
    expect(searchDemos(entries, { q: 'beat' }).items.map((x) => x.id)).toEqual(['beta']);
    expect(searchDemos(entries, { q: 'alpha beat' }).items).toEqual([]);
    expect(searchDemos(entries, { q: 'dark loop' }).items.map((x) => x.id)).toEqual(['alpha']);
  });

  it('when / mood / tags 是精确 AND 筛选', () => {
    expect(searchDemos(entries, { when: 'no-footage' }).items.map((x) => x.id)).toEqual(['alpha']);
    expect(searchDemos(entries, { mood: 'electric' }).items.map((x) => x.id)).toEqual(['beta']);
    expect(searchDemos(entries, { tags: ['glitch', 'realtime'] }).items.map((x) => x.id)).toEqual(['alpha']);
    expect(searchDemos(entries, { tags: ['glitch', 'typography'] }).items).toEqual([]);
  });

  it('中英文别名检索、配色筛选与 facets 词表', () => {
    const metas: DemoMetaView[] = [
      {
        id: 'type-cjk',
        title: '中日韩文字排版',
        description: '内容说明：竖排与拆分部首。失效条件：字体回退。',
        when: ['type-only'],
        mood: ['classical'],
        tags: ['vertical-text', 'songti'],
        palette: 'mono',
        coverT: 1,
        kind: 'builtin',
      },
      {
        id: 'title-bold',
        title: '强烈标题卡',
        description: '内容说明：大字标题卡。',
        when: ['title-card'],
        mood: ['bold'],
        tags: ['credits'],
        palette: 'color',
        coverT: 1,
        kind: 'builtin',
      },
    ];
    expect(searchDemos(metas, { q: '竖排' }).items.map((x) => x.id)).toEqual(['type-cjk']);
    expect(searchDemos(metas, { q: '标题卡' }).items.map((x) => x.id)).toEqual(['title-bold']);
    expect(searchDemos(metas, { when: '标题卡' }).items.map((x) => x.id)).toEqual(['title-bold']);
    expect(searchDemos(metas, { when: 'title card' }).items.map((x) => x.id)).toEqual(['title-bold']);
    expect(searchDemos(metas, { mood: '古典' }).items.map((x) => x.id)).toEqual(['type-cjk']);
    expect(searchDemos(metas, { palette: '黑白' }).items.map((x) => x.id)).toEqual(['type-cjk']);
    expect(searchDemos(metas, { palette: 'color' }).items.map((x) => x.id)).toEqual(['title-bold']);
    expect(searchDemos(metas, { tags: ['竖排'] }).items.map((x) => x.id)).toEqual(['type-cjk']);
    const res = searchDemos(metas, {});
    expect(res.facets.when).toEqual(['title-card', 'type-only']);
    expect(res.facets.mood).toEqual(['bold', 'classical']);
    expect(res.facets.tags).toEqual(['credits', 'songti', 'vertical-text']);
    expect(res.facets.palette).toEqual(['color', 'mono']);
  });

  it('分页稳定且越界页夹到末页', () => {
    const many = Array.from({ length: 45 }, (_, i) => ({
      ...entries[0]!,
      id: `demo-${String(i).padStart(2, '0')}`,
      title: `Demo ${i}`,
    }));
    const p1 = searchDemos(many, { page: 1 });
    const p2 = searchDemos(many, { page: 2 });
    const p9 = searchDemos(many, { page: 99 });
    expect(p1.pageSize).toBe(20);
    expect(p1.pageCount).toBe(3);
    expect(p1.items).toHaveLength(20);
    expect(p2.items).toHaveLength(20);
    expect(p9.page).toBe(3);
    expect(p9.items).toHaveLength(5);
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id)).size).toBe(40);
  });

  it('空查询返回全部，按 id 升序', () => {
    expect(searchDemos(entries, {}).items.map((x) => x.id)).toEqual(['alpha', 'beta']);
    expect(searchDemos(entries).total).toBe(2);
  });
});

/* ------------------------------------------------------------- 数据守卫 */

describe('范例库数据', () => {
  it('共享素材登记：demo-song 是程序生成的音频', async () => {
    const assets = createAssetStore();
    await registerSharedAssets(assets, ['demo-song']);
    expect(assets.has('demo-song')).toBe(true);
    expect(assets.input('demo-song')).toMatchObject({
      kind: 'audio',
      name: tr('tl.demoAudioAsset'),
      mode: 'generated',
    });
    expect(SHARED_ASSETS['demo-song']?.source.kind).toBe('generated-audio');
    await expect(registerSharedAssets(assets, ['no-such-asset'])).rejects.toThrow();
  });

  it('共享素材：看板娘立绘已入库（透明底 WebP，无 AI 水印角）', () => {
    const def = SHARED_ASSETS[DEMO_MASCOT_ID];
    expect(def).toBeTruthy();
    expect(def!.kind).toBe('image');
    expect(def!.source.kind).toBe('bytes');
    expect(def!.originName).toBe('mascot.webp');
    const file = fileURLToPath(new URL('../../src/demo/shared/mascot.webp', import.meta.url));
    const buf = readFileSync(file);
    expect(buf.length).toBeGreaterThan(50_000);
    expect(buf.length).toBeLessThan(1_500_000);
    expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(buf.subarray(8, 12).toString('ascii')).toBe('WEBP');
  });

  it('每个 src/demo/<id>/ 的 demo.json 与 project.json 合法且素材只来自共享表', () => {
    const root = fileURLToPath(new URL('../../src/demo', import.meta.url));
    const ids = readdirSync(root).filter((name) => {
      const p = join(root, name);
      return statSync(p).isDirectory() && name !== 'shared';
    });
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const metaRaw = JSON.parse(readFileSync(join(root, id, 'demo.json'), 'utf8')) as {
        id: string;
        description?: unknown;
        assets?: string[];
        palette?: unknown;
        coverT?: number;
        when?: unknown;
        mood?: unknown;
        tags?: unknown;
      };
      expect(metaRaw.id).toBe(id);
      expect(Array.isArray(metaRaw.when)).toBe(true);
      expect(Array.isArray(metaRaw.mood)).toBe(true);
      expect(Array.isArray(metaRaw.tags)).toBe(true);
      // 检索元数据必须落在 look-library-plan 的词表里，避免退回特效名 / 占位标签。
      expect(['mono', 'color'], `${id}: palette 必须是 mono / color`).toContain(metaRaw.palette);
      for (const w of metaRaw.when as string[]) {
        expect(DEMO_VOCAB.when, `${id}: unknown when ${w}`).toContain(w);
      }
      for (const m of metaRaw.mood as string[]) {
        expect(DEMO_VOCAB.mood, `${id}: unknown mood ${m}`).toContain(m);
      }
      expect((metaRaw.tags as string[]).length, `${id}: tags 不能为空`).toBeGreaterThan(0);
      expect(String((metaRaw as { description?: unknown }).description ?? '').trim()).not.toBe('');
      for (const a of metaRaw.assets ?? []) expect(SHARED_ASSETS[a], `${id}: unknown asset ${a}`).toBeTruthy();

      const projRaw = JSON.parse(readFileSync(join(root, id, 'project.json'), 'utf8')) as {
        schemaVersion?: number;
        duration?: number;
        assets?: Record<string, unknown>;
      };
      expect(projRaw.schemaVersion).toBe(SCHEMA_VERSION);
      expect(typeof projRaw.duration).toBe('number');
      expect((metaRaw.coverT ?? 0) <= (projRaw.duration ?? 0) + 1e-9).toBe(true);
      for (const assetId of Object.keys(projRaw.assets ?? {})) {
        expect(metaRaw.assets ?? [], `${id}: project asset ${assetId} not in demo.json assets`).toContain(assetId);
        expect(SHARED_ASSETS[assetId], `${id}: project asset ${assetId} is not a shared asset`).toBeTruthy();
      }
    }
  });

  it('index 懒加载能列出并加载真实条目（project 经迁移 / 校验）', async () => {
    const index = await listDemoIndex();
    expect(index.map((x) => x.id)).toEqual(
      expect.arrayContaining([
        'builtin-default',
        'type-as-shape',
        'type-cjk',
        'type-grid-swiss',
        'type-tension-rotation',
        'type-tension-weight',
      ]),
    );
    expect(index.find((x) => x.id === 'builtin-default')?.title).toBe('Artmatic Demo');
    // 占位演示已删除：不再出现在索引里
    expect(index.map((x) => x.id)).not.toContain('neon-pulse');
    const loaded = await loadDemo('type-tension-weight');
    expect(loaded.meta.id).toBe('type-tension-weight');
    expect(loaded.meta.palette).toBe('mono');
    expect(loaded.meta.when).toContain('type-only');
    expect(loaded.meta.description).toContain('可以参考什么');
    expect(loaded.project.schemaVersion).toBe(SCHEMA_VERSION);
    expect(loaded.project.tracks.length).toBeGreaterThanOrEqual(1);
    expect(loaded.project.assets).toMatchObject({
      'demo-song': { kind: 'audio' },
      'demo-mascot': { kind: 'image' },
    });
    const legacy = await loadDemo('builtin-default');
    expect(legacy.meta.assets).toEqual(['demo-song']);
    expect(legacy.project.duration).toBe(24);
    // 共享媒体池：演示工程即使没用到看板娘，也把它声明进素材表（媒体池可见）。
    expect(legacy.project.assets['demo-mascot']).toMatchObject({ kind: 'image', name: 'Mascot' });
    expect(loaded.project.assets['demo-mascot']).toBeTruthy();
    expect(loaded.meta.assets).toEqual(expect.arrayContaining(['demo-song', 'demo-mascot']));
    await expect(loadDemo('no-such-demo')).rejects.toThrow(/unknown demo/);
    await expect(loadDemo('../escape')).rejects.toThrow(/invalid demo id/);
  });
});
