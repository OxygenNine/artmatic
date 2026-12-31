import { describe, expect, it } from 'vitest';
import {
  PLUGIN_API_VERSION,
  PLUGIN_FORMAT,
  validateManifest,
  type PluginIssueCode,
} from '../../src/plugins/manifest';
import { resolveActionArgs } from '../../src/plugins/action-args';
import { peekPluginSource } from '../../src/plugins/static-peek';
import { createBlankProject } from '../../src/core/demo-project';

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: PLUGIN_FORMAT,
    apiVersion: PLUGIN_API_VERSION,
    id: 'v5-demo',
    name: 'V5 Demo',
    ...overrides,
  };
}

function codes(r: ReturnType<typeof validateManifest>): PluginIssueCode[] {
  return r.ok ? [] : r.issues.map((i) => i.code);
}

describe('plugin v5 manifest: permissions & exporters/importers', () => {
  it('拒绝未知权限与非数组权限', () => {
    expect(codes(validateManifest(base({ permissions: 'export:fs', actions: [{ id: 'a', name: 'A', run() {} }] })))).toContain('bad-permission');
    expect(codes(validateManifest(base({ permissions: ['fs:root'], actions: [{ id: 'a', name: 'A', run() {} }] })))).toContain('bad-permission');
  });

  it('exporters[] 缺 export:fs 权限拒收', () => {
    const r = validateManifest(
      base({
        exporters: [{ id: 'osb', name: 'OSB', extensions: ['.osb'], run: async () => {} }],
      }),
    );
    expect(codes(r)).toEqual(['missing-permission']);
  });

  it('importers[] 缺 import:file 权限拒收', () => {
    const r = validateManifest(
      base({
        importers: [{ id: 'osu', name: 'OSU', extensions: ['.osu'], run: async () => {} }],
      }),
    );
    expect(codes(r)).toEqual(['missing-permission']);
  });

  it('合法导出器/导入器归一化 extensions 与缺省 outputModes', () => {
    const r = validateManifest(
      base({
        permissions: ['export:fs', 'import:file'],
        exporters: [
          {
            id: 'osb',
            name: 'OSB',
            extensions: ['OSB', '.osb', '.zip'],
            params: [{ key: 'bg', labelKey: 'BG', type: 'asset', kind: 'image', defaultValue: '' }],
            run: async () => {},
          },
        ],
        importers: [
          {
            id: 'osu',
            name: 'OSU',
            extensions: ['OSU'],
            params: [{ key: 'tk', labelKey: 'Track', type: 'track', kind: 'visual', required: true, defaultValue: '' }],
            run: async () => {},
          },
        ],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.exporters[0]?.extensions).toEqual(['.osb', '.zip']);
    expect(r.manifest.exporters[0]?.outputModes).toEqual(['file']);
    expect(r.manifest.importers[0]?.extensions).toEqual(['.osu']);
  });

  it('引用型参数在 v4 中拒收、在 v5 中允许并校验过滤器', () => {
    const act = {
      id: 'pick',
      name: 'Pick',
      params: [{ key: 'c', labelKey: 'Clip', type: 'clip', kind: 'source', sourceType: 'text', defaultValue: '' }],
      run() {},
    };
    expect(codes(validateManifest(base({ apiVersion: 4, actions: [act] })))).toEqual(['bad-action']);
    expect(validateManifest(base({ apiVersion: 5, actions: [act] })).ok).toBe(true);
    expect(
      codes(
        validateManifest(
          base({
            apiVersion: 5,
            actions: [
              {
                id: 'bad',
                name: 'Bad',
                params: [{ key: 'a', labelKey: 'A', type: 'asset', kind: 'visual', defaultValue: '' }],
                run() {},
              },
            ],
          }),
        ),
      ),
    ).toEqual(['bad-action']);
  });

  it('v5 以上整份拒收，v4 含 exporters/importers 静默忽略', () => {
    expect(validateManifest(base({ apiVersion: 6, actions: [{ id: 'a', name: 'A', run() {} }] })).ok).toBe(false);
    const r = validateManifest(
      base({
        apiVersion: 4,
        actions: [{ id: 'a', name: 'A', run() {} }],
        exporters: [{ id: 'bad', name: 'Bad', extensions: ['.x'], run: async () => {} }],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.exporters).toEqual([]);
  });
});

describe('resolveActionArgs: 引用型参数校验', () => {
  it('校验 required 与目标存在/类型匹配', () => {
    const p = createBlankProject();
    p.assets['img-1'] = { id: 'img-1', kind: 'image', name: 'bg.png' };
    p.assets['aud-1'] = { id: 'aud-1', kind: 'audio', name: 'bgm.mp3' };
    const trackId = p.tracks[0]!.id;

    const def = {
      params: [
        { key: 'bg', labelKey: { text: 'BG' }, type: 'asset' as const, kind: 'image' as const, required: true, defaultValue: '' },
        { key: 'tk', labelKey: { text: 'Track' }, type: 'track' as const, kind: 'visual' as const, defaultValue: '' },
      ],
    };

    expect(resolveActionArgs(def, {}, p)).toEqual({ ok: false, detail: 'bg:required' });
    expect(resolveActionArgs(def, { bg: 'missing' }, p)).toEqual({ ok: false, detail: 'bg:not-found' });
    expect(resolveActionArgs(def, { bg: 'aud-1' }, p)).toEqual({ ok: false, detail: 'bg:kind-mismatch' });
    expect(resolveActionArgs(def, { bg: 'img-1', tk: trackId }, p)).toEqual({
      ok: true,
      args: { bg: 'img-1', tk: trackId },
    });
  });
});

describe('peekPluginSource: 零执行 AST 静态解析', () => {
  it('提取字面量权限与元信息', async () => {
    const src = `
      export const plugin = {
        format: 'artmatic-plugin',
        apiVersion: 5,
        id: 'my-exp',
        name: 'My Exporter',
        version: '1.2.3',
        permissions: ['export:fs', 'timeline:write'],
      };
    `;
    const res = await peekPluginSource(src);
    expect(res).toEqual({
      id: 'my-exp',
      name: 'My Exporter',
      version: '1.2.3',
      apiVersion: 5,
      permissions: ['export:fs', 'timeline:write'],
      parsed: true,
    });
  });

  it('动态权限表达式回退为 dynamic 且不抛错', async () => {
    const src = `
      const perms = ['export:fs'];
      export default { id: 'dyn', permissions: perms };
    `;
    const res = await peekPluginSource(src);
    expect(res.id).toBe('dyn');
    expect(res.permissions).toBe('dynamic');
    expect(res.parsed).toBe(true);
  });
});
