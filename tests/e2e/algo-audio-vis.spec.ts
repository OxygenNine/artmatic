import { expect, test, type Page } from '@playwright/test';
import { buildStage, gridStats, openDemo, type GridStats } from './_stage';

/**
 * 「音频可视化」生成器（`audio-vis`）的 E2E。
 *
 * 判据全部是**数据接没接上**，不是「好不好看」：
 *
 * 1. 五种样式各自画得出东西（`mean` 与背景分得开）。
 * 2. 换样式必须换图 —— `select` 派发是死的、或者某个分支写错时，几张图会一样。
 * 3. **有音频 / 没音频必须是两张图**：把音频轨的片段清空，频谱与波形两条数据
 *    同时退化成静音。`u_spectrum` 或 `u_wave` 没绑上时这条必然失败 ——
 *    那时画面与有没有音频毫无关系。
 *
 * ## 为什么必须同步播放头
 *
 * 主应用自己有一个 rAF 循环在渲 `appState.playT`。测的时候如果只调
 * `renderFrame(t)` 而不动播放头，同一个片段会在**两个不同的 t** 上被反复求值
 * （`0` 与 `t` 交替）。而频谱归一化器按 `|Δt| > 0.25 s` 判定「seek」，
 * 交替就等于每帧都重置一次 —— 高度恒为 0，画面变成一条平线。
 * 所以 `warmTo` 每帧把播放头与渲染时间一起推进。
 *
 * ## 采样点为什么是 4×4 分块
 *
 * 这几种样式都是**细线**（柱宽几十像素、线宽一两个像素），16 个点采样几乎全落在
 * 背景上，`spread` 读不出差别（实测 8~56）。分块均值才稳定：[bars] 有音频
 * 26.0 / 无音频 16.6（L1 150），[line] 13.6 / 12.2（49），[blob] 12.0 / 10.4（25），
 * [scope] 32.7 / 19.1（219）。阈值因此取实测值的一半左右。
 */

const BASE = { intRes: '480' } as const;

/** 把播放头与渲染时间一起推进到 `to`（见文件头「为什么必须同步播放头」）。 */
async function warmTo(page: Page, to: number): Promise<void> {
  await page.evaluate((end) => {
    const A = (window as never as {
      __artmatic: { appState: { playT: number }; renderFrame: (t: number) => void };
    }).__artmatic;
    for (let t = 0; t < end; t += 1 / 30) {
      A.appState.playT = t;
      A.renderFrame(t);
    }
    A.appState.playT = end;
    A.renderFrame(end);
  }, to);
}

/**
 * 搭一条只有 `audio-vis` 的舞台，从 0 播到 `t`，量那一刻的画面。
 *
 * `silent` 会把音频轨的片段清空（轨道还在，只是没有音频可读）—— 这样频谱与波形
 * 两边都退化成静音，且不会因为改工程结构而影响别的判断。
 */
async function shootVis(
  page: Page,
  params: Record<string, number | string>,
  opts: { t?: number; silent?: boolean } = {},
): Promise<GridStats> {
  const t = opts.t ?? 3;
  await page.goto('/');
  await page.waitForFunction(() => (window as never as { __artmatic?: unknown }).__artmatic);
  await openDemo(page);
  // demo 的音频是程序生成的，解码、波形与离线频谱都是异步的。
  await page.waitForTimeout(1200);
  await buildStage(page, {
    id: 'vis',
    source: { type: 'algo', generator: 'audio-vis', params },
    end: 8,
  });
  if (opts.silent) {
    await page.evaluate(() => {
      const A = (window as never as {
        __artmatic: {
          store: { commit: (label: string, fn: (p: { tracks: { kind: string; clips: unknown[] }[] }) => void) => void };
        };
      }).__artmatic;
      A.store.commit('e2e: 去掉音频', (p) => {
        for (const tr of p.tracks) if (tr.kind === 'audio') tr.clips = [];
      });
    });
  }
  await warmTo(page, t);
  return gridStats(page, t, 4, true);
}

/** 分块均值的 L1（细线图用点采样会读成噪声，见文件头）。 */
const gridL1 = (a: GridStats, b: GridStats): number =>
  a.grid.reduce((n, v, i) => n + Math.abs(v - b.grid[i]!), 0);

test('五种样式都画得出东西，而且互不相同', async ({ page }) => {
  test.setTimeout(300_000);

  const bars = await shootVis(page, { ...BASE, style: 'bars', count: 48 }, { t: 3 });
  expect(bars.mean, '频谱柱应当有内容（纯色时只有背景）').toBeGreaterThan(10);

  const line = await shootVis(page, { ...BASE, style: 'line', count: 48 }, { t: 3 });
  expect(line.mean, '包络线应当有内容').toBeGreaterThan(6);
  expect(gridL1(bars, line), '频谱柱与包络线必须是两张图').toBeGreaterThan(40);

  const ring = await shootVis(page, { ...BASE, style: 'ring', count: 72 }, { t: 3 });
  expect(ring.mean, '圆环刻度应当有内容').toBeGreaterThan(3);
  expect(gridL1(line, ring), '圆环必须是另一种构图').toBeGreaterThan(20);

  const blob = await shootVis(page, { ...BASE, style: 'blob', count: 64 }, { t: 3 });
  expect(blob.mean, '闭合轮廓应当有内容').toBeGreaterThan(6);
  expect(gridL1(ring, blob), '轮廓与圆环刻度必须是两张图').toBeGreaterThan(20);

  const scope = await shootVis(page, { ...BASE, style: 'scope', count: 3 }, { t: 3 });
  expect(scope.mean, '示波器应当有内容').toBeGreaterThan(12);
  expect(gridL1(blob, scope), '示波器读到的是波形，不是又一圈频谱').toBeGreaterThan(40);
});

test('频谱真的被读到：摘掉音频轨，四种频谱样式都必须换图', async ({ page }) => {
  test.setTimeout(300_000);

  for (const [style, min] of [
    ['bars', 60],
    ['line', 20],
    ['ring', 10],
    ['blob', 10],
  ] as const) {
    const audio = await shootVis(page, { ...BASE, style, count: 48 }, { t: 3 });
    const silent = await shootVis(page, { ...BASE, style, count: 48 }, { t: 3, silent: true });
    expect(
      gridL1(audio, silent),
      `${style}：有音频与没音频必须是两张图 —— 差值为 0 说明 u_spectrum 没绑上`,
    ).toBeGreaterThan(min);
  }
});

test('示波器读到的是波形：摘掉音频轨必须换图', async ({ page }) => {
  test.setTimeout(180_000);

  const audio = await shootVis(page, { ...BASE, style: 'scope', count: 3 }, { t: 3 });
  const silent = await shootVis(page, { ...BASE, style: 'scope', count: 3 }, { t: 3, silent: true });
  expect(
    gridL1(audio, silent),
    '波形纹理没绑上时这里会是一条静止中线，与有没有音频无关',
  ).toBeGreaterThan(60);
});
