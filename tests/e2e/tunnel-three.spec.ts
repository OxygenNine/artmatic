/**
 * tunnel-three.spec.ts — 3D 隧道（three 版）与**自渲染接管口**。
 *
 * 守两件会静默失效的事：
 *
 * 1. **`render(renderer)` 接管口**。宿主若不调它，片段在 `update()` 里自建的
 *    RenderTarget 后处理链会被随后的 `renderer.render(scene, camera)` 覆盖 ——
 *    画面是「后处理没生效」，不报错。宿主若不还原 `renderTarget`，同屏其它
 *    three 片段会画进上一帧的目标，表现为「某一块变黑」。
 * 2. **确定性**。three 被根 AGENTS 豁免，但这个生成器的所有动画都从 `t` 闭式
 *    算出（相机是 `mod(t * speed, L)`，纹理是 seed 的纯函数）。用户会拿它做
 *    正式镜头，同一 `t` 两渲必须逐像素相同。
 *
 * 断言沿用 `tests/e2e/AGENTS.md`：数颜色、给宽阈值，不逐点比色。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

interface Api {
  store: {
    addTrack: (kind: 'visual', name?: string) => string;
    addClip: (trackId: string, clip: unknown) => void;
    commit: (label: string, fn: (p: { tracks: { id: string; enabled: boolean }[] }) => void) => void;
  };
  renderer: { onSeek: () => void };
  renderFrame: (t: number) => void;
  readPixels: () => { data: number[]; w: number; h: number };
}

/** 自渲染片段：在 `render()` 里把 renderTarget 弄脏再自己还原，最后画绿屏。 */
const SELF_RENDER = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  scene.add(new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
  ));
  const rt = new THREE.WebGLRenderTarget(8, 8);
  return {
    scene, camera,
    render(r) {
      r.setRenderTarget(rt);
      r.setClearColor(0x102030, 1);
      r.clear();
      r.setRenderTarget(null);
      r.render(scene, camera);
    },
  };
}
`;

/** 对照组：普通片段，自渲染那条之后必须照常出图（状态没被留脏）。 */
const PLAIN_RED = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  scene.add(new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ color: 0xff0000 }),
  ));
  return { scene, camera };
}
`;

/** 换一条 only 轨：关掉全部，只留新加的那条。 */
async function onlySource(page: Page, source: unknown, id: string): Promise<void> {
  await page.evaluate(
    ({ source, id }) => {
      const A = (window as never as { __artmatic: Api }).__artmatic;
      A.store.commit('e2e: 清空舞台', (p) => {
        for (const t of p.tracks) t.enabled = false;
      });
      const track = A.store.addTrack('visual');
      A.store.addClip(track, {
        kind: 'source',
        id,
        label: id,
        start: 0,
        end: 8,
        fadeSec: 0,
        curves: {},
        transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
        fit: 'cover',
        blend: 'normal',
        opacity: 1,
        source,
      });
      A.store.commit('e2e: 启用舞台', (p) => {
        for (const t of p.tracks) t.enabled = t.id === track;
      });
      A.renderer.onSeek();
    },
    { source, id },
  );
}

interface Stats {
  /** 非零像素占比。 */
  lit: number;
  /** 量化后的不同颜色数 —— 单色画面约等于 1。 */
  distinct: number;
  /** 中心 20% 区域的平均色。 */
  center: [number, number, number];
}

function sample(page: Page, t: number): Promise<Stats> {
  return page.evaluate((t) => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    A.renderFrame(t);
    const { data, w, h } = A.readPixels();
    const seen = new Set<number>();
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      if (r | g | b) lit += 1;
      seen.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
    }
    const x0 = Math.floor(w * 0.4);
    const x1 = Math.max(x0 + 1, Math.floor(w * 0.6));
    const y0 = Math.floor(h * 0.4);
    const y1 = Math.max(y0 + 1, Math.floor(h * 0.6));
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        r += data[i]!;
        g += data[i + 1]!;
        b += data[i + 2]!;
        n++;
      }
    }
    return {
      lit: lit / Math.max(1, w * h),
      distinct: seen.size,
      center: n ? [r / n, g / n, b / n] : [0, 0, 0],
    };
  }, t);
}

/**
 * three 的 `import('three')` 是懒的：第一帧一定缺席，轮询到真的出图。
 *
 * `minDistinct` 是给「纯色画面」用的：自渲染那一组画的是满屏绿，颜色数就是 1，
 * 用默认门槛会永远等下去。10 秒的上限是给冷缓存下的 750 KB 分块 + 着色器编译
 * 留的余量 —— 3 秒实测不够。
 */
async function waitForPicture(page: Page, t: number, minDistinct = 8): Promise<Stats> {
  let last: Stats | null = null;
  for (let i = 0; i < 200; i++) {
    last = await sample(page, t);
    if (last.lit > 0.2 && last.distinct >= minDistinct) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`画面一直没长出来：${JSON.stringify(last)}`);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
});

test('自渲染接管口：render(renderer) 被调用，而且不把状态留脏给下一个片段', async ({ page }) => {
  await onlySource(page, { type: 'three', code: SELF_RENDER }, 'e2e-self');
  const self = await waitForPicture(page, 0.2, 1);
  expect(self.center[1], '自渲染片段应当画出绿屏').toBeGreaterThan(180);
  expect(self.center[0]).toBeLessThan(80);

  // 换一条普通片段：如果 renderTarget / clearColor 没还原，这条会变暗或变绿。
  await onlySource(page, { type: 'three', code: PLAIN_RED }, 'e2e-plain');
  const plain = await waitForPicture(page, 0.2, 1);
  expect(plain.center[0], '普通片段应当画出纯红，说明渲染器状态已还原').toBeGreaterThan(180);
  expect(plain.center[2]).toBeLessThan(90);
});

test('隧道：出图、有纵深（不是一块单色），且同一 t 两渲逐像素相同', async ({ page }) => {
  await onlySource(
    page,
    /* 关掉开槽：`openCount > 0` 时管壁会按规律 `discard`，画面本来就有大片
     * 能看穿的黑。这条用例测的是几何与光照，破口另算。 */
    { type: 'algo', generator: 'tunnel-3d-three', params: { seed: 7, openCount: 0 } },
    'e2e-tunnel',
  );
  const shot = await waitForPicture(page, 2.4);
  expect(shot.lit, '整屏应当被画面覆盖').toBeGreaterThan(0.8);
  expect(shot.distinct, '单一渐变会被判成廉价；这里要求画面有层次').toBeGreaterThan(48);

  const diff = await page.evaluate(() => {
    const A = (window as never as { __artmatic: Api }).__artmatic;
    const shotAt = (): number[] => {
      A.renderFrame(2.4);
      return A.readPixels().data.slice();
    };
    A.renderer.onSeek();
    const a = shotAt();
    A.renderer.onSeek();
    const b = shotAt();
    let d = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
    return d;
  });
  expect(diff, '同一 t 两渲必须逐像素相同（所有动画从 t 闭式算出）').toBe(0);
});

test('换个种子就是另一条隧道', async ({ page }) => {
  await onlySource(
    page,
    { type: 'algo', generator: 'tunnel-3d-three', params: { seed: 11, openCount: 0 } },
    'e2e-a',
  );
  const a = await waitForPicture(page, 3.2);

  await onlySource(
    page,
    { type: 'algo', generator: 'tunnel-3d-three', params: { seed: 4242, openCount: 0 } },
    'e2e-b',
  );
  const b = await waitForPicture(page, 3.2);

  const delta =
    Math.abs(a.center[0] - b.center[0]) +
    Math.abs(a.center[1] - b.center[1]) +
    Math.abs(a.center[2] - b.center[2]);
  expect(delta, '两个种子渲出了同一张画面 —— 种子没接上').toBeGreaterThan(12);
});

test('一键随机：只动参数表声明过的项，seed 与质量档不参与', async ({ page }) => {
  await onlySource(
    page,
    { type: 'algo', generator: 'tunnel-3d-three', params: {} },
    'e2e-rnd',
  );

  const out = await page.evaluate(async () => {
    const A = (window as never as {
      __artmatic: {
        control: {
          randomizeSourceParams: (
            id: string,
          ) => Promise<{ ok: boolean; data?: { values: Record<string, number | string> } }>;
        };
      };
    }).__artmatic;
    const res = await A.control.randomizeSourceParams('e2e-rnd');
    return res.ok ? Object.keys(res.data?.values ?? {}) : null;
  });

  expect(out, '随机调用失败').not.toBeNull();
  const keys = out!;
  /* 一次随机会动到大部分可随机项（range / select / checkbox），但
   * `seed` 自己是随机源、`aa` 是质量档、`bg` 是底色 —— 三个都显式退出。 */
  expect(keys.length, `只改了 ${keys.length} 个键`).toBeGreaterThanOrEqual(8);
  expect(keys).not.toContain('seed');
  expect(keys).not.toContain('aa');
  expect(keys).not.toContain('bg');
  /* 颜色必须由声明驱动：没有 hsl 窗口的话 randomize 永远碰不到它们。 */
  expect(keys.includes('tint') || keys.includes('glow'), '两个颜色都没有被随机到').toBe(true);
});
