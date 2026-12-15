import { describe, expect, it } from 'vitest';
import {
  buildFontInventory,
  classifyLocalFamilies,
  fontFamilyKey,
  inferFontTraits,
} from '../../src/typography/font-inventory';
import { profileLocalFontRecords } from '../../src/typography/local-fonts';

describe('字体族名归一化与本地字体分类', () => {
  it('大小写 / 引号 / 连续空白归一', () => {
    expect(fontFamilyKey('  Microsoft   YaHei  ')).toBe('microsoft yahei');
    expect(fontFamilyKey('"Inter"')).toBe('inter');
  });

  it('Windows 预装判定认本地化别名（中文系统上枚举到的是「微软雅黑」）', () => {
    const cls = classifyLocalFamilies(
      ['微软雅黑', 'Microsoft YaHei', '宋体', 'Custom Pixel Font', 'Source Han Sans SC'],
      'windows',
    );
    expect(cls.preinstalled.sort()).toEqual(['Microsoft YaHei', '微软雅黑', '宋体'].sort());
    expect(cls.userInstalled).toEqual(['Custom Pixel Font', 'Source Han Sans SC']);
  });

  it('macOS 用 mac 目录判：Windows 独有的族不算预装', () => {
    const cls = classifyLocalFamilies(['PingFang SC', 'Microsoft YaHei', 'My Body Face'], 'macos');
    expect(cls.preinstalled).toEqual(['PingFang SC']);
    expect(cls.userInstalled).toEqual(['Microsoft YaHei', 'My Body Face']);
  });

  it('未知系统不猜预装：全部归自装', () => {
    const cls = classifyLocalFamilies(['Anything'], 'other');
    expect(cls.preinstalled).toEqual([]);
    expect(cls.userInstalled).toEqual(['Anything']);
  });

  it('按族名猜角色与语言覆盖', () => {
    expect(inferFontTraits('JetBrains Mono')).toMatchObject({ role: 'mono', scripts: ['latin'] });
    expect(inferFontTraits('Impact')).toMatchObject({ role: 'display', scripts: ['latin'] });
    expect(inferFontTraits('Source Han Sans SC')).toMatchObject({ role: 'text', scripts: ['cjk', 'latin'] });
    expect(inferFontTraits('霞鹜文楷')).toMatchObject({ scripts: ['cjk', 'latin'] });
    // 拉丁字体不因名字里有相近词根被误判成中文字体
    expect(inferFontTraits('Franklin Gothic Medium').scripts).toEqual(['latin']);
  });

  it('本机记录归并出每族字重 / 斜体', () => {
    const profiles = profileLocalFontRecords([
      { family: 'Mine', fullName: 'Mine', postscriptName: 'Mine', style: 'Regular' },
      { family: 'Mine', fullName: 'Mine Bold', postscriptName: 'Mine-Bold', style: 'Bold' },
      { family: 'Mine', fullName: 'Mine Bold Italic', postscriptName: 'Mine-BoldItalic', style: 'Bold Italic' },
    ]);
    expect(profiles).toEqual([{ family: 'Mine', weights: [400, 700], italic: true }]);
  });
});

describe('字体三档清单', () => {
  it('平台档只留真实能渲染的族，推荐列表跟着过滤', () => {
    const inv = buildFontInventory({
      os: 'windows',
      renderable: (f) => f !== 'Impact',
      local: null,
    });
    expect(inv.builtin.map((e) => e.family)).toEqual(['Inter', 'JetBrains Mono', 'Lora', 'Outfit']);
    expect(inv.builtin.every((e) => e.portable)).toBe(true);
    expect(inv.platform.families.some((e) => e.family === 'Impact')).toBe(false);
    expect(inv.recommended.display).toContain('Bahnschrift');
    expect(inv.recommended.display).not.toContain('Impact');
    expect(inv.local.enumerated).toBe(false);
    expect(inv.local.userInstalled).toEqual([]);
    expect(JSON.parse(JSON.stringify(inv))).toEqual(inv);
  });

  it('枚举之后把非预装族归到用户自装，带字重与自动描述', () => {
    const inv = buildFontInventory({
      os: 'windows',
      renderable: () => true,
      local: {
        supported: true,
        enumerated: true,
        families: ['Microsoft YaHei', 'My Hand Display', 'Inter'],
        profiles: [{ family: 'My Hand Display', weights: [400, 700], italic: false }],
      },
    });
    expect(inv.local.enumerated).toBe(true);
    expect(inv.local.preinstalledCount).toBe(1);
    // 内置族不在用户档重复出现
    expect(inv.local.userInstalled.map((e) => e.family)).toEqual(['My Hand Display']);
    const entry = inv.local.userInstalled[0]!;
    expect(entry.portable).toBe(false);
    expect(entry.role).toBe('display');
    expect(entry.weights).toEqual([400, 700]);
    expect(entry.description).toContain('400, 700');
    expect(inv.local.note).toContain('preinstalled catalog');
  });

  it('未枚举 / 不支持时说明不同，不假装「没有本地字体」', () => {
    const notYet = buildFontInventory({
      os: 'macos',
      renderable: () => true,
      local: { supported: true, enumerated: false, families: [] },
    });
    expect(notYet.local.note).toContain('not been enumerated');
    const noApi = buildFontInventory({ os: 'other', local: { supported: false, enumerated: false, families: [] } });
    expect(noApi.local.note).toContain('no Local Font Access');
    expect(noApi.platform.families).toEqual([]);
  });
});
