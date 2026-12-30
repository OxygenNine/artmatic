import { describe, expect, it } from 'vitest';
import { createExportOutput, sanitizeExportRelPath } from '../../src/plugins/export-output';
import { memoryRoot, readTextIfExists, resolveDir } from '../../src/project/fs';
import { unzipSync } from 'fflate';
import type { SaveStream } from '../../src/platform/types';

function mockStream(name: string): { stream: SaveStream; bytes(): Uint8Array; closed(): boolean; aborted(): boolean } {
  const chunks: Uint8Array[] = [];
  let closed = false;
  let aborted = false;
  const stream: SaveStream = {
    name,
    writable: new WritableStream(),
    async write(data) {
      chunks.push(data.slice());
    },
    async close() {
      closed = true;
    },
    async abort() {
      aborted = true;
    },
  };
  return {
    stream,
    bytes() {
      const total = chunks.reduce((s, c) => s + c.byteLength, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    },
    closed: () => closed,
    aborted: () => aborted,
  };
}

describe('sanitizeExportRelPath', () => {
  it('拒绝路径穿越、绝对路径、盘符、空串与空字节', () => {
    expect(() => sanitizeExportRelPath('../secret.txt')).toThrow();
    expect(() => sanitizeExportRelPath('a/../../b')).toThrow();
    expect(() => sanitizeExportRelPath('/etc/passwd')).toThrow();
    expect(() => sanitizeExportRelPath('C:\\Windows\\system32')).toThrow();
    expect(() => sanitizeExportRelPath('')).toThrow();
    expect(() => sanitizeExportRelPath('a\0b')).toThrow();
    expect(sanitizeExportRelPath('sb\\bg/frame_001.png')).toEqual(['sb', 'bg', 'frame_001.png']);
  });
});

describe('createExportOutput', () => {
  it('zip 模式流式打包并拒绝模式不匹配调用', async () => {
    const ms = mockStream('out.zip');
    const ac = new AbortController();
    const prep = createExportOutput({ mode: 'zip', signal: ac.signal, stream: ms.stream });

    await expect(prep.output.writeFile('a.txt', 'hello')).rejects.toThrow(/mismatch/);

    async function* entries() {
      yield { path: 'data.osb', data: '[Events]\n' };
      yield { path: 'sb/a.txt', data: new TextEncoder().encode('ok') };
    }
    await prep.output.writeZip('out.zip', entries());
    expect(ms.closed()).toBe(true);

    const unzipped = unzipSync(ms.bytes());
    expect(new TextDecoder().decode(unzipped['data.osb'])).toBe('[Events]\n');
    expect(new TextDecoder().decode(unzipped['sb/a.txt'])).toBe('ok');
  });

  it('directory 模式原子写子目录并拒绝 .. 路径', async () => {
    const dir = memoryRoot();
    const ac = new AbortController();
    const prep = createExportOutput({ mode: 'directory', signal: ac.signal, dir });

    await expect(
      prep.output.writeDirectory([{ path: '../escape.txt', data: 'bad' }]),
    ).rejects.toThrow();

    await prep.output.writeDirectory([
      { path: 'song.osb', data: 'hello' },
      { path: 'sb/pixel.png', data: new Uint8Array([1, 2, 3]) },
    ]);
    expect(await readTextIfExists(dir, 'song.osb')).toBe('hello');
    const sb = await resolveDir(dir, ['sb'], false);
    const fh = await sb.openFile('pixel.png', { create: false });
    expect([...(await (await fh.get()).readBytes())]).toEqual([1, 2, 3]);
  });
});
