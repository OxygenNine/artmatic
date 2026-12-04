import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

/**
 * 排版：「手绘」页。
 *
 * 这里只钉几条会静默坏掉的行为：
 *  - 画的笔迹真的落成 `shape:'svg'` + `pathUnit:'px'` 的元素（不是只画了预览）；
 *  - 画笔模式**不渲染选择层** —— 选择框会吞掉 pointerdown，表现是
 *    「画到已选中元素身上突然画不动」（开发中实际踩过）；
 *  - 橡皮擦一次拖动只删手绘笔迹、且只留**一笔**撤销；
 *  - 「手绘风格」把参数化图形烘焙成路径，并保留填充。
 */

interface DocLike {
  elements: {
    id: string;
    kind: string;
    shape?: string;
    path?: string;
    pathUnit?: string;
    fill?: { kind: string };
    stroke?: { width: number; color: string } | null;
    radius?: number;
    freehand?: { brush: string };
    frame: { x: number; y: number; w: number; h: number };
  }[];
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as never as { __artmatic?: unknown }).__artmatic);
  await openDemo(page);
}

async function openEditor(page: Page): Promise<void> {
  const clipId = await page.evaluate(() => {
    const A = (window as never as { __artmatic: { store: { project: { tracks: { clips: { id: string; source?: { type?: string } }[] }[] } } } }).__artmatic;
    for (const t of A.store.project.tracks) for (const c of t.clips) if (c.source?.type === 'text') return c.id;
    return null;
  });
  expect(clipId).toBeTruthy();
  await page.locator(`[data-testid=clip][data-clip-id="${clipId}"]`).dblclick();
  await expect(page.getByTestId('typo-editor')).toBeVisible();
}

function readDoc(page: Page): Promise<DocLike> {
  return page.evaluate(() => {
    const A = (window as never as { __artmatic: { store: { project: { tracks: { clips: { id: string; source?: { type?: string; doc?: DocLike } }[] }[] } }; appState: { activeTypoClipId: string } } }).__artmatic;
    const id = A.appState.activeTypoClipId;
    for (const t of A.store.project.tracks) for (const c of t.clips) if (c.id === id) return c.source!.doc!;
    throw new Error('no doc');
  });
}

/** 在舞台上画一笔（相对舞台左上角给点）。 */
async function draw(page: Page, points: [number, number][]): Promise<void> {
  const box = (await page.getByTestId('typo-stage').boundingBox())!;
  await page.mouse.move(box.x + points[0]![0], box.y + points[0]![1]);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.up();
}

test('「手绘」页：四支笔 + 笔宽 + 颜色 + 手绘风格', async ({ page }) => {
  await boot(page);
  await openEditor(page);
  await page.locator('.r-tab', { hasText: '手绘' }).click();

  for (const id of ['pencil', 'pixel', 'highlighter', 'eraser']) {
    await expect(page.getByTestId(`typo-brush-${id}`)).toBeVisible();
  }
  await expect(page.getByTestId('typo-brush-width')).toBeVisible();
  await expect(page.getByTestId('typo-brush-color')).toBeVisible();
  await expect(page.getByTestId('typo-hand-drawn')).toBeVisible();
});

test('铅笔：一笔落成一个 px 空间的 svg 元素，且画笔模式下不出选择框', async ({ page }) => {
  await boot(page);
  await openEditor(page);
  const before = (await readDoc(page)).elements.length;

  await page.locator('.r-tab', { hasText: '手绘' }).click();
  await page.getByTestId('typo-brush-pencil').click();
  await draw(page, Array.from({ length: 24 }, (_, i) => [200 + i * 10, 160 + Math.sin(i / 3) * 40] as [number, number]));
  await expect.poll(async () => (await readDoc(page)).elements.length).toBe(before + 1);

  const el = (await readDoc(page)).elements.at(-1)!;
  expect(el.kind).toBe('shape');
  expect(el.shape).toBe('svg');
  expect(el.pathUnit).toBe('px');
  expect(el.freehand).toEqual({ brush: 'pencil' });
  expect(el.fill?.kind).toBe('none');
  expect(el.stroke?.width).toBe(4);
  expect(el.path).toBeTruthy();

  // 画完自动选中，但画笔开着时**不渲染选择层**（它会吞掉下一次 pointerdown）。
  await expect(page.getByTestId('typo-selection')).toHaveCount(0);

  // Esc 退出画笔 → 选择层回来（元素仍是选中的）。
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('typo-selection')).toBeVisible();
});

test('橡皮擦：只删手绘笔迹，一次拖动只留一笔撤销', async ({ page }) => {
  await boot(page);
  await openEditor(page);
  await page.locator('.r-tab', { hasText: '手绘' }).click();
  await page.getByTestId('typo-brush-pixel').click();
  await draw(page, Array.from({ length: 20 }, (_, i) => [220 + i * 12, 220 + Math.sin(i / 3) * 30] as [number, number]));
  await page.waitForTimeout(200);
  const strokes = (await readDoc(page)).elements.filter((e) => e.freehand);
  expect(strokes).toHaveLength(1);
  const before = (await readDoc(page)).elements.length;

  await page.getByTestId('typo-brush-eraser').click();
  // 从笔迹中间穿过去。
  await draw(page, Array.from({ length: 14 }, (_, i) => [200 + i * 12, 220] as [number, number]));
  await expect.poll(async () => (await readDoc(page)).elements.length).toBe(before - 1);
  expect((await readDoc(page)).elements.filter((e) => e.freehand)).toHaveLength(0);

  // 一笔撤销就全回来（不是每删一个元素留一条记录）。
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await readDoc(page)).elements.filter((e) => e.freehand).length).toBe(1);
});

test('手绘风格：参数化图形就地烘焙成 px 路径，填充保留', async ({ page }) => {
  await boot(page);
  await openEditor(page);

  // 插入一个矩形（图库 → 拖出尺寸）。
  await page.locator('.r-tab', { hasText: '插入' }).click();
  await page.getByTestId('typo-shape').click();
  await page.getByTestId('typo-shape-card-rect').click();
  const box = (await page.getByTestId('typo-stage').boundingBox())!;
  const countBefore = (await readDoc(page)).elements.length;
  await page.mouse.move(box.x + 200, box.y + 180);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 340, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await readDoc(page)).elements.length).toBe(countBefore + 1);
  // **取新增的那一个**：demo 里本来就有一个 rect（那条细线），按 shape 找会拿错。
  const rect = (await readDoc(page)).elements.at(-1)!;
  expect(rect.shape).toBe('rect');

  await page.locator('.r-tab', { hasText: '手绘' }).click();
  await expect(page.getByTestId('typo-hand-drawn')).toBeEnabled();
  await page.getByTestId('typo-hand-drawn').click();

  await expect.poll(async () => (await readDoc(page)).elements.find((e) => e.id === rect.id)?.shape).toBe('svg');
  const after = (await readDoc(page)).elements.find((e) => e.id === rect.id)!;
  expect(after.pathUnit).toBe('px');
  expect(after.radius).toBeUndefined();
  expect(after.path).toBeTruthy();
  expect(after.fill?.kind).toBe(rect.fill?.kind);
  // 抖动外扩 ⇒ 框比原来大一点（但中心不变）。
  expect(after.frame.w).toBeGreaterThan(rect.frame.w);
});


test('插入图形：拖曳时预览的是形状本身（不是矩形框）', async ({ page }) => {
  await boot(page);
  await openEditor(page);
  await page.locator('.r-tab', { hasText: '插入' }).click();
  await page.getByTestId('typo-shape').click();
  await page.getByTestId('typo-shape-card-star5').click();

  const box = (await page.getByTestId('typo-stage').boundingBox())!;
  await page.mouse.move(box.x + 220, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 360, { steps: 6 });
  await page.waitForTimeout(150);

  // 预览层里是一条星形路径：十段边（`L` 至少 9 个），而不是框选的矩形。
  const preview = page.locator('.brush-preview path');
  await expect(preview).toHaveCount(1);
  const d = (await preview.getAttribute('d')) ?? '';
  expect((d.match(/L/g) ?? []).length).toBeGreaterThanOrEqual(9);
  expect(await page.locator('.marquee').count()).toBe(0);

  await page.mouse.up();
  await expect(page.locator('.brush-preview path')).toHaveCount(0);
  await expect.poll(async () => (await readDoc(page)).elements.some((e) => e.shape === 'star')).toBe(true);
});
