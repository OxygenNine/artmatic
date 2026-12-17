import { describe, expect, it } from 'vitest';
import {
  clipPaletteId,
  clipPaletteRoles,
  countClipsUsingPalette,
  paletteContrast,
  resolveClipPaletteColors,
} from '../../src/core/palette';
import {
  DESIGN_TOKEN_DEFAULTS,
  mergeDesignTokens,
  sanitizeDesignTokens,
} from '../../src/core/design-tokens';
import { paletteRoleColors, parseThemeRef, resolveThemeColor, themeById } from '../../src/typography/theme';
import { PALETTE_DESCRIPTIONS } from '../../src/typography/palette-catalog';
import type { AnyClip, Project } from '../../src/core/schema';

function solidClip(id: string, color: string, palette?: string): AnyClip {
  return {
    kind: 'source',
    id,
    start: 0,
    end: 1,
    label: id,
    fadeSec: 0,
    curves: {},
    source: { type: 'solid', color },
    blend: 'normal',
    opacity: 1,
    transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
    fit: 'contain',
    ...(palette ? { palette } : {}),
  };
}

function effectClip(id: string, values: Record<string, number | string>, palette?: string): AnyClip {
  return {
    kind: 'effect',
    id,
    start: 0,
    end: 1,
    label: id,
    fadeSec: 0,
    curves: {},
    chain: [{ instanceId: 'i1', defId: 'duotone', enabled: true, values }],
    ...(palette ? { palette } : {}),
  };
}

function projectWith(clips: AnyClip[], extra: Partial<Project> = {}): Project {
  return {
    typographyTheme: 'office',
    tracks: [{ kind: 'visual', id: 'v1', name: 'V1', enabled: true, clips }],
    ...extra,
  } as unknown as Project;
}

describe('色板语义角色', () => {
  it('角色映射到固定槽位，@role 与 @slot 等价', () => {
    const t = themeById('office');
    expect(parseThemeRef('@bg')).toEqual({ slot: 'lt1', shade: null });
    expect(parseThemeRef('@ink')).toEqual({ slot: 'dk1', shade: null });
    expect(parseThemeRef('@text')).toEqual({ slot: 'dk2', shade: null });
    expect(parseThemeRef('@accent')).toEqual({ slot: 'accent1', shade: null });
    expect(parseThemeRef('@muted')).toEqual({ slot: 'lt2', shade: null });
    expect(parseThemeRef('@accent.l80')).toEqual({ slot: 'accent1', shade: 'l80' });
    expect(resolveThemeColor('@accent', t)).toBe(resolveThemeColor('@accent1', t));
    expect(paletteRoleColors(t)).toEqual({
      bg: t.colors.lt1,
      ink: t.colors.dk1,
      text: t.colors.dk2,
      accent: t.colors.accent1,
      muted: t.colors.lt2,
    });
  });

  it('内置方案都有 Agent 描述', () => {
    for (const id of ['office', 'office-2013', 'office-2007', 'grayscale', 'violet-ii', 'slipstream']) {
      expect(PALETTE_DESCRIPTIONS[id], id).toBeTruthy();
    }
  });
});

describe('resolveClipPaletteColors', () => {
  it('无引用的片段原样返回', () => {
    const clip = solidClip('c1', '#ffffff');
    const p = projectWith([clip]);
    expect(resolveClipPaletteColors(p, clip)).toBe(clip);
  });

  it('纯色 / 特效参数按工程色板解析；片段私有色板覆盖工程色板', () => {
    const projectRef = solidClip('c1', '@accent');
    const clipRef = solidClip('c2', '@accent', 'office-2007');
    const fx = effectClip('e1', { tint: '@muted', amount: 0.5 });
    const p = projectWith([projectRef, clipRef, fx]);
    const projectResolved = resolveClipPaletteColors(p, projectRef);
    const clipResolved = resolveClipPaletteColors(p, clipRef);
    expect((projectResolved as unknown as { source: { color: string } }).source.color).toBe('#156082');
    expect((clipResolved as unknown as { source: { color: string } }).source.color).toBe('#4f81bd');
    const fxResolved = resolveClipPaletteColors(p, fx) as unknown as {
      chain: { values: Record<string, unknown> }[];
    };
    expect(fxResolved.chain[0]!.values.tint).toBe('#e8e8e8');
    expect(fxResolved.chain[0]!.values.amount).toBe(0.5);
    // 缓存：同一对象同一色板返回同一个对象
    expect(resolveClipPaletteColors(p, clipRef)).toBe(clipResolved);
  });

  it('切片段私有色板会解析成新值（缓存不把旧色板钉死）', () => {
    const clip = solidClip('c1', '@accent', 'office');
    const p = projectWith([clip]);
    expect((resolveClipPaletteColors(p, clip) as unknown as { source: { color: string } }).source.color).toBe('#156082');
    clip.palette = 'office-2007';
    expect((resolveClipPaletteColors(p, clip) as unknown as { source: { color: string } }).source.color).toBe('#4f81bd');
  });

  it('带色板引用的片段原地改非颜色字段必须失效缓存', () => {
    const clip = solidClip('c1', '@accent');
    const p = projectWith([clip]);
    const first = resolveClipPaletteColors(p, clip);
    clip.label = 'renamed';
    const next = resolveClipPaletteColors(p, clip);
    expect(next.label).toBe('renamed');
    expect(next).not.toBe(first);
    // 内容没再变时仍复用同一个解析对象（下游按源对象身份命中缓存）
    expect(resolveClipPaletteColors(p, clip)).toBe(next);
  });

  it('文本片段不在这里解析（由排版渲染层按 doc.theme 处理）', () => {
    const clip = {
      kind: 'source',
      id: 't1',
      start: 0,
      end: 1,
      label: '',
      fadeSec: 0,
      curves: {},
      source: { type: 'text', doc: { theme: 'office', elements: [] } },
      blend: 'normal',
      opacity: 1,
      transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
      fit: 'contain',
    } as unknown as AnyClip;
    const p = projectWith([clip]);
    expect(resolveClipPaletteColors(p, clip)).toBe(clip);
    expect(clipPaletteId(p, clip)).toBe('office');
    expect(clipPaletteRoles(p, clip).accent).toBe('#156082');
  });

  it('统计引用某份方案的片段数包含私有色板', () => {
    const p = projectWith([solidClip('c1', '#fff', 'office-2007'), solidClip('c2', '#000', 'office')]);
    expect(countClipsUsingPalette(p, 'office-2007')).toBe(1);
    expect(countClipsUsingPalette(p, 'office-2007', 'c1')).toBe(0);
  });

  it('WCAG 对比度：黑/白 = 21', () => {
    expect(paletteContrast('#000000', '#ffffff')).toBe(21);
    expect(paletteContrast('nope', '#ffffff')).toBe(0);
  });
});

describe('Design Token', () => {
  it('sanitize 容错；merge 严格拒绝未知键与越界值', () => {
    expect(sanitizeDesignTokens(null)).toEqual(DESIGN_TOKEN_DEFAULTS);
    expect(
      mergeDesignTokens(DESIGN_TOKEN_DEFAULTS, {
        typeScale: { title: 52 },
        motion: { easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', accentDuration: 0.4 },
        density: 'airy',
      }),
    ).toEqual({
      typeScale: { display: 64, title: 52, body: 24, caption: 16 },
      spacing: { margin: 64, gap: 16 },
      motion: { easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', accentDuration: 0.4 },
      density: 'airy',
    });
    expect(mergeDesignTokens(DESIGN_TOKEN_DEFAULTS, { nope: 1 })).toBeNull();
    expect(mergeDesignTokens(DESIGN_TOKEN_DEFAULTS, { typeScale: { title: 0 } })).toBeNull();
    expect(mergeDesignTokens(DESIGN_TOKEN_DEFAULTS, { motion: { easing: 'bad; animation:none' } })).toBeNull();
    expect(mergeDesignTokens(DESIGN_TOKEN_DEFAULTS, { density: 'huge' })).toBeNull();
  });
});
