import { describe, expect, it } from 'vitest';
import {
  FONT_PAGE_SIZE,
  SYSTEM_FONTS_MACOS,
  SYSTEM_FONTS_WINDOWS,
  detectFontOs,
  fontRoleRecommendations,
  fontSampleFor,
  sliceFontPage,
  sortFontDefs,
  systemFontDefs,
} from '../../src/typography/system-fonts';

describe('系统字体候选目录', () => {
  it('按系统识别 Windows / macOS，未知系统不猜', () => {
    expect(detectFontOs('Win32')).toBe('windows');
    expect(detectFontOs('Windows')).toBe('windows');
    expect(detectFontOs('MacIntel')).toBe('macos');
    expect(detectFontOs('macOS')).toBe('macos');
    expect(detectFontOs('Linux x86_64')).toBe('other');
    expect(detectFontOs(null)).toBe('other');
    expect(systemFontDefs('other')).toEqual([]);
  });

  it('每个系统的候选目录非空且族名唯一', () => {
    for (const list of [SYSTEM_FONTS_WINDOWS, SYSTEM_FONTS_MACOS]) {
      expect(list.length).toBeGreaterThan(8);
      expect(new Set(list.map((d) => d.family)).size).toBe(list.length);
    }
  });

  it('分页：省略 page 取第一页，每页 20 族，越界返回 null', () => {
    const list = sortFontDefs(
      Array.from({ length: 45 }, (_, i) => ({
        family: `Font ${String(i + 1).padStart(2, '0')}`,
        role: 'text' as const,
        scripts: ['latin'] as const,
        description: 'test',
      })),
    );
    const p1 = sliceFontPage(list, undefined)!;
    expect(FONT_PAGE_SIZE).toBe(20);
    expect(p1.page).toBe(1);
    expect(p1.pageCount).toBe(3);
    expect(p1.items.length).toBe(20);
    const p2 = sliceFontPage(list, 2)!;
    expect(p2.page).toBe(2);
    expect(p2.items.length).toBe(20);
    expect(p2.items[0]).not.toBe(p1.items[0]);
    const p3 = sliceFontPage(list, 3)!;
    expect(p3.items.length).toBe(5);
    expect(sliceFontPage(list, 0)).toBeNull();
    expect(sliceFontPage(list, 4)).toBeNull();
    expect(sliceFontPage(list, Number.NaN)).toBeNull();
  });

  it('按角色排序：标题 → 正文 → 等宽', () => {
    const sorted = sortFontDefs(SYSTEM_FONTS_WINDOWS);
    const rank = { display: 0, text: 1, mono: 2 } as const;
    for (let i = 1; i < sorted.length; i += 1) {
      expect(rank[sorted[i - 1]!.role]).toBeLessThanOrEqual(rank[sorted[i]!.role]);
    }
  });

  it('每个目录条目都带性格 / 适用场景描述（模型按它选字体）', () => {
    for (const list of [SYSTEM_FONTS_WINDOWS, SYSTEM_FONTS_MACOS]) {
      expect(list.length).toBe(20);
      for (const d of list) expect(d.description.trim().length, d.family).toBeGreaterThan(30);
    }
  });

  it('能力清单里的推荐角色都是目录里真实存在的族', () => {
    for (const os of ['windows', 'macos'] as const) {
      const rec = fontRoleRecommendations(os);
      const known = new Map(systemFontDefs(os).map((d) => [d.family, d]));
      for (const role of ['display', 'text', 'mono', 'cjkDisplay', 'cjkText'] as const) {
        expect(rec[role].length, `${os}.${role}`).toBeGreaterThanOrEqual(2);
        expect(rec[role].length, `${os}.${role}`).toBeLessThanOrEqual(3);
        for (const family of rec[role]) {
          const def = known.get(family);
          // 内置族由 font-inventory 合并；其余必须是平台目录里的族。
          if (!['Inter', 'JetBrains Mono', 'Lora', 'Outfit'].includes(family)) {
            expect(def, `${os}.${role} -> ${family}`).toBeTruthy();
            if (role === 'cjkDisplay' || role === 'cjkText') {
              expect(def!.scripts, `${family} 应覆盖中文`).toContain('cjk');
            }
          }
        }
      }
    }
  });

  it('样张按字体声明的语言覆盖选择，不拿中文样张硬塞给拉丁字体', () => {
    const cjk = SYSTEM_FONTS_WINDOWS.find((d) => d.scripts.includes('cjk'))!;
    const latin = SYSTEM_FONTS_WINDOWS.find((d) => !d.scripts.includes('cjk'))!;
    expect(fontSampleFor(cjk)).toContain('永');
    expect(fontSampleFor(latin)).not.toContain('永');
    expect(fontSampleFor(latin, 'Custom')).toBe('Custom');
  });
});
