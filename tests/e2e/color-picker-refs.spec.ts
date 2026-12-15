import { expect, test, type Page } from '@playwright/test';
import { buildStage, openDemo } from './_stage';

/**
 * 工程色板 / 片段私有色板 / Design Token 的回归。
 *
 * 旧版：非排版颜色参数在写入时就被解析成裸 hex（取色卡给的是 `@accent1`，
 * 而渲染路径只认 hex，坏值会画成品红）。0.4.1 起非排版颜色字段也**保留引用**，
 * 由渲染栈（`buildStack` → `core/palette.ts`）按「片段私有色板 → 工程色板」解析：
 *   1. 落库的是引用（`@accent1` / `@bg`…），换色板才会跟着重绘；
 *   2. 画面里没有品红，且有对应主题色的像素；
 *   3. 工程色板在「设置 → 当前工程」里选，色卡里不再有局部「选择配色方案」；
 *   4. 片段私有色板在检查器顶部的显式入口里选，只影响这一段。
 */

interface Api {
  store: {
    findClip: (id: string) => {
      clip: {
        palette?: string;
        source?: { params?: Record<string, unknown>; color?: string; doc?: { theme?: string } };
        chain?: { values: Record<string, unknown> }[];
      };
    } | null;
    project: {
      typographyTheme?: string;
      designTokens?: unknown;
      tracks: { clips: { source?: { type?: string; doc?: { theme?: string } } }[] }[];
    };
  };
  appState: { selectedClipId: string | null; playT: number };
  renderer: { onSeek: () => void };
  renderFrame: (t: number) => void;
  readPixels: () => { data: number[]; w: number; h: number };
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
}

/** 渲一帧后统计：品红像素数 / 接近目标色的像素数。 */
async function countColors(page: Page, target: [number, number, number]): Promise<{ magenta: number; near: number }> {
  return page.evaluate((rgb) => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    A.renderer.onSeek();
    A.renderFrame(0.5);
    const { data } = A.readPixels();
    let magenta = 0;
    let near = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      // 品红：R、B 都高而 G 极低。给量化留余量（渲染/合成不保证逐位相等）。
      if (r > 200 && b > 200 && g < 80) magenta++;
      if (Math.abs(r - rgb[0]!) < 6 && Math.abs(g - rgb[1]!) < 6 && Math.abs(b - rgb[2]!) < 6) near++;
    }
    return { magenta, near };
  }, target);
}

test('算法参数选主题色：落库是引用，画面按片段色板解析且不变品红', async ({ page }) => {
  await boot(page);
  await buildStage(page, { id: 'life', source: { type: 'algo', generator: 'game-of-life' } });
  await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    A.appState.selectedClipId = 'life';
    A.appState.playT = 0.5;
  });

  await page.getByTestId('algo-param-colorLive').click();
  await page.getByTestId('algo-param-colorLive-palette-theme-@accent1').click();

  const stored = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return A.store.findClip('life')?.clip.source?.params?.colorLive;
  });
  expect(stored, '非排版颜色字段现在也保留引用').toBe('@accent1');

  const { magenta, near } = await countColors(page, [21, 96, 130]);
  expect(magenta, '画面里出现了品红 —— 说明渲染读到的是坏颜色').toBe(0);
  expect(near, '画面里应当有该主题色的格子（否则这条用例没有覆盖面）').toBeGreaterThan(0);
});

test('设置 → 当前工程 选择配色方案：只换工程色板，已有文本片段不动；取色卡不再有局部方案入口', async ({ page }) => {
  await boot(page);
  await buildStage(page, { id: 'pic', source: { type: 'solid', color: '#ffffff' } });
  await page.evaluate(() => {
    (window as never as { __artmatic: Api }).__artmatic.appState.selectedClipId = 'pic';
  });

  // 取色卡里不应再有「选择配色方案」那颗按钮（方案归设置页 / 片段入口管）
  await page.getByTestId('clip-color').click();
  const cell = page.getByTestId('clip-color-palette-theme-@accent1');
  await expect(cell).toBeVisible();
  expect(await cell.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(21, 96, 130)');
  await expect(page.getByTestId('clip-color-palette-schemes')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 换方案之前的各文本文档（demo 自带一条标题排版）
  const docsBefore = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return A.store.project.tracks
      .flatMap((t) => t.clips)
      .filter((c) => c.source?.type === 'text')
      .map((c) => c.source?.doc?.theme);
  });
  expect(docsBefore.length, '工程里应当有文本片段（否则这条断言没有覆盖面）').toBeGreaterThan(0);

  await page.getByTestId('rail-settings').click();
  await expect(page.getByTestId('settings-pane-project')).toBeVisible();
  await page.getByTestId('settings-palette-office-2007').click();
  // 草稿阶段不落库
  expect(
    await page.evaluate(() => (window as never as { __artmatic: Api }).__artmatic.store.project.typographyTheme),
  ).toBeUndefined();
  await page.getByTestId('settings-apply').click();
  await expect(page.getByTestId('modal-settings')).toHaveCount(0);

  // 工程级默认写了；所有已存在的文本片段一个都没动
  const state = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return {
      project: A.store.project.typographyTheme,
      docs: A.store.project.tracks
        .flatMap((t) => t.clips)
        .filter((c) => c.source?.type === 'text')
        .map((c) => c.source?.doc?.theme),
    };
  });
  expect(state.project).toBe('office-2007');
  expect(state.docs).toEqual(docsBefore);

  // 取色卡现在按新的工程色板画（office-2007 的 accent1 = #4f81bd）
  await page.getByTestId('clip-color').click();
  expect(await cell.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(79, 129, 189)');
});

test('片段私有色板：显式入口只改这一段，写 @accent 的纯色片段跟着重绘', async ({ page }) => {
  await boot(page);
  await buildStage(page, { id: 'pic', source: { type: 'solid', color: '#ffffff' } });
  await page.evaluate(() => {
    (window as never as { __artmatic: Api }).__artmatic.appState.selectedClipId = 'pic';
  });

  await page.getByTestId('clip-color').click();
  await page.getByTestId('clip-color-palette-theme-@accent1').click();
  expect(
    await page.evaluate(() => (window as never as { __artmatic: Api }).__artmatic.store.findClip('pic')?.clip.source?.color),
  ).toBe('@accent1');
  expect((await countColors(page, [21, 96, 130])).near).toBeGreaterThan(0);

  // 显式入口：检查器顶部的配色方案下拉（带色带缩略图，不只是名字）
  await expect(page.locator('[data-testid="clip-palette"] .sel-sw')).toHaveCount(8);
  await page.getByTestId('clip-palette').click();
  const option = page.getByTestId('clip-palette-opt-office-2007');
  await expect(option.locator('.sel-sw')).toHaveCount(8);
  await option.click();

  const state = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return {
      project: A.store.project.typographyTheme,
      clip: A.store.findClip('pic')?.clip.palette,
      color: A.store.findClip('pic')?.clip.source?.color,
    };
  });
  expect(state.project, '片段私有色板不应改工程默认').toBeUndefined();
  expect(state.clip).toBe('office-2007');
  expect(state.color).toBe('@accent1');

  // 画面变成 office-2007 的 accent1（#4f81bd），没有品红
  const after = await countColors(page, [79, 129, 189]);
  expect(after.magenta).toBe(0);
  expect(after.near, '换片段色板后画面应当跟着换色').toBeGreaterThan(0);
});

test('特效参数与纯色片段选主题色：同样落成引用', async ({ page }) => {
  await boot(page);
  // 双色调会把整个画面压成两个颜色 —— 参数一旦是坏颜色，整幅都是品红。
  await buildStage(
    page,
    { id: 'pic', source: { type: 'solid', color: '#ffffff' } },
    { id: 'duo', defId: 'duotone', values: {} },
  );
  await page.evaluate(() => {
    (window as never as { __artmatic: Api }).__artmatic.appState.selectedClipId = 'duo';
  });

  await page.getByTestId('effect-param-shadowColor').click();
  await page.getByTestId('effect-param-shadowColor-palette-theme-@accent2').click();

  const stored = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    const clip = A.store.findClip('duo');
    return clip?.clip.chain?.[0]?.values.shadowColor;
  });
  expect(stored).toBe('@accent2');
  expect((await countColors(page, [233, 113, 50])).magenta).toBe(0);

  // 纯色片段：同一张取色卡，同一套写法。
  await page.evaluate(() => {
    (window as never as { __artmatic: Api }).__artmatic.appState.selectedClipId = 'pic';
  });
  await page.getByTestId('clip-color').click();
  await page.getByTestId('clip-color-palette-theme-@accent3').click();
  const solid = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return A.store.findClip('pic')?.clip.source?.color;
  });
  expect(solid).toBe('@accent3');
});

test('设置 → 当前工程 可改 Design Token；palette_sheet 返回色板拼图与对比度', async ({ page }) => {
  await boot(page);

  await page.getByTestId('rail-settings').click();
  const title = page.getByTestId('settings-token-title');
  await title.fill('52');
  await title.press('Tab');
  await page.getByTestId('settings-token-accent-duration').fill('0.4');
  await page.getByTestId('settings-token-accent-duration').press('Tab');
  await page.getByTestId('settings-apply').click();
  await expect(page.getByTestId('modal-settings')).toHaveCount(0);

  const tokens = await page.evaluate(() => (window as never as { __artmatic: Api }).__artmatic.store.project.designTokens);
  expect(tokens).toMatchObject({
    typeScale: { title: 52 },
    motion: { accentDuration: 0.4 },
  });

  const sheet = await page.evaluate(async () => {
    const C = (window as never as {
      __artmatic: { control: { paletteSheet: (o: unknown) => Promise<{ ok: boolean; data?: never }> } };
    }).__artmatic.control;
    const r = (await C.paletteSheet({ paletteIds: ['office', 'office-2007'] })) as {
      ok: boolean;
      data?: {
        w: number;
        h: number;
        total: number;
        cells: { id: string; roles: Record<string, string>; contrast: Record<string, number> }[];
        png: Uint8Array;
      };
    };
    return r.ok
      ? {
          w: r.data!.w,
          h: r.data!.h,
          total: r.data!.total,
          cells: r.data!.cells,
          bytes: r.data!.png.byteLength,
        }
      : null;
  });
  expect(sheet).not.toBeNull();
  expect(sheet!.cells.map((c) => c.id)).toEqual(['office', 'office-2007']);
  expect(sheet!.cells[0]!.roles.accent).toBe('#156082');
  expect(sheet!.cells[1]!.roles.accent).toBe('#4f81bd');
  expect(sheet!.cells[0]!.contrast.textOnBg).toBeGreaterThan(1);
  expect(sheet!.bytes).toBeGreaterThan(1000);
});
