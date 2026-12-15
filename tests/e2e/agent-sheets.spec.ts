import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

/**
 * 感知层 E2E：意图总览、现场对比、参数扫掠、分层对照、字体样张。
 *
 * 这些路径一条走真 WebGL（现场拼图），一条走 2D canvas（静态缩略图 / 字体），
 * 单测守不住「真的能出图」。现场工具另外断言工程版本与项目 JSON 不变。
 */

interface SheetResult {
  ok: true;
  data: {
    png: Uint8Array;
    w: number;
    h: number;
    page: number;
    pageCount: number;
    total: number;
    mode?: 'static' | 'live';
    source?: string;
    cells: { id: string; name: string; progress?: number; missing?: boolean; family?: string }[];
  };
}
interface ErrResult {
  ok: false;
  error: { code: string; message: string; detail?: Record<string, unknown> };
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyCall = { control: Record<string, (...a: any[]) => Promise<any>> };

async function call<T = SheetResult | ErrResult>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ m, a }) => {
      const c = (window as never as { __artmatic: AnyCall }).__artmatic.control;
      return c[m]!(...a);
    },
    { m: method, a: args },
  ) as Promise<T>;
}

async function projectFingerprint(page: Page): Promise<{ version: number; json: string }> {
  return page.evaluate(() => {
    const s = (window as never as { __artmatic: { store: { version: number; project: unknown } } }).__artmatic.store;
    return { version: s.version, json: JSON.stringify(s.project) };
  });
}

test('能力清单有画面意图，静态候选总览与分页可用', async ({ page }) => {
  await boot(page);
  const caps = (await call(page, 'getCapabilities', { detail: 'ids' })) as {
    ok: true;
    data: { intents: { effects: { id: string; count: number; desc: string }[]; transitions: unknown[]; generators: unknown[] }; effects: Record<string, unknown>[] };
  };
  expect(caps.ok).toBe(true);
  const distort = caps.data.intents.effects.find((g) => g.id === 'distort');
  expect(distort?.count).toBeGreaterThan(3);
  expect(distort?.desc.length).toBeGreaterThan(4);
  expect(caps.data.effects[0]).not.toHaveProperty('category');
  expect(caps.data.effects[0]).not.toHaveProperty('tags');

  const p1 = await call<SheetResult>(page, 'variantSheet', { kind: 'effect', group: 'distort' });
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.data.png.byteLength).toBeGreaterThan(1000);
  expect(p1.data.page).toBe(1);
  expect(p1.data.cells.length).toBeGreaterThan(3);
  expect(p1.data.cells[0]!.id).toBeTruthy();
  expect(p1.data.pageCount).toBeGreaterThanOrEqual(1);

  if (p1.data.pageCount > 1) {
    const p2 = await call<SheetResult>(page, 'variantSheet', { kind: 'effect', group: 'distort', page: 2 });
    expect(p2.ok && p2.data.cells[0]!.id).not.toBe(p1.data.cells[0]!.id);
  }
  const bad = await call<ErrResult>(page, 'variantSheet', {
    kind: 'effect',
    group: 'distort',
    page: p1.data.pageCount + 1,
  });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.detail?.pageCount).toBe(p1.data.pageCount);

  const gen = await call<SheetResult>(page, 'variantSheet', { kind: 'generator', group: 'math' });
  expect(gen.ok).toBe(true);
  if (gen.ok) expect(gen.data.cells.length).toBeGreaterThan(0);
  const genLive = await call<ErrResult>(page, 'variantSheet', {
    kind: 'generator',
    group: 'math',
    target: { scope: 'frame' },
  });
  expect(genLive.ok).toBe(false);
});

test('现场特效 / 分层 / 参数扫掠不写工程', async ({ page }) => {
  await boot(page);
  const before = await projectFingerprint(page);

  const live = await call<SheetResult>(page, 'variantSheet', {
    kind: 'effect',
    group: 'tear',
    ids: ['slices', 'jitter'],
    target: { scope: 'frame', t: 1 },
    size: { w: 240, h: 135 },
  });
  expect(live.ok).toBe(true);
  if (live.ok) {
    expect(live.data.mode).toBe('live');
    expect(live.data.cells.length).toBe(2);
    expect(live.data.png.byteLength).toBeGreaterThan(1000);
  }

  const layers = await call<SheetResult>(page, 'layerSheet', { t: 1, size: { w: 200, h: 112 } });
  expect(layers.ok).toBe(true);
  if (layers.ok) {
    expect(layers.data.cells.length).toBeGreaterThanOrEqual(1);
  }

  // 新建一条特效轨 + 一个 blur 片段，再扫 radius。
  const tr = (await call(page, 'addTrack', 'visual', 'sheet-param')) as { ok: true; data: { trackId: string } };
  expect(tr.ok).toBe(true);
  const fx = (await call(page, 'addEffectClip', tr.data.trackId, {
    start: 0,
    end: 1,
    chain: [{ defId: 'blur', values: { radius: 5 } }],
  })) as { ok: true; data: { clipId: string } };
  expect(fx.ok).toBe(true);
  const afterEdit = await projectFingerprint(page);
  expect(afterEdit.version).toBeGreaterThan(before.version);

  const sweep = await call<SheetResult>(page, 'paramSweep', {
    clipId: fx.data.clipId,
    defId: 'blur',
    param: 'radius',
    values: [0, 5, 10],
    t: 0.5,
    size: { w: 240, h: 135 },
  });
  expect(sweep.ok).toBe(true);
  if (sweep.ok) {
    expect(sweep.data.cells.length).toBe(3);
    expect(sweep.data.png.byteLength).toBeGreaterThan(1000);
  }
  const afterSweep = await projectFingerprint(page);
  expect(afterSweep.version).toBe(afterEdit.version);
  expect(afterSweep.json).toBe(afterEdit.json);

  const badParam = await call<ErrResult>(page, 'paramSweep', {
    clipId: fx.data.clipId,
    param: 'nope',
    values: [1, 2],
  });
  expect(badParam.ok).toBe(false);
});

test('反馈类特效现场对比自动预热，不返回空态黑帧', async ({ page }) => {
  await boot(page);
  const stats = await page.evaluate(async () => {
    interface Res {
      ok: boolean;
      data?: { png: Uint8Array };
    }
    const C = (window as never as { __artmatic: { control: { variantSheet: (a: unknown) => Promise<Res> } } })
      .__artmatic.control;
    const out: Record<string, { ok: boolean; mean?: number; lit?: number; bytes?: number }> = {};
    for (const id of ['flow-contours', 'petri']) {
      const r = await C.variantSheet({
        kind: 'effect',
        ids: [id],
        target: { scope: 'frame', t: 1 },
        size: { w: 240, h: 135 },
      });
      if (!r.ok || !r.data) {
        out[id] = { ok: false };
        continue;
      }
      const bmp = await createImageBitmap(
        new Blob([r.data.png as unknown as BlobPart], { type: 'image/png' }),
      );
      const cv = document.createElement('canvas');
      cv.width = bmp.width;
      cv.height = bmp.height;
      const ctx = cv.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      // 排除底部烧字条，只看画面区域。
      const h = Math.floor(cv.height * 0.82);
      const d = ctx.getImageData(0, 0, cv.width, h).data;
      let sum = 0;
      let n = 0;
      let lit = 0;
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < cv.width; x += 2) {
          const i = (y * cv.width + x) * 4;
          const lum = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
          sum += lum;
          n += 1;
          if (lum > 12) lit += 1;
        }
      }
      out[id] = { ok: true, mean: sum / n, lit: lit / n, bytes: r.data.png.byteLength };
    }
    return out;
  });
  for (const id of ['flow-contours', 'petri']) {
    const st = stats[id]!;
    expect(st.ok, `${id} 渲染失败`).toBe(true);
    expect(st.mean, `${id} 预热后仍接近纯黑：${JSON.stringify(st)}`).toBeGreaterThan(5);
    expect(st.lit, `${id} 亮像素太少：${JSON.stringify(st)}`).toBeGreaterThan(0.1);
  }
});

test('转场现场对比在切点给 25/50/75% 三格', async ({ page }) => {
  await boot(page);
  const cut = await page.evaluate(() => {
    const p = (window as never as { __artmatic: { store: { project: { tracks: { kind: string; clips: { id: string; kind: string; start: number; end: number }[] }[] } } } })
      .__artmatic.store.project;
    for (const tk of p.tracks) {
      if (tk.kind !== 'visual') continue;
      const src = tk.clips.filter((c) => c.kind === 'source');
      for (let i = 0; i + 1 < src.length; i += 1) {
        if (Math.abs(src[i + 1]!.start - src[i]!.end) < 1e-3) return { clipId: src[i]!.id };
      }
    }
    return null;
  });
  expect(cut, 'demo 里应有两个相邻的源片段').not.toBeNull();
  const before = await projectFingerprint(page);
  const r = await call<SheetResult>(page, 'variantSheet', {
    kind: 'transition',
    ids: ['wipeLeft'],
    target: { scope: 'cut', clipId: cut!.clipId, side: 'out' },
    size: { w: 220, h: 124 },
  });
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.data.mode).toBe('live');
    expect(r.data.cells.length).toBe(3);
    expect(r.data.cells.map((c) => c.progress)).toEqual([0.25, 0.5, 0.75]);
    expect(r.data.png.byteLength).toBeGreaterThan(1000);
  }
  const after = await projectFingerprint(page);
  expect(after).toEqual(before);
});

test('字体样张分页、越界报页数，未知系统退回内置字体', async ({ page }) => {
  await boot(page);
  const b1 = await call<SheetResult>(page, 'fontSheet', { scope: 'builtin' });
  expect(b1.ok).toBe(true);
  if (!b1.ok) return;
  expect(b1.data.page).toBe(1);
  expect(b1.data.source).toBe('builtin');
  expect(b1.data.cells.length).toBeGreaterThan(0);
  expect(b1.data.cells[0]!.family).toBeTruthy();
  expect(b1.data.png.byteLength).toBeGreaterThan(1000);

  const bad = await call<ErrResult>(page, 'fontSheet', { scope: 'builtin', page: b1.data.pageCount + 1 });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.detail?.pageCount).toBe(b1.data.pageCount);

  const custom = await call<SheetResult>(page, 'fontSheet', { families: ['Inter'] });
  expect(custom.ok).toBe(true);
  if (custom.ok) expect(custom.data.cells[0]?.family).toBe('Inter');

  // 紧凑网格：每页 20 族，4 列 × 5 行。
  const manyFamilies = Array.from({ length: 21 }, (_, i) => `Sheet Font ${String(i + 1).padStart(2, '0')}`);
  const many = await call<SheetResult>(page, 'fontSheet', {
    families: manyFamilies,
    page: 1,
    size: { w: 1160, h: 662 },
  });
  expect(many.ok).toBe(true);
  if (many.ok) {
    expect(many.data.pageCount).toBe(2);
    expect(many.data.cells.length).toBe(20);
    expect(many.data.w).toBe(1160);
    expect(many.data.h).toBe(662);
    const next = await call<SheetResult>(page, 'fontSheet', { families: manyFamilies, page: 2 });
    expect(next.ok).toBe(true);
    if (next.ok) expect(next.data.cells.length).toBe(1);
  }
});
