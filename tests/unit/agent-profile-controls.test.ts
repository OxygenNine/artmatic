import { describe, expect, it, vi } from 'vitest';
import { createControlPlane } from '../../src/agent/control-plane';
import type { ControlContext } from '../../src/agent/types';
import { ProjectStore } from '../../src/core/project-store';
import { createBlankProject } from '../../src/core/demo-project';
import { createToolExecutor } from '../../src/agent/llm/executor';
import { checkPluginSource } from '../../src/agent/plugin-check';
import { tryPlugin } from '../../src/agent/plugin-author';
import { listGenerators, getGenerator } from '../../src/algos/registry';

function harness() {
  const store = new ProjectStore(createBlankProject('profile-test'));
  const ctx: ControlContext = {
    getStore: () => store,
    getRenderer: () => null,
    getAssets: () => null,
    getPlayT: () => 0,
    setPlayT: () => {},
    getAudioBuffer: () => null,
    listProjects: () => [],
    saveProject: async () => false,
    openProject: async () => false,
    newProject: async () => null,
    cancelPendingGesture: () => {},
    refreshPreview: () => {},
  };
  return { store, cp: createControlPlane(ctx), trackId: store.project.tracks.find((t) => t.kind === 'visual')!.id };
}

describe('控制平面的 Profile 入口校验', () => {
  it('add_clip 在极简模式只接受 three / solid / image / video，拒绝其余 kind', async () => {
    const h = harness();
    for (const kind of ['algo', 'text', 'subtitle', 'layout']) {
      const r = await h.cp.addClip(h.trackId, { kind, start: 0, end: 1 } as never, 'minimal');
      expect(r.ok, kind).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe('not-available');
        expect((r.error.detail as { validIds: string[] }).validIds).toEqual(['three', 'solid', 'image', 'video']);
      }
    }
    const solid = await h.cp.addClip(h.trackId, { kind: 'solid', start: 0, end: 1, color: '#112233' }, 'minimal');
    expect(solid.ok).toBe(true);
  });

  it('已有 subtitle 片段照常存在，但极简模式不能改其专用参数；完整模式可以', async () => {
    const h = harness();
    const added = await h.cp.addClip(h.trackId, { kind: 'subtitle', start: 0, end: 2, text: 'hello' } as never, 'full');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const blocked = await h.cp.setClipSourceParams(added.data.clipId, { text: 'changed' }, 'minimal');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('not-available');
    const allowed = await h.cp.setClipSourceParams(added.data.clipId, { text: 'changed' }, 'full');
    expect(allowed.ok).toBe(true);
  });

  it('已有 algo 片段保留通用曲线（opacity），但禁止改生成器参数曲线', async () => {
    const h = harness();
    const gen = listGenerators().find((g) => !g.archived && (getGenerator(g.id)?.params ?? []).some((p) => p.type === 'range'));
    expect(gen).toBeDefined();
    const def = getGenerator(gen!.id)!;
    const added = await h.cp.addClip(
      h.trackId,
      { kind: 'algo', start: 0, end: 2, generator: gen!.id, params: {} } as never,
      'full',
    );
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const paramKey = def.params.find((p) => p.type === 'range')!.key;
    const curve = { keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }] };
    const blocked = await h.cp.setCurve(added.data.clipId, paramKey, curve as never, 'minimal');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('not-available');
    const allowed = await h.cp.setCurve(added.data.clipId, 'opacity', curve as never, 'minimal');
    expect(allowed.ok).toBe(true);
    const seedBlocked = await h.cp.seedPatternFromAsset(added.data.clipId, paramKey, 'x', 'minimal');
    expect(seedBlocked.ok).toBe(false);
    const genBlocked = await h.cp.setGenerator(added.data.clipId, gen!.id, {}, 'minimal');
    expect(genBlocked.ok).toBe(false);
  });

  it('three 片段在极简模式下照常创建与写参数', async () => {
    const h = harness();
    const code = `
function params() {
  return [{ key: 'hue', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.5 }];
}
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
  camera.position.z = 3;
  return { scene, camera };
}`;
    const added = await h.cp.addClip(h.trackId, { kind: 'three', start: 0, end: 2, code } as never, 'minimal');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const set = await h.cp.setClipSourceParams(added.data.clipId, { hue: 0.8 }, 'minimal');
    expect(set.ok).toBe(true);
    if (set.ok) expect(set.data.values.hue).toBe(0.8);
  });

  it('getCapabilities 在极简模式裁剪并把 features.three 放在前部', async () => {
    const h = harness();
    const r = await h.cp.getCapabilities({}, 'minimal');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.profile).toBe('minimal');
    expect(r.data.generators).toEqual([]);
    expect(r.data.layout3d).toBeUndefined();
    expect(r.data.sourceTypes).toEqual(['three', 'solid', 'image', 'video']);
    const json = JSON.stringify(r.data);
    expect(json.indexOf('"three"')).toBeLessThan(64);
    expect(json.length).toBeLessThan(20_000);
  });
});

describe('执行器对 Profile 的兜底', () => {
  function fakeControl() {
    return {
      addClip: vi.fn(async () => ({ ok: true, data: { clipId: 'c', start: 0, end: 1 } })),
      getCapabilities: vi.fn(async () => ({ ok: true, data: {} })),
      pluginTry: vi.fn(async () => ({ ok: true, data: {} })),
      pluginInstall: vi.fn(async () => ({ ok: true, data: {} })),
      setClipSourceParams: vi.fn(async () => ({ ok: true, data: { changed: true, values: {} } })),
      randomizeSourceParams: vi.fn(async () => ({ ok: true, data: { changed: true, values: {} } })),
      setGenerator: vi.fn(async () => ({ ok: true, data: {} })),
      seedPatternFromAsset: vi.fn(async () => ({ ok: true, data: {} })),
      setCurve: vi.fn(async () => ({ ok: true, data: { changed: true, param: 'opacity' } })),
    };
  }

  it('被禁工具在 executor 入口直接拒绝，不触达控制平面', async () => {
    const control = fakeControl();
    const exec = createToolExecutor(control as never);
    for (const name of ['typo_measure', 'layout3d_read', 'set_generator', 'seed_pattern_from_asset', 'get_typography_doc']) {
      const out = await exec(name, {}, { profile: 'minimal' });
      expect(out.ok, name).toBe(false);
      expect(out.code).toBe('not-available');
    }
    expect(control.setGenerator).not.toHaveBeenCalled();
  });

  it('控制平面调用带上 profile 参数', async () => {
    const control = fakeControl();
    const exec = createToolExecutor(control as never);
    await exec('add_clip', { trackId: 't', kind: 'solid', start: 0, end: 1 }, { profile: 'minimal' });
    expect(control.addClip).toHaveBeenCalledWith('t', expect.objectContaining({ kind: 'solid' }), 'minimal');
    await exec('get_capabilities', {}, { profile: 'minimal' });
    expect(control.getCapabilities).toHaveBeenCalledWith(expect.any(Object), 'minimal');
    await exec('plugin_try', { id: 'p', name: 'P', source: '' }, { profile: 'minimal' });
    expect(control.pluginTry).toHaveBeenCalledWith(expect.any(Object), 'minimal');
    await exec('plugin_install', { pluginId: 'p' }, { profile: 'minimal' });
    expect(control.pluginInstall).toHaveBeenCalledWith('p', false, 'minimal');
    await exec('set_params', { clipId: 'c', target: 'source', params: { a: 1 } }, { profile: 'minimal' });
    expect(control.setClipSourceParams).toHaveBeenCalledWith('c', { a: 1 }, 'minimal');
    await exec('set_curve', { clipId: 'c', param: 'opacity', curve: null }, { profile: 'minimal' });
    expect(control.setCurve).toHaveBeenCalledWith('c', 'opacity', null, 'minimal');
  });
});

describe('插件清单的 Profile 限制', () => {
  const effectPlugin = `export const plugin = {
  format: 'artmatic-plugin', apiVersion: 4, id: 'p', name: 'P',
  effects: [{ id: 'e', name: 'E', params: [], shader: { fragment: 'void main(){}', setUniforms: () => {} } }],
};`;
  const genPlugin = `export const plugin = {
  format: 'artmatic-plugin', apiVersion: 4, id: 'p', name: 'P',
  generators: [{ id: 'g', name: 'G', params: [], fragment: 'void main(){}', setUniforms: () => {} }],
};`;
  const typoPlugin = `export const plugin = {
  format: 'artmatic-plugin', apiVersion: 4, id: 'p', name: 'P',
  effects: [{ id: 'e', name: 'E', params: [], shader: { fragment: 'void main(){}', setUniforms: () => {} } }],
  typography: { hooks: [{ id: 'h', name: 'H', phase: 'render', run: (d) => d }] },
};`;

  it('静态检查识别清单块', async () => {
    expect((await checkPluginSource(genPlugin)).blocks.generators).toBe(true);
    expect((await checkPluginSource(effectPlugin)).blocks.generators).toBe(false);
    expect((await checkPluginSource(typoPlugin)).blocks.typography).toBe(true);
    expect((await checkPluginSource(effectPlugin)).blocks.effects).toBe(true);
  });

  it('极简模式拒绝 generators / typography 插件，且不进入审批或执行', async () => {
    const importBytes = vi.fn(async () => ({ pluginId: 'p', ok: true, issues: [] }));
    const host = { importBytes, get: () => null, list: () => [], markPersisted: () => {} };
    for (const source of [genPlugin, typoPlugin]) {
      const r = await tryPlugin({
        host: host as never,
        projectKey: null,
        drafts: new Map(),
        input: { id: 'p', name: 'P', source },
        confirm: true,
        profile: 'minimal',
      }).catch((e: unknown) => e);
      expect(r).toBeInstanceOf(Error);
      expect((r as { code?: string }).code).toBe('not-available');
    }
    expect(importBytes).not.toHaveBeenCalled();
  });

  it('极简模式仍允许 effects 插件（停在审批门之前）', async () => {
    const host = { importBytes: vi.fn(), get: () => null, list: () => [], markPersisted: () => {} };
    const r = await tryPlugin({
      host: host as never,
      projectKey: null,
      drafts: new Map(),
      input: { id: 'p', name: 'P', source: effectPlugin },
      confirm: false,
      profile: 'minimal',
    }).catch((e: unknown) => e);
    expect((r as { code?: string }).code).toBe('needs-approval');
    expect(host.importBytes).not.toHaveBeenCalled();
  });
});
