/**
 * three-page.spec.ts — three 片段操控页。
 *
 * 守的是四条会静默失效的接缝：
 *   1. 双击 three 片段进操控页，且复用的仍是主 Preview 的 canvas（不能卸载）。
 *   2. `controls(params)` 的矩形投影到画面叠加层；拖动写 `source.params`，一手势一撤销。
 *   3. 被曲线 / 调制驱动的参数有明确标记且面板、叠加层都不可手拖。
 *   4. 没有 params() / controls() 时是空状态，不是空白面板。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

const DRAG_CODE = `
function params() {
  return [
    { key: 'x', type: 'range', label: 'X', min: 0, max: 1, step: 0.01, defaultValue: 0.2, group: 'Layout' },
    { key: 'y', type: 'range', label: 'Y', min: 0, max: 1, step: 0.01, defaultValue: 0.3, group: 'Layout' },
    { key: 'w', type: 'range', label: 'W', min: 0.1, max: 0.8, step: 0.01, defaultValue: 0.3, group: 'Layout' },
    { key: 'title', type: 'text', label: 'Title', defaultValue: 'HELLO' },
  ];
}
function controls(v) {
  return [
    {
      id: 'box',
      label: 'Box',
      rect: { x: Number(v.x), y: Number(v.y), w: Number(v.w), h: 0.2 },
      drag: { x: 'x', y: 'y', w: 'w' },
    },
  ];
}
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  scene.add(quad);
  return {
    scene, camera,
    update() {
      mat.color.set('#ff0000');
      quad.scale.setScalar(0.2 + 0.8 * Number(ctx.params.x));
    },
  };
}
`;

const LOCKED_CODE = `
function params() {
  return [
    { key: 'x', type: 'range', label: 'X', min: 0, max: 1, step: 0.01, defaultValue: 0.2 },
    { key: 'y', type: 'range', label: 'Y', min: 0, max: 1, step: 0.01, defaultValue: 0.4 },
  ];
}
function controls(v) {
  return [
    { id: 'box', label: 'Box', rect: { x: Number(v.x), y: Number(v.y), w: 0.25, h: 0.2 }, drag: { x: 'x' } },
  ];
}
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color: 0xffffff })));
  return { scene, camera };
}
`;

const EMPTY_CODE = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color: 0xffffff })));
  return { scene, camera };
}
`;

interface Api {
  appState: { playT: number; openThreeEditor: (id: string) => void };
  store: {
    addTrack: (kind: 'visual', name?: string) => string;
    addClip: (trackId: string, clip: unknown) => void;
    commit: (label: string, fn: (p: { tracks: { id: string; enabled: boolean }[] }) => void) => void;
    findClip: (id: string) => { clip: { source: { params?: Record<string, string | number> } } } | null;
  };
  renderer: { onSeek: () => void };
  control: {
    setCurve: (clipId: string, param: string, curve: unknown) => Promise<{ ok: boolean }>;
  };
}

async function setupThree(page: Page, code: string, opts: { params?: Record<string, string | number> } = {}): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
  await page.evaluate(
    ({ code, params }) => {
      const A = (window as never as { __artmatic: Api }).__artmatic;
      A.store.commit('e2e: 清空舞台', (p) => {
        for (const t of p.tracks) t.enabled = false;
      });
      const track = A.store.addTrack('visual');
      A.store.addClip(track, {
        fadeSec: 0,
        curves: {},
        transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
        fit: 'stretch',
        blend: 'normal',
        opacity: 1,
        kind: 'source',
        id: 'e2e-three-page',
        start: 1,
        end: 5,
        label: 'three-page',
        source: { type: 'three', code, ...(params ? { params } : {}) },
      });
      A.store.commit('e2e: 只启用本轨', (p) => {
        for (const t of p.tracks) t.enabled = t.id === track;
      });
      A.renderer.onSeek();
    },
    { code, params: opts.params ?? null },
  );
}

function storedParams(page: Page): Promise<Record<string, string | number>> {
  return page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return A.store.findClip('e2e-three-page')?.clip.source.params ?? {};
  });
}

async function enterPage(page: Page): Promise<void> {
  await page.locator('[data-clip-id="e2e-three-page"]').dblclick();
  await expect(page.getByTestId('three-panels')).toBeVisible();
}

test('双击 three 片段进操控页；主 Preview 常驻；Esc 回时间轴', async ({ page }) => {
  test.setTimeout(120_000);
  await setupThree(page, DRAG_CODE);
  await page.evaluate(() => {
    const c = document.querySelector('.preview canvas');
    c?.setAttribute('data-e2e-mark', 'kept');
  });

  await enterPage(page);
  await expect(page.getByTestId('project-tab-three-0')).toBeVisible();
  expect(
    await page.evaluate(() => {
      const c = document.querySelector('.preview canvas');
      return c?.getAttribute('data-e2e-mark') === 'kept' && c.isConnected;
    }),
    '操控页必须复用主 Preview canvas（卸载会丢 WebGL 上下文）',
  ).toBe(true);

  // 进入时若播放头不在片段内，落到片段起点
  expect(await page.evaluate(() => (window as never as { __artmatic: Api }).__artmatic.appState.playT)).toBeCloseTo(1, 3);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('three-panels')).toHaveCount(0);
  await expect(page.locator('[data-clip-id="e2e-three-page"]')).toBeVisible();
});

test('分组面板、text 参数、控件叠加、拖拽写参数且一手势一撤销', async ({ page }) => {
  test.setTimeout(120_000);
  await setupThree(page, DRAG_CODE);
  await enterPage(page);

  // 分组与 text 参数
  await expect(page.getByTestId('three-group-Layout')).toBeVisible();
  const title = page.getByTestId('three-param-title');
  await expect(title).toBeVisible();
  await title.fill('WORLD');
  await title.press('Enter');
  await expect.poll(async () => (await storedParams(page)).title).toBe('WORLD');

  // controls() 投影到画面叠加层
  const box = page.getByTestId('three-control-box');
  await expect(box).toBeVisible();
  const before = await box.boundingBox();
  expect(before).not.toBeNull();
  const startParams = await storedParams(page);
  const startX = Number(startParams.x ?? 0.2);
  const startY = Number(startParams.y ?? 0.3);
  const startW = Number(startParams.w ?? 0.3);

  // 拖动：x / y 都绑定；先拖 10% 宽度 + 5% 高度
  const cx = before!.x + before!.width / 2;
  const cy = before!.y + before!.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + before!.width * 2, cy + before!.height * 0.5, { steps: 6 });

  // 实时预览：松手前值已经写入
  const live = await storedParams(page);
  expect(Number(live.x)).toBeGreaterThan(startX + 0.05);
  expect(Number(live.y)).toBeGreaterThan(startY + 0.02);

  await page.mouse.up();
  const after = await storedParams(page);
  const stageW = await page.evaluate(
    () => (document.querySelector('[data-testid="three-overlay"]') as HTMLElement).getBoundingClientRect().width,
  );
  expect(Number(after.x)).toBeCloseTo(startX + (2 * before!.width) / stageW, 2);
  // 叠加框跟着参数走（rect 由 controls(v) 计算）
  const moved = await box.boundingBox();
  expect(moved!.x).toBeGreaterThan(before!.x + 5);

  // 一次 Ctrl+Z 整个手势回到起点
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Number((await storedParams(page)).x ?? 0.2)).toBeCloseTo(startX, 4);
  expect(Number((await storedParams(page)).y ?? 0.3)).toBeCloseTo(startY, 4);

  // resize 手柄：选中后出现，拖改 w
  await box.click();
  await expect(page.getByTestId('three-resize-box')).toBeVisible();
  const handle = page.getByTestId('three-resize-box');
  const hb = await handle.boundingBox();
  expect(hb).not.toBeNull();
  await page.mouse.move(hb!.x + hb!.width / 2, hb!.y + hb!.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb!.x + hb!.width / 2 + before!.width * 0.5, hb!.y + hb!.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(Number((await storedParams(page)).w)).toBeGreaterThan(startW + 0.05);
});

test('曲线驱动的参数标记自动驱动且不可手拖', async ({ page }) => {
  test.setTimeout(120_000);
  await setupThree(page, LOCKED_CODE);
  const set = await page.evaluate(async () => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    return A.control.setCurve('e2e-three-page', 'x', {
      keys: [
        { t: 0, v: 0.6, interp: 'linear' },
        { t: 4, v: 0.6, interp: 'linear' },
      ],
    });
  });
  expect(set.ok).toBe(true);
  await enterPage(page);

  await expect(page.getByTestId('three-param-driven-x')).toBeVisible();
  await expect(page.getByTestId('three-param-slider-x')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('three-control-box')).toHaveAttribute('data-driven', 'true');
  await expect(page.getByTestId('three-control-box')).toHaveAttribute('data-movable', 'false');
  // y 没被驱动，面板仍可拖
  await expect(page.getByTestId('three-param-slider-y')).not.toHaveAttribute('aria-disabled', 'true');

  const before = await storedParams(page);
  const box = page.getByTestId('three-control-box');
  const b = await box.boundingBox();
  expect(b).not.toBeNull();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2);
  await page.mouse.down();
  await page.mouse.move(b!.x + b!.width / 2 + 80, b!.y + b!.height / 2, { steps: 4 });
  await page.mouse.up();
  const after = await storedParams(page);
  expect(after.x).toBe(before.x);
});

test('空状态：没有 params / controls 时给出源码与 Agent 入口；时间轴角标区分可调项', async ({ page }) => {
  test.setTimeout(120_000);
  await setupThree(page, EMPTY_CODE);
  const mark = page.locator('[data-clip-id="e2e-three-page"] [data-testid="clip-editor-mark"]');
  await expect(mark).toHaveAttribute('data-editor', 'three');
  await expect(mark).toHaveAttribute('data-adjustable', 'false');

  await enterPage(page);
  await expect(page.getByTestId('three-empty')).toBeVisible();
  await expect(page.getByTestId('three-code')).toContainText('OrthographicCamera');
  await page.getByTestId('three-empty-agent').click();
  await expect(page.getByTestId('agent-drawer')).toBeVisible();
  await page.getByTestId('three-agent-close').click();
  await expect(page.getByTestId('three-code')).toBeVisible();
  await page.getByTestId('three-back').click();
  await expect(page.getByTestId('three-panels')).toHaveCount(0);
});

test('声明了 params 的片段角标为可调项', async ({ page }) => {
  test.setTimeout(120_000);
  await setupThree(page, DRAG_CODE);
  const mark = page.locator('[data-clip-id="e2e-three-page"] [data-testid="clip-editor-mark"]');
  await expect(mark).toHaveAttribute('data-adjustable', 'true');
});
