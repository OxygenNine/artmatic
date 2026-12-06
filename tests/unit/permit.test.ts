/**
 * permit.test.ts — 桌面壳「用户选过哪些路径」的账本。
 *
 * 桌面壳没有 E2E（要 Electron + 原生对话框），所以这一层是它唯一能被自动守住的
 * 地方。守的是三条会**静默**出错的语义：
 *
 *  1. 跨「重启」（新实例 hydrate）仍然记得 —— 漏了就是「最近工程打不开」；
 *  2. 坏数据降级成空账本，而不是抛在启动路径上；
 *  3. 文件路径有上限（一个工程的 linked 素材能上千条），裁掉的是最旧的。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_FILES, PermitBook, parsePermit, serializePermit } from '../../desktop/permit.mjs';

const dirs: string[] = [];

function tempFile(name = 'permitted-paths.json'): string {
  const dir = mkdtempSync(join(tmpdir(), 'artmatic-permit-'));
  dirs.push(dir);
  return join(dir, name);
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const io = {
  readFileSync: (p: string, enc: string) => readFileSync(p, { encoding: enc as BufferEncoding }),
  writeFileSync: (p: string, data: string) => writeFileSync(p, data),
  mkdirSync: () => {
    /* mkdtemp 已经建好了 */
  },
  dirname: (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))),
};

describe('parsePermit', () => {
  it('坏 JSON / 空串 / 缺字段都降级成空账本', () => {
    expect(parsePermit('')).toEqual({ roots: [], files: [] });
    expect(parsePermit('{oops')).toEqual({ roots: [], files: [] });
    expect(parsePermit('null')).toEqual({ roots: [], files: [] });
    expect(parsePermit('{"roots":"D:/x"}')).toEqual({ roots: [], files: [] });
    expect(parsePermit(undefined as unknown as string)).toEqual({ roots: [], files: [] });
  });

  it('去掉重复与空串（账本是集合，重复会让它无界增长）', () => {
    expect(parsePermit('{"roots":["D:/a","D:/a","",null,3],"files":["D:/b"]}')).toEqual({
      roots: ['D:/a'],
      files: ['D:/b'],
    });
  });
});

describe('serializePermit', () => {
  it('裁文件时保留最近的（后来的导入更可能还在用）', () => {
    const files = Array.from({ length: 5 }, (_, i) => `D:/f${i}.mp4`);
    const raw = JSON.parse(serializePermit({ roots: ['D:/p'], files, maxFiles: 3 }));
    expect(raw.files).toEqual(['D:/f2.mp4', 'D:/f3.mp4', 'D:/f4.mp4']);
    expect(raw.roots).toEqual(['D:/p']);
  });

  it('默认上限就是 MAX_FILES', () => {
    const files = Array.from({ length: MAX_FILES + 10 }, (_, i) => `D:/f${i}.wav`);
    const raw = JSON.parse(serializePermit({ roots: [], files }));
    expect(raw.files).toHaveLength(MAX_FILES);
    // 最后一条一定在：裁的是头部。
    expect(raw.files.at(-1)).toBe(`D:/f${MAX_FILES + 9}.wav`);
  });
});

describe('PermitBook', () => {
  it('选过的根跨「重启」还在，且只认账本里的那条', () => {
    const file = tempFile();
    const a = new PermitBook(file, io).hydrate();
    expect(a.rememberRoot('D:/projects/A')).toBe(true);
    a.save();

    // 新进程：空实例 hydrate 之后必须还记得
    const b = new PermitBook(file, io).hydrate();
    expect(b.isRoot('D:/projects/A')).toBe(true);
    expect(b.isRoot('D:/projects/B')).toBe(false);
  });

  it('同一条重复记不会反复写盘（返回 false = 没变化）', () => {
    const file = tempFile();
    const book = new PermitBook(file, io).hydrate();
    expect(book.rememberRoot('D:/x')).toBe(true);
    expect(book.rememberRoot('D:/x')).toBe(false);
    book.save();
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { roots: string[] };
    expect(raw.roots).toEqual(['D:/x']);
  });

  it('目录没了就退休（forgetRoot 持久化，下次不再放行）', () => {
    const file = tempFile();
    const a = new PermitBook(file, io).hydrate();
    a.rememberRoot('D:/gone');
    a.save();
    expect(a.forgetRoot('D:/gone')).toBe(true);
    a.save();

    const b = new PermitBook(file, io).hydrate();
    expect(b.isRoot('D:/gone')).toBe(false);
  });

  it('文件与根是两本账（一次性允许的文件不等于工程根）', () => {
    const file = tempFile();
    const book = new PermitBook(file, io).hydrate();
    book.rememberFile('D:/music/song.wav');
    book.save();

    const next = new PermitBook(file, io).hydrate();
    expect(next.isFile('D:/music/song.wav')).toBe(true);
    expect(next.isRoot('D:/music/song.wav')).toBe(false);
  });

  it('落盘失败不抛（写不进去最多是「下次重选一次」）', () => {
    const file = tempFile();
    const seen: unknown[] = [];
    const broken = new PermitBook(file, {
      ...io,
      writeFileSync: () => {
        throw new Error('EACCES');
      },
    }).hydrate();
    broken.rememberRoot('D:/x');
    expect(() => broken.save((e: unknown) => seen.push(e))).not.toThrow();
    expect(seen).toHaveLength(1);
  });
});
