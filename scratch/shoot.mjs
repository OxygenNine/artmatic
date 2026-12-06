/**
 * 自建取图循环：把工程 JSON 喂进 App 的控制平面，渲帧落盘。
 *
 * 走的是与 MCP 完全相同的那条路（window.__artmatic.control ⇒ loadScene / snapshotPng），
 * 只是省掉了把整份工程当工具参数搬运的代价。
 *
 * 用法：node scratch/shoot.mjs <project.json> <outDir> <t1,t2,t3...>
 *       node scratch/shoot.mjs <project.json> <outDir> --sheet <from> <to> <step> [cols]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const [projPath, outDir, ...rest] = process.argv.slice(2);
const project = JSON.parse(readFileSync(projPath, 'utf8'));
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => process.stderr.write(`[pageerror] ${e.message}\n`));
page.on('console', (m) => {
  if (m.type() === 'error') process.stderr.write(`[console] ${m.text()}\n`);
});
await page.goto('http://localhost:4173/');
await page.waitForFunction(() => Boolean(window.__artmatic?.control), null, { timeout: 60000 });

const loaded = await page.evaluate(async (p) => {
  const C = window.__artmatic.control;
  const made = await C.newProject({ name: 'shoot', width: 1920, height: 1080, fps: 60 });
  if (!made?.ok) return { ok: false, error: made?.error ?? { code: 'new-project', message: 'newProject failed' } };
  return C.loadScene(p);
}, project);
process.stderr.write(`[load] ${JSON.stringify(loaded?.ok ?? loaded)}\n`);
if (!loaded.ok) {
  process.stderr.write(JSON.stringify(loaded.error, null, 1));
  process.exit(1);
}
// 让排版字体与素材就绪
await page.waitForTimeout(1200);

async function shot(t, file, size, only) {
  return page.evaluate(async (a) => {
    const r = await window.__artmatic.control.snapshotPng({ t: a.t, size: a.size, only: a.only });
    if (!r.ok) return { ok: false, error: r.error };
    const u8 = r.data;
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode(...u8.subarray(i, i + CH));
    return { ok: true, b64: btoa(s), w: r.w, h: r.h };
  }, { t, size, only });
}

if (rest[0] === '--sheet') {
  const from = Number(rest[1]);
  const to = Number(rest[2]);
  const step = Number(rest[3]);
  const cols = Number(rest[4] ?? 3);
  const times = [];
  for (let t = from; t < to - 1e-6; t += step) times.push(Math.round(t * 1000) / 1000);
  const r = await page.evaluate(async (a) => {
    const out = await window.__artmatic.control.renderSequence({ from: a.from, to: a.to, step: a.step, size: a.size, cols: a.cols });
    if (!out.ok) return { ok: false, error: out.error };
    const u8 = out.data.png;
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode(...u8.subarray(i, i + CH));
    return { ok: true, b64: btoa(s), times: out.data.times, w: out.data.w, h: out.data.h };
  }, { from, to, step, cols, size: { w: 320, h: 180 } });
  if (!r.ok) {
    process.stderr.write(`[sheet] ${JSON.stringify(r.error)}\n`);
    process.exit(1);
  }
  const f = join(outDir, `sheet-${from}-${to}.png`);
  writeFileSync(f, Buffer.from(r.b64, 'base64'));
  process.stderr.write(`[sheet] ${f} ${r.w}x${r.h} cells=${r.times.length}\n`);
  await browser.close();
  process.exit(0);
}

for (const spec of rest) {
  const [tRaw, sizeRaw, onlyRaw] = spec.split('@');
  const t = Number(tRaw);
  const w = sizeRaw ? Number(sizeRaw) : 960;
  const size = { w, h: Math.round((w * 9) / 16 / 2) * 2 };
  const r = await shot(t, null, size, onlyRaw ? { trackId: onlyRaw } : undefined);
  if (!r.ok) {
    process.stderr.write(`[shot ${t}] ${JSON.stringify(r.error)}\n`);
    continue;
  }
  const tag = onlyRaw ? `-${onlyRaw.slice(0, 4)}` : '';
  const f = join(outDir, `t${String(t).replace('.', '_')}${tag}.png`);
  writeFileSync(f, Buffer.from(r.b64, 'base64'));
  process.stderr.write(`[shot] ${f}\n`);
}

await browser.close();
