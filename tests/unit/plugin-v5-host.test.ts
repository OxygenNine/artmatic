import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/plugins/loader', () => ({
  importPluginModule: async (bytes: Uint8Array) => {
    const text = new TextDecoder().decode(bytes);
    const mod = JSON.parse(text) as {
      id?: string;
      version: string;
      desc: string;
      hookPhase?: 'open' | 'save' | 'render';
    };
    const pluginId = mod.id ?? 'dual-fx';
    return {
      ok: true,
      mod: {
        plugin: {
          format: 'artmatic-plugin',
          apiVersion: 5,
          id: pluginId,
          name: 'Dual FX',
          version: mod.version,
          effects: mod.hookPhase
            ? []
            : [
                {
                  id: 'tint',
                  name: mod.desc,
                  params: [],
                  shader: {
                    fragment: 'void main() { outColor = texture(u_texture, vUv); }',
                    setUniforms() {},
                  },
                },
              ],
          ...(mod.hookPhase
            ? {
                typography: {
                  hooks: [
                    {
                      id: 'h',
                      name: mod.desc,
                      phase: mod.hookPhase,
                      run(doc: Record<string, unknown>) {
                        return doc;
                      },
                    },
                  ],
                },
              }
            : {}),
        },
      },
    };
  },
}));

import { referencedPluginIds } from '../../src/plugins/missing';
import { createBlankProject } from '../../src/core/demo-project';
import { PluginHost } from '../../src/plugins/host';
import { memoryRoot } from '../../src/project/fs';
import { writePluginFile, writePluginFileInDir } from '../../src/project/plugins';
import { listEffects } from '../../src/effects/registry';
import { listTypoHooks } from '../../src/typography/hook-registry';

describe('referencedPluginIds', () => {
  it('收集 algo / three.ref / effect chain 中的全部插件 id', () => {
    const p = createBlankProject();
    const track = p.tracks[0]!;
    if (track.kind !== 'visual') throw new Error('expected visual track');
    track.clips.push(
      {
        id: 'c1',
        kind: 'source',
        label: 'A',
        start: 0,
        end: 1,
        fadeSec: 0,
        blend: 'normal',
        opacity: 1,
        fit: 'contain',
        transform: { x: 0, y: 0, sx: 1, sy: 1, rot: 0 },
        curves: {},
        source: { type: 'algo', generator: 'gen-plug/ripple', params: {} },
      },
      {
        id: 'c2',
        kind: 'source',
        label: 'T',
        start: 1,
        end: 2,
        fadeSec: 0,
        blend: 'normal',
        opacity: 1,
        fit: 'contain',
        transform: { x: 0, y: 0, sx: 1, sy: 1, rot: 0 },
        curves: {},
        source: { type: 'three', ref: { plugin: 'three-plug', name: 'scene' } },
      },
      {
        id: 'c3',
        kind: 'effect',
        label: 'E',
        start: 0,
        end: 2,
        fadeSec: 0,
        affectDepth: 1,
        curves: {},
        chain: [{ instanceId: 'i1', defId: 'fx-plug/glow', enabled: true, values: {} }],
      },
    );

    expect([...referencedPluginIds(p)].sort()).toEqual(['fx-plug', 'gen-plug', 'three-plug']);
  });
});

describe('PluginHost 双层池与工程覆盖投影', () => {
  function fxSource(version: string, desc: string): Uint8Array {
    return new TextEncoder().encode(JSON.stringify({ version, desc }));
  }

  it('工程副本优先于全局插件，切标签页按生效视图投影，且能检测更新并同步', async () => {
    const host = new PluginHost();
    const gdir = memoryRoot();
    const projA = memoryRoot();
    const projB = memoryRoot();

    await writePluginFileInDir(gdir, 'dual-fx.js', fxSource('2.0.0', 'Global V2'));
    await writePluginFile(projA, 'dual-fx', fxSource('1.0.0', 'Local V1'));

    await host.mountGlobalFromDir(gdir);
    await host.mountFromDirectory(projA, 'projA');
    await host.mountFromDirectory(projB, 'projB');

    // projA 有本地副本 → 优先 1.0.0 并提示全局有 2.0.0 更新
    host.setActiveProject('projA');
    const infoA = host.get('dual-fx');
    expect(infoA?.scope).toBe('project');
    expect(infoA?.version).toBe('1.0.0');
    expect(infoA?.globalUpdateAvailable?.version).toBe('2.0.0');
    expect(listEffects().find((e) => e.id === 'dual-fx/tint')?.nameKey).toBe('Local V1');
    expect(host.isServedFromGlobal('dual-fx', 'projA')).toBe(false);

    // 切到 projB（无本地副本）→ 使用全局 2.0.0，注册表同步切换
    host.setActiveProject('projB');
    const infoB = host.get('dual-fx');
    expect(infoB?.scope).toBe('global');
    expect(infoB?.version).toBe('2.0.0');
    expect(infoB?.globalUpdateAvailable).toBeUndefined();
    expect(listEffects().find((e) => e.id === 'dual-fx/tint')?.nameKey).toBe('Global V2');
    expect(host.isServedFromGlobal('dual-fx', 'projB')).toBe(true);

    // 切回 projA 并同步全局到本工程 → 更新为 2.0.0，不再提示更新
    host.setActiveProject('projA');
    expect(await host.syncGlobalToProject('dual-fx', 'projA', projA)).toBe(true);
    const synced = host.get('dual-fx');
    expect(synced?.scope).toBe('project');
    expect(synced?.version).toBe('2.0.0');
    expect(synced?.globalUpdateAvailable).toBeUndefined();

    // 清理
    host.release('projA');
    host.release('projB');
    await host.removeGlobal('dual-fx', gdir);
  });

  it('withTypoHooksFor 临时切换排版钩子并在返回或抛错后恢复活跃工程视图', async () => {
    const host = new PluginHost();
    const projA = memoryRoot();
    const projT = memoryRoot();

    await writePluginFile(
      projA,
      'hook-a',
      new TextEncoder().encode(JSON.stringify({ id: 'hook-a', version: '1.0.0', desc: 'A', hookPhase: 'open' })),
    );
    await writePluginFile(
      projT,
      'hook-t',
      new TextEncoder().encode(JSON.stringify({ id: 'hook-t', version: '1.0.0', desc: 'T', hookPhase: 'open' })),
    );

    await host.mountFromDirectory(projA, 'projA');
    host.setActiveProject('projA');
    expect(listTypoHooks('open').map((h) => h.key)).toEqual(['hook-a/h']);

    // 临时挂载另一工程不应污染当前活跃投影
    await host.mountFromDirectory(projT, 'open:t', { transient: true });
    expect(listTypoHooks('open').map((h) => h.key)).toEqual(['hook-a/h']);

    // 正常返回路径
    const inside = host.withTypoHooksFor('open:t', () => listTypoHooks('open').map((h) => h.key));
    expect(inside).toEqual(['hook-t/h']);
    expect(listTypoHooks('open').map((h) => h.key)).toEqual(['hook-a/h']);

    // 抛错路径仍须恢复
    expect(() =>
      host.withTypoHooksFor('open:t', () => {
        expect(listTypoHooks('open').map((h) => h.key)).toEqual(['hook-t/h']);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(listTypoHooks('open').map((h) => h.key)).toEqual(['hook-a/h']);

    host.release('open:t');
    host.release('projA');
  });
});
