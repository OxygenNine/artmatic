/**
 * three.spec.ts — three.js 片段（实验）真的出图了吗。
 *
 * 这条用例守的是**四件会静默失效的事**，它们各自的表现都一样：画面一块空白，
 * 没有任何报错。
 *
 * 1. **朝向**：three 渲进自己的画布，再 `texImage2D` 进主上下文。翻与不翻都
 *    能出图，翻错就是整幅上下颠倒 —— 而「上下颠倒的抽象动画」肉眼未必看得出来。
 *    所以画面故意做成上红下蓝。
 * 2. **透明底**：three 的清屏 alpha 必须是 0。写错（清成黑）的表现是这一层
 *    永远挡住下面的轨道，与「背景色设错了」长得一模一样。
 * 3. **时间**：`update(t, frame)` 的 t 必须是**片段内秒**。接错（传绝对时间、
 *    或压根不调 update）时静止画面照样正常，只有对比两个时刻才看得出。
 * 4. **控制平面那条路**：`add_clip({kind:'three'})` 要过编译检查与一次试跑，
 *    而试跑结果必须真的回到回执里（模型只信那个 `ok`）。
 *
 * 断言的形状沿用 `tests/e2e/AGENTS.md`：数颜色、给宽阈值，不逐点比色 ——
 * 预览尺寸随窗口变。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

/** three 画面上半红、下半蓝（正交相机 + 两块 2×1 平面，与画幅比例无关）。 */
const SPLIT_CODE = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const top = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 1),
    new THREE.MeshBasicMaterial({ color: 0xff0000 }),
  );
  top.position.set(0, 0.5, 0);
  const bottom = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 1),
    new THREE.MeshBasicMaterial({ color: 0x0000ff }),
  );
  bottom.position.set(0, -0.5, 0);
  scene.add(top, bottom);
  return { scene, camera };
}
`;

/** 什么都不画：整层透明，下层必须原样透出来。 */
const EMPTY_CODE = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, ctx.width / ctx.height, 0.1, 100);
  camera.position.z = 3;
  return { scene, camera };
}
`;

/** 白块在 t < 1 站左半边、t >= 1 站右半边：用来证明 t 真的进了 update。 */
const MOVING_CODE = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  quad.position.set(-0.5, 0, 0);
  scene.add(quad);
  return { scene, camera, update(t) { quad.position.x = t >= 1 ? 0.5 : -0.5; } };
}
`;

/**
 * 8 条竖白条（占一半宽度，间隔一半）。
 *
 * 存在的理由：**渲染尺寸**。three 那个画布如果停在建上下文时的 2×2，上红下蓝
 * 与左右中段都会「看起来对」（大块色域上采样之后还是那个色域），只有细条纹会
 * 糊成一片。这条用例是那条 bug 唯一抓得住的东西。
 */
const STRIPES_CODE = `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const N = 8;
  for (let i = 0; i < N; i++) {
    const bar = new THREE.Mesh(
      new THREE.PlaneGeometry(2 / N / 2, 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    bar.position.set(-1 + (i + 0.25) * (2 / N), 0, 0);
    scene.add(bar);
  }
  return { scene, camera };
}
`;

const UNDER_RED = '#ff0000';

/** 声明了参数（颜色 + 区间）并每帧应用的场景：用来证明参数真的进了渲染。 */
const PARAM_CODE = `
function params() {
  return [
    { key: 'tint', type: 'color', label: 'Tint', defaultValue: '#ff0000' },
    { key: 'shrink', type: 'range', label: 'Shrink', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  ];
}
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  scene.add(quad);
  return {
    scene, camera,
    update() {
      mat.color.set(ctx.params.tint);
      quad.scale.setScalar(1 - 0.9 * Number(ctx.params.shrink));
    },
  };
}
`;

/**
 * 满屏白块 + 一个 `scale` 参数（正交相机，缩放多少就占多少画面）。
 *
 * 曲线用例专用：色带取样要能一值定生死 —— 满屏白 → 缩到 0.1 时左右两侧全红。
 * 不用 `PARAM_CODE`：它的透视相机只让白块占中间约一半，边缘本来就是红的。
 */
const CURVE_CODE = `
function params() {
  return [{ key: 'scale', type: 'range', label: 'Scale', min: 0, max: 1, step: 0.01, defaultValue: 1 }];
}
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  quad.frustumCulled = false;
  scene.add(quad);
  return { scene, camera, update() { quad.scale.setScalar(Number(ctx.params.scale)); } };
}
`;

interface StageApi {
  store: {
    addTrack: (kind: 'visual', name?: string) => string;
    addClip: (trackId: string, clip: unknown) => void;
    commit: (label: string, fn: (p: { tracks: { id: string; enabled: boolean }[] }) => void) => void;
    project: { tracks: { id: string; clips: { id: string }[] }[] };
  };
  renderer: { onSeek: () => void };
  renderFrame: (t: number) => void;
  readPixels: () => { data: number[]; w: number; h: number };
}

/**
 * 搭舞台：底层一条纯红，上面一条 three。
 *
 * 与 `_stage.buildStage` 分开是因为那边只认 algo / solid —— 而这里要测的正是
 * 「three 这一层有没有盖住 / 透出下层」，两层的关系是断言的一部分。
 */
async function stage(page: Page, code: string): Promise<string> {
  return page.evaluate(
    ({ code, under }) => {
      const A = (window as never as { __artmatic: StageApi }).__artmatic;
      const base = {
        fadeSec: 0,
        curves: {},
        transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
        fit: 'stretch',
        blend: 'normal',
        opacity: 1,
      };
      A.store.commit('e2e: 清空舞台', (p) => {
        for (const t of p.tracks) t.enabled = false;
      });
      // three 层必须在红色底之上，所以两条轨的前后关系显式钉死（z 序见 engine/stack.ts）。
      const threeTrack = A.store.addTrack('visual');
      A.store.addClip(threeTrack, {
        ...base,
        kind: 'source',
        id: 'e2e-three',
        start: 0,
        end: 8,
        label: 'e2e-three',
        source: { type: 'three', code },
      });
      const underTrack = A.store.addTrack('visual');
      A.store.addClip(underTrack, {
        ...base,
        kind: 'source',
        id: 'e2e-under',
        start: 0,
        end: 8,
        label: 'e2e-under',
        source: { type: 'solid', color: under },
      });
      A.store.commit('e2e: 排轨', (p) => {
        const order = [threeTrack, underTrack];
        const pick = (id: string) => p.tracks.find((t) => t.id === id)!;
        const rest = p.tracks.filter((t) => !order.includes(t.id));
        p.tracks = [...order.map(pick), ...rest];
      });
      A.store.commit('e2e: 启用舞台', (p) => {
        for (const t of p.tracks) t.enabled = t.id === threeTrack || t.id === underTrack;
      });
      // 回到首页时渲染服务可能还没装过 three 片段：给一次明确的 seek，
      // 让 `Renderer.onSeek` 那条路也走一遍（three 无状态，这一步只是对齐）。
      A.renderer.onSeek();
      return threeTrack;
    },
    { code, under: UNDER_RED },
  );
}

interface Sample {
  /** 屏幕上半 20% 的平均色（按 **屏幕** 方向，已经翻过行序）。 */
  top: [number, number, number];
  /** 屏幕下半 20% 的平均色。 */
  bottom: [number, number, number];
  /** 竖直中段的左 15%..35%（按 x 比例）。 */
  left: [number, number, number];
  /** 竖直中段的右 65%..85%。 */
  right: [number, number, number];
}

/** 渲一帧并按**屏幕方向**取四块色带。`readPixels` 是自下而上的。 */
async function sample(page: Page, t: number): Promise<Sample> {
  return page.evaluate((t) => {
    const A = (window as never as { __artmatic: StageApi }).__artmatic;
    A.renderFrame(t);
    const { data, w, h } = A.readPixels();
    const band = (x0f: number, x1f: number, y0f: number, y1f: number): [number, number, number] => {
      const x0 = Math.floor(w * x0f);
      const x1 = Math.max(x0 + 1, Math.floor(w * x1f));
      const y0 = Math.floor(h * y0f);
      const y1 = Math.max(y0 + 1, Math.floor(h * y1f));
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
      return n ? [r / n, g / n, b / n] : [0, 0, 0];
    };
    return {
      // 缓冲区第 0 行是**画面底部**：bottom 取低行，top 取高行。
      bottom: band(0.4, 0.6, 0, 0.2),
      top: band(0.4, 0.6, 0.8, 1),
      left: band(0.15, 0.35, 0.4, 0.6),
      right: band(0.65, 0.85, 0.4, 0.6),
    };
  }, t);
}

/** three 的 `import('three')` 是异步的：第一帧缺席，轮询到真的出图为止。 */
async function waitForLayer(page: Page, t: number, ok: (s: Sample) => boolean, what: string): Promise<Sample> {
  let last: Sample | null = null;
  for (let i = 0; i < 60; i++) {
    last = await sample(page, t);
    if (ok(last)) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`three 层一直没有出图（${what}）：最后一次取样 ${JSON.stringify(last)}`);
}

const isRed = (c: [number, number, number]) => c[0] > 180 && c[1] < 60 && c[2] < 60;
const isBlue = (c: [number, number, number]) => c[2] > 180 && c[0] < 60 && c[1] < 60;
const isWhite = (c: [number, number, number]) => c[0] > 220 && c[1] > 220 && c[2] > 220;

/** 竖直中段、指定归一化 x 处的平均色（±1% 宽）。 */
async function colorsAt(page: Page, t: number, xs: number[]): Promise<[number, number, number][]> {
  return page.evaluate(
    ({ t, xs }) => {
      const A = (window as never as { __artmatic: StageApi }).__artmatic;
      A.renderFrame(t);
      const { data, w, h } = A.readPixels();
      return xs.map((xf) => {
        const cx = Math.min(w - 1, Math.max(0, Math.round(xf * w)));
        const half = Math.max(1, Math.round(w * 0.01));
        const y0 = Math.floor(h * 0.4);
        const y1 = Math.floor(h * 0.6);
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = Math.max(0, cx - half); x < Math.min(w, cx + half); x++) {
            const i = (y * w + x) * 4;
            r += data[i]!;
            g += data[i + 1]!;
            b += data[i + 2]!;
            n++;
          }
        }
        return [r / n, g / n, b / n] as [number, number, number];
      });
    },
    { t, xs },
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
});

test('朝向与出图：上红下蓝，说明翻转与上传都对了', async ({ page }) => {
  await stage(page, SPLIT_CODE);
  const s = await waitForLayer(page, 0.5, (v) => isRed(v.top) && isBlue(v.bottom), '上红下蓝');
  // 再渲一帧确认稳定（启动窗口内 GPU 有两个稳定态，AGENTS §1.3）。
  const again = await sample(page, 0.5);
  expect(isRed(again.top) && isBlue(again.bottom)).toBe(true);
  expect(s.top[0]).toBeGreaterThan(s.top[2]);
});

test('透明底：空场景不该挡住下层那条纯红', async ({ page }) => {
  await stage(page, EMPTY_CODE);
  /*
   * 这一层的全部像素都是 alpha 0 —— 判据是「纯红原样透出来」。
   * 清屏写成不透明黑的表现是整幅黑掉，而那种错在别的用例里看不出来
   * （上面的 SPLIT_CODE 整幅都有内容）。
   */
  const s = await waitForLayer(page, 0.5, (v) => isRed(v.top) && isRed(v.bottom), '纯红透出');
  expect(s.top[1]).toBeLessThan(40);
  expect(s.bottom[1]).toBeLessThan(40);
});

test('时间：update(t) 拿到的是片段内秒，两个时刻画面不同', async ({ page }) => {
  await stage(page, MOVING_CODE);
  // 白块 1×2 站一侧：正交相机的 x∈[-1,1] 铺满画宽，所以「左中 / 右中」就是判据。
  const early = await waitForLayer(page, 0.2, (v) => v.left[0] > 220 && v.left[1] > 220, 't=0.2 白块在左');
  expect(early.right[1]).toBeLessThan(60);
  const late = await sample(page, 1.4);
  expect(late.right[0]).toBeGreaterThan(220);
  expect(late.right[1]).toBeGreaterThan(220);
  expect(late.left[1]).toBeLessThan(60);
});

test('渲染尺寸：细条纹还是条纹，不是一片糊', async ({ page }) => {
  await stage(page, STRIPES_CODE);
  /*
   * 8 条白条各占 1/16 宽、间隔 1/16。取每条的**条心**与**缝心**共 16 个点。
   * 画布若停在 2×2（建上下文时的尺寸），这里拿到的是一串灰粉色 —— 大块色域
   * 上采样之后与「画对了」长得一样，所以只有这条用例抓得住。
   */
  const xs: number[] = [];
  for (let i = 0; i < 8; i++) xs.push((i + 0.25) / 8, (i + 0.75) / 8);
  let cols = await colorsAt(page, 0.5, xs);
  for (let i = 0; i < 30 && !cols.filter(isWhite).length; i++) {
    await page.waitForTimeout(50);
    cols = await colorsAt(page, 0.5, xs);
  }
  const barsWhite = cols.filter((_, i) => i % 2 === 0).every(isWhite);
  const gapsRed = cols.filter((_, i) => i % 2 === 1).every(isRed);
  expect({ barsWhite, gapsRed }).toEqual({ barsWhite: true, gapsRed: true });
});

test('试跑能分辨「画了但全空」：drawCalls / filled', async ({ page }) => {
  /*
   * 这一条守的是**回执的诚实度**，不是画面。
   *
   * 现实里最常见的失败不是抛异常，而是「不抛异常但什么也看不见」：场景是空的、
   * 或者材质 alpha 为 0。两种都报 `ok` 的话，模型只能靠猜，而它猜的第一件事
   * 通常是「重写场景」—— 把一段本来没错的代码改坏。
   */
  const out = await page.evaluate(async () => {
    const A = (window as never as { __artmatic: { control: Record<string, never>; store: Record<string, never> } })
      .__artmatic as never as {
      control: {
        addClip: (t: string, i: unknown) => Promise<{ ok: boolean; data?: { clipId: string } }>;
        setThreeCode: (id: string, code: string) => Promise<{ data?: { three: { drawCalls: number; filled: number } } }>;
      };
      store: {
        addTrack: (k: 'visual') => string;
        commit: (l: string, f: (p: { tracks: { enabled: boolean }[] }) => void) => void;
      };
    };
    A.store.commit('e2e: 清空', (p) => {
      for (const t of p.tracks) t.enabled = false;
    });
    const track = A.store.addTrack('visual');
    const added = await A.control.addClip(track, {
      kind: 'three',
      start: 0,
      end: 4,
      code: 'function create(THREE) { return { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() }; }',
    });
    if (!added.ok || !added.data) return null;
    const id = added.data.clipId;
    const span = (body: string) => `function create(THREE) {
      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 1;
      ${body}
      return { scene, camera };
    }`;
    const quad = (opts: string) => span(`const q = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ color: 0xff2200, ${opts} }));
      q.frustumCulled = false;
      scene.add(q);`);
    const invisible = await A.control.setThreeCode(id, quad('transparent: true, opacity: 0'));
    const visible = await A.control.setThreeCode(id, quad(''));
    return { invisible: invisible.data?.three ?? null, visible: visible.data?.three ?? null };
  });

  expect(out).not.toBeNull();
  const v = out as { invisible: { drawCalls: number; filled: number } | null; visible: { drawCalls: number; filled: number } | null };
  // 画了（有 draw call），但一个可见像素都没有。
  expect(v.invisible?.drawCalls).toBeGreaterThan(0);
  expect(v.invisible?.filled).toBe(0);
  // 同一段代码把 alpha 打开 → 整帧可见。
  expect(v.visible?.drawCalls).toBeGreaterThan(0);
  expect(v.visible?.filled ?? 0).toBeGreaterThan(0.5);
});

test('参数：代码里声明、Agent 改值、画面跟着变，检查器出控件', async ({ page }) => {
  const out = await page.evaluate(async (code) => {
    const A = (window as never as {
      __artmatic: {
        appState: { selectedClipIds: string[] };
        store: {
          addTrack: (k: 'visual') => string;
          commit: (l: string, f: (p: { tracks: { enabled: boolean }[] }) => void) => void;
          updateClip: (id: string, label: string, fn: (c: never) => void) => void;
        };
        control: {
          addClip: (t: string, i: unknown) => Promise<{ ok: boolean; data?: { clipId: string; three: { ok: boolean } } }>;
          setThreeParams: (id: string, p: Record<string, unknown>) => Promise<{
            ok: boolean;
            data?: { changed: number; params: Record<string, string | number> };
            error?: { code: string; detail?: { validIds?: string[] } };
          }>;
          getScene: () => Promise<{
            data?: { tracks: { clips: { source?: { type?: string; params?: Record<string, unknown> } }[] }[] };
          }>;
        };
        renderFrame: (t: number) => void;
        readPixels: () => { data: number[]; w: number; h: number };
      };
    }).__artmatic;

    A.store.commit('e2e: 清空', (p) => {
      for (const t of p.tracks) t.enabled = false;
    });
    const track = A.store.addTrack('visual');
    const added = await A.control.addClip(track, {
      kind: 'three',
      start: 0,
      end: 4,
      code,
      params: { tint: '#ff0000' },
    });
    if (!added.ok || !added.data) return null;
    const id = added.data.clipId;

    const center = () => {
      A.renderFrame(1);
      const { data, w, h } = A.readPixels();
      const i = ((h >> 1) * w + (w >> 1)) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!] as [number, number, number];
    };
    // 三次尝试等 three 载入 + 首次编译（每帧之间让出事件循环）
    let before: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 60; i++) {
      before = center();
      if (before[0] > 180) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    /*
     * 「暂停在同一帧上拖滑杆」必须重渲。
     *
     * 这一段刻意**一次 await 都不给**：`renderFrame` 填满缓存后，紧接着同步改
     * 参数、再渲**同一帧同一消费方** —— 只有「参数值也算缓存键」才会重渲。
     * 少了那一条的表现是滑杆像坏了一样（要动一下播放头才生效），而任何带 await
     * 的写法都会被预览循环插进来一帧、把 bug 掩盖掉。
     */
    const grab = (): [number, number, number] => {
      const { data, w, h } = A.readPixels();
      const i = ((h >> 1) * w + (w >> 1)) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!];
    };
    A.renderFrame(1);
    const sameFrameBefore = grab();
    A.store.updateClip(id, 'e2e: 改参数', (c: never) => {
      (c as { source: { params: Record<string, string> } }).source.params = { tint: '#0000ff' };
    });
    A.renderFrame(1);
    const sameFrameAfter = grab();

    const blue = await A.control.setThreeParams(id, { tint: '#0000ff' });
    let after: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 10; i++) {
      after = center();
      if (after[2] > 180) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const bad = await A.control.setThreeParams(id, { nope: 1 });
    // 读回形状：`get_scene` 里必须能原样看到刚才写进去的值（否则 Agent 无从确认）
    const scene = await A.control.getScene();
    const readBack = scene.data?.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.source?.type === 'three')?.source?.params;
    A.appState.selectedClipIds = [id];
    return { id, before, blue, after, bad, addedProbe: added.data.three, readBack, sameFrameBefore, sameFrameAfter };
  }, PARAM_CODE);

  expect(out).not.toBeNull();
  const v = out as {
    id: string;
    before: [number, number, number];
    after: [number, number, number];
    blue: { ok: boolean; data?: { changed: number; params: Record<string, string | number> } };
    bad: { ok: boolean; error?: { code: string; detail?: { validIds?: string[] } } };
    addedProbe: { ok: boolean };
    readBack?: Record<string, unknown>;
    sameFrameBefore: [number, number, number];
    sameFrameAfter: [number, number, number];
  };
  // 默认值（代码里写死的红）先出图 —— 也证明 params 的默认值通路是通的
  expect(v.before[0]).toBeGreaterThan(180);
  expect(v.blue.ok).toBe(true);
  expect(v.blue.data?.params.tint).toBe('#0000ff');
  // 改了参数，画面必须跟着变（每帧就地更新 ctx.params 的那条路）
  expect(v.after[2]).toBeGreaterThan(180);
  expect(v.after[0]).toBeLessThan(80);
  // 同一帧、同一消费方，只改了参数 → 必须重渲（否则滑杆像坏的）
  expect(v.sameFrameBefore[0]).toBeGreaterThan(180);
  expect(v.sameFrameAfter[2]).toBeGreaterThan(180);
  expect(v.sameFrameAfter[0]).toBeLessThan(80);

  // 未知键拒掉并把合法键带回去
  expect(v.bad.ok).toBe(false);
  expect(v.bad.error?.code).toBe('invalid-argument');
  expect(v.bad.error?.detail?.validIds).toEqual(['tint', 'shrink']);

  // 读回：写进去的值必须能在 get_scene 里原样看到
  expect(v.readBack?.tint).toBe('#0000ff');

  // 检查器按 params() 出控件（选中之后才渲染）
  await expect(page.getByTestId('three-param-tint')).toBeVisible();
  await expect(page.getByTestId('three-param-shrink')).toBeVisible();
});

test('曲线：three 片段的 range 参数可以打关键帧', async ({ page }) => {
  /*
   * 守的是「曲线键 = 参数键」这条接缝：值的来源从静态 `source.params` 换成
   * `resolveParam`（曲线 + 调制）之后，同一个参数在两个时刻必须给出两个画面。
   * 断了的表现极安静 —— 面板上的滑杆照常，画面只是不动。
   */
  await openDemo(page);
  await stage(page, CURVE_CODE);
  // 静态值 scale = 1：白块铺满，左右中段都是白。
  await waitForLayer(page, 0, (s) => isWhite(s.left) && isWhite(s.right), 'scale=1');

  // `set_curve` 是 Agent 与 UI 共用的写入路径（曲线键就是参数键）。
  const set = await page.evaluate(async () => {
    const A = (window as never as {
      __artmatic: {
        control: {
          setCurve: (clipId: string, param: string, curve: unknown) => Promise<{ ok: boolean; error?: unknown }>;
        };
      };
    }).__artmatic;
    return A.control.setCurve('e2e-three', 'scale', {
      keys: [
        { t: 0, v: 1, interp: 'linear' },
        { t: 2, v: 0.1, interp: 'linear' },
      ],
    });
  });
  expect(set.ok).toBe(true);

  // t=2 时缩到 0.1：左右两侧必须透出底层纯红（中心仍是白块）。
  const shrunk = await waitForLayer(page, 2, (s) => isRed(s.left) && isRed(s.right), 'scale 曲线到 0.1');
  expect(isRed(shrunk.left)).toBe(true);
  expect(isRed(shrunk.right)).toBe(true);
});

test('素材：ctx.texture 把工程图片贴上来', async ({ page }) => {
  /*
   * 这条守的是「两个 GL 上下文之间的素材通路」：three 拿不到主链那张纹理，
   * 只能拿**已解码的源**在自己的上下文里再传一份。断了的表现很安静 ——
   * 材质上没有 map，画面是一块纯色，没有任何报错。
   */
  const out = await page.evaluate(async () => {
    const A = (window as never as {
      __artmatic: {
        registerImageAsset: (id: string, blob: Blob) => Promise<void>;
        store: {
          addTrack: (k: 'visual') => string;
          addClip: (t: string, c: unknown) => void;
          commit: (l: string, f: (p: { tracks: { enabled: boolean }[] }) => void) => void;
        };
        renderFrame: (t: number) => void;
        readPixels: () => { data: number[]; w: number; h: number };
      };
    }).__artmatic;

    // 页面内造一张纯绿 PNG（不走 fixture，走真实解码链路）
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx2d = canvas.getContext('2d')!;
    ctx2d.fillStyle = '#00ff00';
    ctx2d.fillRect(0, 0, 320, 180);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob null'))), 'image/png'),
    );
    await A.registerImageAsset('e2e-three-tex', blob);

    A.store.commit('e2e: 清空', (p) => {
      for (const t of p.tracks) t.enabled = false;
    });
    const track = A.store.addTrack('visual');
    A.store.addClip(track, {
      fadeSec: 0, curves: {}, transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 }, fit: 'stretch',
      blend: 'normal', opacity: 1, kind: 'source', id: 'e2e-three-tex-clip', start: 0, end: 4,
      label: 'tex',
      source: {
        type: 'three',
        code: `
function create(THREE, ctx) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  scene.add(quad);
  let last = null;
  return { scene, camera, update() {
    const tex = ctx.texture('e2e-three-tex');
    if (tex && tex !== last) { mat.map = tex; mat.needsUpdate = true; last = tex; }
  } };
}
`,
      },
    });

    const sample = () => {
      A.renderFrame(1);
      const { data, w, h } = A.readPixels();
      const i = ((h >> 1) * w + (w >> 1)) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!] as [number, number, number];
    };
    let rgb: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 60; i++) {
      rgb = sample();
      if (rgb[1] > 180) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    return rgb;
  });

  const [r, g, b] = out as [number, number, number];
  // 解码 → 上传 → 采样这条链全通，才是「绿」。断了会是白（没 map）或黑。
  expect(g).toBeGreaterThan(180);
  expect(r).toBeLessThan(80);
  expect(b).toBeLessThan(80);
});

test('控制平面：加片段 / 改代码 / 试跑回执都说真话', async ({ page }) => {
  const out = await page.evaluate(async () => {
    const A = (window as never as {
      __artmatic: {
        store: { addTrack: (kind: 'visual') => string; commit: (l: string, f: (p: unknown) => void) => void; project: { tracks: { id: string; clips: { id: string }[] }[] } };
        control: {
          addClip: (trackId: string, input: unknown) => Promise<{ ok: boolean; data?: { clipId: string; three: { ok: boolean; error: string | null; checked: string } }; error?: { code: string; message: string } }>;
          setThreeCode: (id: string, code: string) => Promise<{ ok: boolean; data?: { three: { ok: boolean; error: string | null; checked: string }; chars: number; lines: number }; error?: { code: string; message: string } }>;
          threeStatus: (id: string) => Promise<{ ok: boolean; data?: { ok: boolean; checked: string } }>;
          getScene: (opt?: unknown) => Promise<{ ok: boolean; data?: { tracks: { clips: { source?: { type?: string; code?: string } }[] }[] } }>;
        };
      };
    }).__artmatic;

    // 舞台只留一条空轨，别让 demo 的内容干扰「画面里有没有它」的判断。
    A.store.commit('e2e: 清空', (p) => {
      for (const t of (p as { tracks: { enabled: boolean }[] }).tracks) t.enabled = false;
    });
    const track = A.store.addTrack('visual');

    const added = await A.control.addClip(track, {
      kind: 'three',
      start: 0,
      end: 4,
      code: 'function create(THREE, ctx) {\n  const scene = new THREE.Scene();\n  const camera = new THREE.PerspectiveCamera(50, ctx.width / ctx.height, 0.1, 100);\n  camera.position.z = 3;\n  return { scene, camera };\n}',
    });
    if (!added.ok || !added.data) return { step: 'add', added };
    const id = added.data.clipId;

    const bad = await A.control.setThreeCode(id, 'function create( {');
    const thrown = await A.control.setThreeCode(
      id,
      'function create(THREE, ctx) {\n  throw new Error("boom");\n}',
    );
    const good = await A.control.setThreeCode(
      id,
      'function create(THREE, ctx) {\n  const scene = new THREE.Scene();\n  const camera = new THREE.PerspectiveCamera(50, ctx.width / ctx.height, 0.1, 100);\n  camera.position.z = 3;\n  return { scene, camera };\n}',
    );
    const status = await A.control.threeStatus(id);
    const scene = await A.control.getScene();
    const code = scene.data?.tracks.flatMap((t) => t.clips).find((c) => c.source?.type === 'three')?.source?.code;

    return {
      step: 'done',
      add: added.data.three,
      bad: { ok: bad.ok, code: bad.error?.code ?? null },
      thrown: thrown.data?.three ?? null,
      good: good.data?.three ?? null,
      lines: good.data?.lines ?? 0,
      status: status.data ?? null,
      readBack: typeof code === 'string' && code.includes('PerspectiveCamera'),
    };
  });

  expect(out.step).toBe('done');
  const v = out as {
    add: { ok: boolean; checked: string };
    bad: { ok: boolean; code: string | null };
    thrown: { ok: boolean; error: string | null; checked: string } | null;
    good: { ok: boolean; checked: string } | null;
    lines: number;
    status: { ok: boolean; checked: string } | null;
    readBack: boolean;
  };
  // 加片段时就试跑过一帧（模型据此知道「这版代码能不能出图」）。
  expect(v.add).toMatchObject({ ok: true, checked: 'render' });
  // 语法错误在**写入之前**被拒，落到 `invalid-argument`。
  expect(v.bad).toEqual({ ok: false, code: 'invalid-argument' });
  // 语法过了、运行时抛：写入成功但试跑失败，错误原样回来。
  expect(v.thrown?.ok).toBe(false);
  expect(v.thrown?.error).toContain('boom');
  expect(v.thrown?.checked).toBe('render');
  expect(v.good).toMatchObject({ ok: true, checked: 'render' });
  expect(v.lines).toBeGreaterThan(3);
  expect(v.status).toMatchObject({ ok: true, checked: 'render' });
  // get_scene 把代码原样带回来（读回 → 改一行 → 写回的闭环）。
  expect(v.readBack).toBe(true);
});
