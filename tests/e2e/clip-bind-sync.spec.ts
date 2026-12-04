import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

/**
 * 片段级的两处交互：
 *  1. 绑定片段的**拾取模式**（时间轴上直接点）与下拉搜索；
 *  2. 复制出来的片段「同步关键帧」（锚定到拍的关键帧按新起点平移）。
 *
 * 两条都容易「看起来生效了、实际没写对」——绑定要读到 `boundClipId`，
 * 同步要读到锚点拍号与关键帧的绝对时刻。
 */

interface Hooks {
  store: {
    project: {
      beatGrid: { bpm: number; offset: number; beatsPerBar: number };
      tracks: { name: string; kind: string; clips: any[] }[];
    };
    updateClip: (id: string, label: string, fn: (c: any) => void) => void;
  };
  appState: {
    selectedClipId: string | null;
    playT: number;
  };
  readPixels: () => { data: number[]; w: number; h: number };
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as never as { __artmatic?: unknown }).__artmatic);
  await openDemo(page);
}

function ids(page: Page): Promise<{ fx: string; typo: string; source: string }> {
  return page.evaluate(() => {
    const A = (window as never as { __artmatic: Hooks }).__artmatic;
    const out: { fx?: string; typo?: string; source?: string } = {};
    for (const t of A.store.project.tracks) {
      for (const c of t.clips) {
        if (c.kind === 'effect' && !out.fx) out.fx = c.id;
        if (c.kind === 'source' && c.source?.type === 'text' && !out.typo) out.typo = c.id;
        if (c.kind === 'source' && t.name.startsWith('V2') && !out.source) out.source = c.id;
      }
    }
    return out as { fx: string; typo: string; source: string };
  });
}

test('绑定片段：下拉可搜；拾取模式灰显可绑定片段，点一下就绑上', async ({ page }) => {
  await boot(page);
  const { fx, typo } = await ids(page);
  await page.locator(`[data-clip-id="${fx}"]`).click();

  // 搜索：只留命中的那一条（排版片段也在候选里，标签是「轨 · 标题排版」）。
  await page.getByTestId('effect-bind-target').click();
  await page.getByTestId('effect-bind-target-filter').fill('标题排版');
  await expect(page.locator('[data-testid^="effect-bind-opt-"]')).toHaveCount(1);
  await page.keyboard.press('Escape');

  // 拾取模式：可绑定的片段变灰（grayscale），hover 才恢复彩色。
  await page.getByTestId('effect-bind-pick').click();
  await expect(page.getByTestId('effect-bind-pick-hint')).toBeVisible();
  const bindable = page.locator('.clip.bindable');
  await expect.poll(() => bindable.count()).toBeGreaterThan(0);
  await expect(bindable.first()).toHaveCSS('filter', 'grayscale(1)');

  // 排版片段也是候选之一（这条曾经被怀疑不可绑定）。
  await expect(page.locator(`.clip.bindable[data-clip-id="${typo}"]`)).toHaveCount(1);

  // hover → 主题色（不再是灰的），点下去写入 boundClipId 并退出拾取。
  await bindable.first().hover();
  await expect(bindable.first()).not.toHaveCSS('filter', 'grayscale(1)');
  await bindable.first().click();
  await expect.poll(async () =>
    page.evaluate(({ fx }) => {
      const A = (window as never as { __artmatic: Hooks }).__artmatic;
      for (const t of A.store.project.tracks) for (const c of t.clips) if (c.id === fx) return c.boundClipId ?? null;
      return null;
    }, { fx }),
  ).not.toBeNull();
  await expect(page.getByTestId('effect-bind-pick-hint')).toHaveCount(0);
});

test('复制片段：同步关键帧按当前起点平移锚定到拍的关键帧', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await boot(page);
  const { source } = await ids(page);

  // 造一条锚定到拍（0 拍 = 0s）的曲线：3s / 5s 各一个关键帧。
  await page.evaluate(({ source }) => {
    const A = (window as never as { __artmatic: Hooks }).__artmatic;
    A.store.updateClip(source, 'e2e', (c) => {
      c.curves.opacity = {
        keys: [
          { t: 3, v: 0, interp: 'linear' },
          { t: 5, v: 1, interp: 'linear' },
        ],
        beatAnchor: { beat: 0 },
      };
    });
  }, { source });

  await page.locator(`[data-clip-id="${source}"]`).click();
  await page.keyboard.press('Control+c');
  await page.evaluate(() => {
    (window as never as { __artmatic: Hooks }).__artmatic.appState.playT = 30;
  });
  await page.keyboard.press('Control+v');

  // 粘贴出来的片段：起点 30s，基准 = 源起点 0s → 按钮出现。
  await expect(page.getByTestId('sync-clip-keyframes')).toBeVisible();
  const pasted = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Hooks }).__artmatic;
    const sel = A.appState.selectedClipId;
    for (const t of A.store.project.tracks) for (const c of t.clips) if (c.id === sel) {
      return { id: c.id, start: c.start, keySyncAt: c.keySyncAt, anchor: c.curves.opacity?.beatAnchor?.beat };
    }
    return null;
  });
  expect(pasted).not.toBeNull();
  expect(pasted!.start).toBeCloseTo(30, 3);
  expect(pasted!.keySyncAt).toBe(0);
  expect(pasted!.anchor).toBe(0);

  await page.getByTestId('sync-clip-keyframes').click();
  const after = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Hooks }).__artmatic;
    const sel = A.appState.selectedClipId;
    const g = A.store.project.beatGrid;
    for (const t of A.store.project.tracks) for (const c of t.clips) if (c.id === sel) {
      const cv = c.curves.opacity;
      const origin = g.offset + cv.beatAnchor.beat * (60 / g.bpm);
      return { keySyncAt: c.keySyncAt, anchor: cv.beatAnchor.beat, abs: cv.keys.map((k: { t: number }) => k.t + origin) };
    }
    return null;
  });
  expect(after!.keySyncAt).toBeCloseTo(30, 3);
  // 30s @120BPM = 第 60 拍；两个关键帧落在 33s / 35s。
  expect(after!.anchor).toBeCloseTo(60, 3);
  expect(after!.abs[0]).toBeCloseTo(33, 3);
  expect(after!.abs[1]).toBeCloseTo(35, 3);

  // 一笔撤销就回到未同步（锚点回到 0 拍）。
  await page.keyboard.press('Control+z');
  await expect.poll(async () =>
    page.evaluate(() => {
      const A = (window as never as { __artmatic: Hooks }).__artmatic;
      const sel = A.appState.selectedClipId;
      for (const t of A.store.project.tracks) for (const c of t.clips) if (c.id === sel) return c.curves.opacity?.beatAnchor?.beat;
      return null;
    }),
  ).toBe(0);
});


test('蒙版：下拉可搜；拾取模式在时间轴上接一个片段', async ({ page }) => {
  await boot(page);
  const { fx, typo } = await ids(page);
  await page.locator(`[data-clip-id="${fx}"]`).click();

  // 特效实例的蒙版行：搜索框 + 拾取按钮（每个实例一份 testid，取第一个）。
  const pick = page.locator('[data-testid="effect-mask-pick"]').first();
  await pick.scrollIntoViewIfNeeded();
  const source = page.locator('[data-testid="effect-mask-source"]').first();
  await source.click();
  await page.locator('[data-testid="effect-mask-source-filter"]').first().fill('标题排版');
  await expect(page.locator('[data-testid^="effect-mask-opt-"]')).toHaveCount(1);
  await page.keyboard.press('Escape');

  await pick.click();
  await expect(page.locator('[data-testid="effect-mask-pick-hint"]')).toBeVisible();
  // 蒙版是依赖边：同轨目标也行，排版片段也在候选里。
  await expect(page.locator(`.clip.bindable[data-clip-id="${typo}"]`)).toHaveCount(1);
  await page.locator(`.clip.bindable[data-clip-id="${typo}"]`).click();

  await expect.poll(async () =>
    page.evaluate(({ fx }) => {
      const A = (window as never as { __artmatic: Hooks }).__artmatic;
      for (const t of A.store.project.tracks) for (const c of t.clips) {
        if (c.id !== fx) continue;
        const refs = c.chain.map((i: any) => i.inputs?.mask).filter(Boolean);
        return refs.length ? refs[refs.length - 1] : null;
      }
      return null;
    }, { fx }),
  ).toMatchObject({ kind: 'clip', clipId: typo, channel: 'luma' });
  await expect(page.locator('[data-testid="effect-mask-pick-hint"]')).toHaveCount(0);
});
