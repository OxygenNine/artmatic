/**
 * agent-media-import.spec.ts — `import_media` 是「音频进得来」的唯一通道。
 *
 * 这里守的是一条曾经完全不成立的能力链：
 *
 *   import_media（url）→ 素材进工程 → 落一条音频片段 → analyze_music 真能分析
 *
 * 只有全链路跑通才算数：素材登记了但没片段，`analyze_music` 仍然报 no-clip；
 * 片段落了但播放器没解码，它报「音频还没解码」。两者都是「看起来成功」的失败。
 *
 * 用 `data` 之外的本地服务（带 CORS）喂字节：`url` 这一支就是页面自己 fetch，
 * 与用户从网上拖一份音频进来走的是同一条路。
 */

import http from 'node:http';
import { expect, test } from '@playwright/test';
import { openDemo } from './_stage';

/** 4 秒、44.1 kHz、16 bit 单声道的两段音高（前 2 秒 110 Hz、后 2 秒 440 Hz）。 */
function wavBytes(seconds = 4): Buffer {
  const rate = 44100;
  const n = rate * seconds;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    const hz = i < n / 2 ? 110 : 440;
    const v = Math.sin((i / rate) * 2 * Math.PI * hz) * 0.5;
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // 单声道
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('import_media(url) 进来之后 analyze_music 真的能分析', async ({ page }) => {
  const wav = wavBytes();
  const server = http.createServer((req, res) => {
    // 页面（localhost:4173）与这个服务不同源 —— 与真实 URL 导入同一条 CORS 约束。
    res.writeHead(200, {
      'content-type': 'audio/wav',
      'content-length': String(wav.length),
      'access-control-allow-origin': '*',
    });
    res.end(wav);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  try {
    await page.goto('/');
    await page.waitForFunction(
      () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
    );
    await openDemo(page);

    const imported = await page.evaluate(async (url) => {
      const C = (window as never as { __artmatic: { control: Record<string, (a?: unknown) => Promise<unknown>> } })
        .__artmatic.control;
      return (await C.importMedia!({ url, name: 'two-tone.wav' })) as {
        ok: boolean;
        data?: { assetId: string; clipId: string | null; kind: string; durationSec: number | null; reused: boolean };
        error?: { code: string; message: string };
      };
    }, `http://127.0.0.1:${port}/two-tone.wav`);

    expect(imported.ok, JSON.stringify(imported.error)).toBe(true);
    expect(imported.data!.kind).toBe('audio');
    expect(imported.data!.clipId).toBeTruthy();
    expect(imported.data!.durationSec!).toBeCloseTo(4, 1);

    // 同内容再来一次：复用素材，不多一份字节。
    const again = await page.evaluate(async (url) => {
      const C = (window as never as { __artmatic: { control: Record<string, (a?: unknown) => Promise<unknown>> } })
        .__artmatic.control;
      return (await C.importMedia!({ url, name: 'two-tone.wav' })) as {
        ok: boolean;
        data?: { assetId: string; reused: boolean };
      };
    }, `http://127.0.0.1:${port}/two-tone.wav`);
    expect(again.data!.reused).toBe(true);
    expect(again.data!.assetId).toBe(imported.data!.assetId);

    /*
     * 真正要守的那一条：分析工具拿得到这个片段，并且**算得出地图**。
     * `analyze_music` 写 project.sections，所以这里顺带确认它落库了。
     */
    const analysis = await page.evaluate(async (clipId) => {
      const C = (window as never as { __artmatic: { control: Record<string, (a?: unknown) => Promise<unknown>> } })
        .__artmatic.control;
      return (await C.analyzeMusic!({ clipId })) as {
        ok: boolean;
        data?: { grid: { bpm: number; source: string }; source: { clipId: string } };
        error?: { code: string; message: string };
      };
    }, imported.data!.clipId!);
    expect(analysis.ok, JSON.stringify(analysis.error)).toBe(true);
    expect(analysis.data!.source.clipId).toBe(imported.data!.clipId);
    expect(analysis.data!.grid.bpm).toBeGreaterThan(20);
  } finally {
    server.close();
  }
});

test('没有来源 / 非 http(s) / 认不出的文件都是可判别错误', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
  );
  await openDemo(page);

  const call = (args: Record<string, unknown>) =>
    page.evaluate(async (a) => {
      const C = (window as never as { __artmatic: { control: Record<string, (x?: unknown) => Promise<unknown>> } })
        .__artmatic.control;
      return (await C.importMedia!(a)) as { ok: boolean; error?: { code: string } };
    }, args);

  expect((await call({})).error!.code).toBe('invalid-argument');
  expect((await call({ url: 'file:///etc/passwd' })).error!.code).toBe('invalid-argument');
  // 扩展名不认识 = 不是素材。别让它落成一条打不开的素材。
  expect((await call({ url: 'https://example.test/notes.txt', name: 'notes.txt' })).error!.code).toBe(
    'invalid-argument',
  );
});
