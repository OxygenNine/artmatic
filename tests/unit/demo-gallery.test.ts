import { describe, expect, it } from 'vitest';
import {
  customDemoJson,
  demoFolderNameProblem,
  demoSlugStem,
  matchesGalleryFilter,
  parseCustomDemoCard,
  parseDemoSidecar,
  uniqueDemoId,
  type GalleryCard,
} from '../../src/demo/custom';

const card = (over: Partial<GalleryCard> = {}): GalleryCard => ({
  id: 'c1',
  title: 'Neon Loop',
  description: 'Glitch title card',
  when: ['title-card'],
  mood: ['dark'],
  tags: ['glitch', 'typography'],
  palette: 'mono',
  createdAt: 1,
  kind: 'custom',
  ...over,
});

describe('自定义演示目录 id', () => {
  it('标题转 kebab-case ASCII；非 ASCII 标题退到 demo', () => {
    expect(demoSlugStem('  Neon Pulse!! ')).toBe('neon-pulse');
    expect(demoSlugStem('我的演示')).toBe('demo');
    expect(demoSlugStem('')).toBe('demo');
    expect(demoSlugStem('Café Glitch')).toBe('cafe-glitch');
    // 连续非字母数字折叠成一个连字符
    expect(demoSlugStem('a___b...c')).toBe('a-b-c');
  });

  it('冲突追加数字后缀，不覆盖已有目录', () => {
    expect(uniqueDemoId('Neon Pulse', [])).toBe('neon-pulse');
    expect(uniqueDemoId('Neon Pulse', ['neon-pulse'])).toBe('neon-pulse-2');
    expect(uniqueDemoId('Neon Pulse', ['neon-pulse', 'neon-pulse-2'])).toBe('neon-pulse-3');
  });

  it('自定义文件夹名校验：允许中文与常见字符，拒绝路径分隔符 / 保留名 / 点开头', () => {
    expect(demoFolderNameProblem('my-demo_2')).toBeNull();
    expect(demoFolderNameProblem('我的演示 01')).toBeNull();
    expect(demoFolderNameProblem('')).toBe('empty');
    expect(demoFolderNameProblem('   ')).toBe('empty');
    expect(demoFolderNameProblem('a/b')).toBe('invalid');
    expect(demoFolderNameProblem('a\\b')).toBe('invalid');
    expect(demoFolderNameProblem('a:b')).toBe('invalid');
    expect(demoFolderNameProblem('.hidden')).toBe('invalid');
    expect(demoFolderNameProblem('..')).toBe('invalid');
    expect(demoFolderNameProblem('tail.')).toBe('invalid');
    expect(demoFolderNameProblem('CON')).toBe('invalid');
    expect(demoFolderNameProblem('x'.repeat(81))).toBe('invalid');
  });
});

describe('自定义演示元数据', () => {
  it('customDemoJson 写出稳定可读的 demo.json', () => {
    const raw = customDemoJson({ id: 'x', title: 'X', description: 'd', createdAt: 123 });
    expect(raw.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      id: 'x',
      title: 'X',
      description: 'd',
      when: [],
      mood: [],
      tags: [],
      coverT: 0,
      kind: 'custom',
      createdAt: 123,
    });
  });

  it('parseCustomDemoCard：工程名优先于 demo.json 标题；坏目录跳过', () => {
    const parsed = parseCustomDemoCard(
      'dir-a',
      JSON.stringify({ title: 'Old Title', description: 'desc', when: ['w'], mood: ['m'], tags: ['t'], createdAt: 42 }),
      JSON.stringify({ name: 'New Name' }),
    );
    expect(parsed).toEqual({
      id: 'dir-a',
      title: 'New Name',
      description: 'desc',
      when: ['w'],
      mood: ['m'],
      tags: ['t'],
      createdAt: 42,
      kind: 'custom',
    });
    // 没有 project.json 的不是演示
    expect(parseCustomDemoCard('bad', null, null)).toBeNull();
    // project.json 不是 JSON → 跳过
    expect(parseCustomDemoCard('bad', null, '{oops')).toBeNull();
    // demo.json 损坏只丢展示信息
    const fallback = parseCustomDemoCard('dir-b', '{oops', JSON.stringify({ name: 'P' }));
    expect(fallback).toMatchObject({ id: 'dir-b', title: 'P', description: '', tags: [], createdAt: 0 });
    // 没有工程名时退回 meta.title 或目录名
    expect(parseCustomDemoCard('dir-c', JSON.stringify({ title: 'Meta' }), '{}')?.title).toBe('Meta');
    expect(parseCustomDemoCard('dir-c', null, '{}')?.title).toBe('dir-c');
  });

  it('parseDemoSidecar：目录里有 demo.json 即识别为演示，id 取目录名', () => {
    expect(parseDemoSidecar('my-demo', JSON.stringify({ title: 'My Demo' }))).toEqual({
      id: 'my-demo',
      title: 'My Demo',
    });
    expect(parseDemoSidecar('my-demo', JSON.stringify({ id: 'other', title: '  ' }))).toEqual({
      id: 'my-demo',
      title: '',
    });
    expect(parseDemoSidecar('my-demo', null)).toBeNull();
    expect(parseDemoSidecar('my-demo', '{oops')).toBeNull();
    expect(parseDemoSidecar('my-demo', '[]')).toBeNull();
  });
});

describe('画廊筛选', () => {
  it('q 每个词都要命中，大小写不敏感', () => {
    expect(matchesGalleryFilter(card(), { q: 'neon' })).toBe(true);
    expect(matchesGalleryFilter(card(), { q: 'GLITCH card' })).toBe(true);
    expect(matchesGalleryFilter(card(), { q: 'neon missing' })).toBe(false);
  });

  it('when / mood / palette 与别名匹配，tags 全部命中', () => {
    expect(matchesGalleryFilter(card(), { when: 'title-card' })).toBe(true);
    expect(matchesGalleryFilter(card(), { when: '标题卡' })).toBe(true);
    expect(matchesGalleryFilter(card(), { when: 'nonsense' })).toBe(false);
    expect(matchesGalleryFilter(card(), { mood: 'dark' })).toBe(true);
    expect(matchesGalleryFilter(card(), { mood: 'light' })).toBe(false);
    expect(matchesGalleryFilter(card(), { palette: 'mono' })).toBe(true);
    expect(matchesGalleryFilter(card(), { palette: '黑白' })).toBe(true);
    expect(matchesGalleryFilter(card(), { palette: 'color' })).toBe(false);
    expect(matchesGalleryFilter(card(), { tags: ['glitch'] })).toBe(true);
    expect(matchesGalleryFilter(card(), { tags: ['glitch', 'typography'] })).toBe(true);
    expect(matchesGalleryFilter(card(), { tags: ['glitch', 'audio'] })).toBe(false);
    expect(
      matchesGalleryFilter(card({ tags: ['vertical-text'], mood: ['classical'] }), { q: '竖排' }),
    ).toBe(true);
    expect(matchesGalleryFilter(card({ mood: ['classical'] }), { mood: '古典' })).toBe(true);
  });

  it('空筛选全通过', () => {
    expect(matchesGalleryFilter(card(), {})).toBe(true);
  });
});
