/**
 * 用 Chrome 把 mp3 解成单声道 f32（22050 Hz）落盘，给地下的 vite-node 分析用。
 * Node 里没有 WebCodecs，mediabunny 只能解容器不能解压缩帧。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const MP3 = 'D:/Program Files/JiJiDown/Download/甜度爆表的魔法少女变身曲 - 1.甜度爆表的魔法少女变身曲(Av114900961658222,P1).mp3';
const OUT = 'D:/Projects/Web/artmatic/scratch/pcm.f32';
const SR = 22050;

const bytes = readFileSync(MP3);
const b64 = bytes.toString('base64');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
page.on('console', (m) => process.stderr.write(`[page] ${m.text()}\n`));
await page.goto('about:blank');

const info = await page.evaluate(async (arg) => {
  const b64 = arg.b64;
  const SR = arg.SR;
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) u8[i] = bin.charCodeAt(i);
  const ac = new OfflineAudioContext(1, 1, SR);
  const buf = await ac.decodeAudioData(u8.buffer);
  const src = buf.getChannelData(0);
  const len = Math.max(1, Math.round((buf.duration * SR) | 0));
  // 线性重采样到 SR（音质无所谓，要的是包络与谱通量）
  const mono = new Float32Array(len);
  const ratio = buf.sampleRate / SR;
  for (let i = 0; i < len; i += 1) {
    const p = i * ratio;
    const i0 = Math.floor(p);
    const f = p - i0;
    const a = src[i0] ?? 0;
    const b = src[Math.min(src.length - 1, i0 + 1)] ?? 0;
    mono[i] = a + (b - a) * f;
  }
  window.__pcm = mono;
  return { srcRate: buf.sampleRate, srcLen: src.length, len, sr: SR };
}, { b64, SR });
process.stderr.write(`[decode] ${JSON.stringify(info)}\n`);

const CHUNK = 3_000_000; // f32 个数
const parts = [];
for (let off = 0; off < info.len; off += CHUNK) {
  const b = await page.evaluate((arg) => {
    const off = arg.off;
    const n = arg.n;
    const sub = new Uint8Array(window.__pcm.buffer, off * 4, n * 4);
    let s = '';
    const B = 0x8000;
    for (let i = 0; i < sub.length; i += B) s += String.fromCharCode.apply(null, sub.subarray(i, i + B));
    return btoa(s);
  }, { off, n: Math.min(CHUNK, info.len - off) });
  parts.push(Buffer.from(b, 'base64'));
  process.stderr.write(`[chunk] ${off}\n`);
}
await browser.close();

const all = Buffer.concat(parts);
writeFileSync(OUT, all);
writeFileSync(OUT + '.json', JSON.stringify(info));
process.stderr.write(`[done] ${all.length} bytes -> ${OUT}\n`);
