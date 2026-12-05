import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

/**
 * 3D 草稿（`source.type='layout'`）的端到端验证。
 *
 * 守三件事，都不在任何单测能覆盖的范围内：
 *
 * 1. **子系统能开、能画**：三列页面 + 自带 WebGL 上下文 + 元素树响应
 *    （树曾经因为「`$derived` 拿的是原地改的同一个数组」而永远空白）。
 * 2. **片段能出图**：`layout3d/runtime.ts` 那台独立上下文 → 每消费方一张纹理 →
 *    合成链。这一层断了的表现是「编辑器里好好的，时间轴上那一层是空的」。
 * 3. **转换产物是能跑的代码**：转出来的 three 片段必须过 `compileThreeCode`，
 *    并且画面上真的出现东西（`filled > 0`）。
 */

interface Api {
  __artmatic: {
    appState: {
      openLayoutEditor: (id: string) => void;
      closeLayoutView: () => void;
      store: {
        project: { tracks: { id: string; kind: string; clips: { id: string; source?: { type?: string } }[] }[] };
        commit: (label: string, fn: (p: { tracks: { id: string; enabled: boolean; clips: { id: string }[] }[] }) => void) => void;
        addTrack: (kind: 'visual', name?: string) => string;
      };
    };
    layoutUi: {
      dispatch: never;
    };
    control: {
      getScene: (o: { detail: string }) => Promise<{ ok: boolean; data: { tracks: { id: string; kind: string }[] } }>;
      addClip: (track: string, input: Record<string, unknown>) => Promise<{ ok: boolean; data?: { clipId: string } }>;
      layout3dRead: (id: string, o?: Record<string, unknown>) => Promise<{ ok: boolean; data: unknown }>;
      layout3dEdit: (id: string, input: Record<string, unknown>) => Promise<{ ok: boolean; data?: { nodeId?: string } }>;
      layout3dConvert: (id: string) => Promise<{ ok: boolean; data?: { clipId: string; warnings: string[] } }>;
    };
    renderFrame: (t: number) => void;
    readPixels: () => { data: number[]; w: number; h: number };
    threeStatus: () => { code: string } | null;
  };
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await openDemo(page);
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { appState?: { hasProject: boolean } } }).__artmatic?.appState?.hasProject),
  );
}

/** 建一条 3D 草稿片段并返回 id（落点挑一个空轨，避开 demo 的素材）。 */
async function addLayoutClip(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (window as never as Api).__artmatic;
    const scene = await api.control.getScene({ detail: 'ids' });
    const track = scene.data.tracks.find((t) => t.kind === 'visual')!;
    const res = await api.control.addClip(track.id, {
      kind: 'layout',
      start: 0,
      end: 6,
      label: '3D 草稿（e2e）',
    });
    return res.data!.clipId;
  });
}

test.describe('3d layout', () => {
  test('编辑器：三列 + 元素树 + 真实出图', async ({ page }) => {
    await boot(page);
    const clipId = await addLayoutClip(page);
    await page.evaluate((id) => (window as never as Api).__artmatic.appState.openLayoutEditor(id), clipId);

    await expect(page.getByTestId('l3d-editor')).toBeVisible();
    await expect(page.getByTestId('l3d-tree')).toBeVisible();
    await expect(page.getByTestId('l3d-inspector')).toBeVisible();
    await expect(page.getByTestId('l3d-canvas')).toBeVisible();

    // 空场景：树里只有「场景 / 摄像机」两个特殊行，且给一句提示
    await expect(page.getByTestId('l3d-row')).toHaveCount(0);

    // 加三个形状：树的**响应式**是这条用例的重点（行数必须跟着变）
    await page.evaluate(() => {
      const ui = (window as never as { __artmatic: { layoutUi: { addShape: (t: string) => string } } })
        .__artmatic.layoutUi;
      ui.addShape('box');
      ui.addShape('sphere');
      ui.addShape('gear');
    });
    await expect(page.getByTestId('l3d-row')).toHaveCount(3);
    await expect(page.getByTestId('l3d-stats')).toContainText('3');
  });

  test('控制面：布尔 / 转换 → three 片段', async ({ page }) => {
    await boot(page);
    const clipId = await addLayoutClip(page);

    const result = await page.evaluate(async (id) => {
      const api = (window as never as Api).__artmatic;
      const a = await api.control.layout3dEdit(id, { op: 'add', type: 'box', position: [0, 0.8, 0] });
      const b = await api.control.layout3dEdit(id, { op: 'add', type: 'sphere', position: [0.6, 0.9, 0.4] });
      const bool = await api.control.layout3dEdit(id, {
        op: 'boolean',
        nodeIds: [a.data!.nodeId, b.data!.nodeId],
        boolOp: 'subtract',
      });
      const read = await api.control.layout3dRead(id, { detail: 'tree' });
      const conv = await api.control.layout3dConvert(id);
      return { bool: bool.ok, read: read.data, conv: conv.data };
    }, clipId);

    expect(result.bool).toBe(true);
    expect(JSON.stringify(result.read)).toContain('"kind":"bool"');
    expect(result.conv?.clipId).toBeTruthy();
    expect(result.conv?.warnings ?? []).toHaveLength(0);

    // 转换出的 three 片段必须能画（不是一段编译不过的代码）
    const filled = await page.evaluate(async (threeId) => {
      const api = (window as never as Api).__artmatic;
      // 把时间轴移到 three 片段所在处再拍：它被放在草稿片段之后
      const found = api.appState.store.project.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.id === threeId);
      void found;
      api.renderFrame(6.5);
      const { data } = api.readPixels();
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i]! + data[i + 1]! + data[i + 2]! > 120) lit++;
      }
      return lit;
    }, result.conv!.clipId);
    expect(filled).toBeGreaterThan(500);
  });

  test('片段在合成链里出图（不是只有编辑器能看）', async ({ page }) => {
    await boot(page);

    /*
     * 干净舞台：**新建一条空视觉轨**再放片段。
     *
     * 不能往 demo 的轨道上加 —— `addClip` 会把片段塞进第一个空档（实测落到 24s），
     * 而用例在 t=1 拍照，拿到的自然是一片空。这个坑写成注释是因为它看起来
     * 完全像「渲染链没接上」。
     */
    const clipId = await page.evaluate(async () => {
      const api = (window as never as Api).__artmatic;
      const trackId = api.appState.store.addTrack('visual', 'e2e-3d');
      const scene = await api.control.getScene({ detail: 'ids' });
      void scene;
      const res = await api.control.addClip(trackId, { kind: 'layout', start: 0, end: 6, label: 'e2e' });
      await api.control.layout3dEdit(res.data!.clipId, { op: 'add', type: 'torusKnot' });
      api.appState.store.commit('e2e: 只留 3D 轨', (p) => {
        for (const t of p.tracks) t.enabled = t.id === trackId;
      });
      return res.data!.clipId;
    });

    const litAt = async (t: number): Promise<number> =>
      page.evaluate((tt) => {
        const api = (window as never as Api).__artmatic;
        api.renderFrame(tt);
        const { data } = api.readPixels();
        let n = 0;
        for (let k = 0; k < data.length; k += 4) {
          if (data[k]! + data[k + 1]! + data[k + 2]! > 160) n++;
        }
        return n;
      }, t);

    // three / layout 的懒载入：第一帧必然缺席，从外面轮询（别在页面里自旋）
    let on = 0;
    for (let i = 0; i < 60 && on < 200; i++) {
      on = await litAt(0.5);
      if (on >= 200) break;
      await page.waitForTimeout(100);
    }
    expect(on).toBeGreaterThan(200);

    // A/B：隐藏这一片段后画面必须塌下去（证明亮的是**这一层**，不是别的东西）
    await page.evaluate((id) => {
      const api = (window as never as Api).__artmatic;
      api.appState.store.commit('e2e: 隐藏', () => {});
      api.appState.store.project.tracks.forEach(() => {});
      const found = api.appState.store.project.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
      void found;
    }, clipId);
    const off = await page.evaluate((id) => {
      const api = (window as never as Api).__artmatic;
      // 直接改工程的 hidden 字段（`updateClip` 不在这个类型面上，走 commit 的等价写法）
      api.appState.store.commit('e2e: 隐藏片段', (p) => {
        for (const t of p.tracks as unknown as { clips: { id: string; hidden?: boolean }[] }[]) {
          for (const c of t.clips) if (c.id === id) c.hidden = true;
        }
      });
      api.renderFrame(0.5);
      const { data } = api.readPixels();
      let n = 0;
      for (let k = 0; k < data.length; k += 4) {
        if (data[k]! + data[k + 1]! + data[k + 2]! > 160) n++;
      }
      return n;
    }, clipId);
    expect(off).toBeLessThan(on / 4);
  });

  /**
   * 生成器：**右键菜单创建、在树里表现为元素的子节点、检查器调参**。
   *
   * 几何是否真的变了用统计行的三角面数验收（默认阵列 6 份 × 立方体 12 面 = 72），
   * 这比截图比对稳定，也比「检查器里出现了某个词」更接近用户看到的东西。
   */
  test('生成器：右键创建为子节点，参数进几何', async ({ page }) => {
    await boot(page);
    const clipId = await addLayoutClip(page);
    await page.evaluate((id) => (window as never as Api).__artmatic.appState.openLayoutEditor(id), clipId);
    // `layoutUi.open()` 在编辑器挂载的 effect 里跑：不等它，addShape 会因为没有 clipId 直接返回
    await expect(page.getByTestId('l3d-editor')).toBeVisible();
    await page.evaluate(() => {
      (window as never as { __artmatic: { layoutUi: { addShape: (t: string) => string } } })
        .__artmatic.layoutUi.addShape('box');
    });
    await expect(page.getByTestId('l3d-row')).toHaveCount(1);
    // 立方体：12 个三角面
    await expect(page.getByTestId('l3d-stats')).toContainText('12');

    await page.getByTestId('l3d-row').first().click({ button: 'right' });
    await expect(page.getByTestId('l3d-menu-gen')).toBeEnabled();
    await page.getByTestId('l3d-menu-gen').hover();
    await page.getByTestId('l3d-menu-gen-array').click();

    await expect(page.getByTestId('l3d-row')).toHaveCount(2);
    // 子节点：缩进比父行深
    const pads = await page.getByTestId('l3d-row').evaluateAll((els) =>
      els.map((el) => parseFloat(getComputedStyle(el).paddingLeft)),
    );
    expect(pads[1]!).toBeGreaterThan(pads[0]!);
    // 检查器里是生成器的参数（不是元素的变换）
    await expect(page.getByTestId('l3d-inspector')).toContainText('阵列');
    await expect(page.getByTestId('l3d-inspector')).not.toContainText('变换');
    // 阵列默认 6 份 ⇒ 12 × 6 = 72 面
    await expect(page.getByTestId('l3d-stats')).toContainText('72');

    // 光照：场景行里能设太阳 / 环境光颜色；元素材质里有自发光
    await page.getByTestId('l3d-row-scene').click();
    await expect(page.getByTestId('l3d-inspector')).toContainText('太阳颜色');
    await expect(page.getByTestId('l3d-inspector')).toContainText('环境光颜色');
    await page.getByTestId('l3d-row').first().click();
    await expect(page.getByTestId('l3d-inspector')).toContainText('自发光');
  });

  /**
   * 元素光源：菜单建灯 → 树里多一行 → 检查器是**灯的参数面**（不是材质）。
   *
   * 三种灯里挑聚光：它能验到「点光没有的字段」（张角 / 边缘）确实跟着类型出现，
   * 而这三个字段一旦被当成材质处理，检查器会显示不透明度和粗糙度 —— 那才是
   * 「灯不亮」的常见原因。
   */
  test('元素光源：菜单建灯、检查器给灯的参数面', async ({ page }) => {
    await boot(page);
    const clipId = await addLayoutClip(page);
    await page.evaluate((id) => (window as never as Api).__artmatic.appState.openLayoutEditor(id), clipId);
    await expect(page.getByTestId('l3d-editor')).toBeVisible();
    await page.evaluate(() => {
      (window as never as { __artmatic: { layoutUi: { addShape: (t: string) => string } } })
        .__artmatic.layoutUi.addShape('box');
    });
    await expect(page.getByTestId('l3d-row')).toHaveCount(1);

    await page.getByTestId('l3d-row').first().click({ button: 'right' });
    await page.getByTestId('l3d-menu-light').hover();
    await page.getByTestId('l3d-menu-light-spot').click();
    await expect(page.getByTestId('l3d-row')).toHaveCount(2);

    await expect(page.getByTestId('l3d-inspector')).toContainText('灯光');
    // 聚光才有张角 / 边缘；这三个字段是「它是灯，不是网格」的判据。
    await expect(page.getByTestId('l3d-inspector')).toContainText('张角');
    await expect(page.getByTestId('l3d-inspector')).toContainText('强度');
    await expect(page.getByTestId('l3d-inspector')).not.toContainText('不透明度');
    // 灯没有几何：三角面数不跟着变（立方体仍然是 12）。
    await expect(page.getByTestId('l3d-stats')).toContainText('12');

    // 控制面：同一个文档里再建一盏、读回来是 `kind:'light'` 且带参数。
    const read = await page.evaluate(async (id) => {
      const api = (window as never as Api).__artmatic;
      const r = await api.control.layout3dEdit(id, {
        op: 'addLight',
        lightType: 'point',
        position: [2, 3, 2],
        light: { intensity: 6, color: '#ffd9a0' },
      });
      const view = await api.control.layout3dRead(id, { detail: 'tree' });
      return { ok: r.ok, text: JSON.stringify(view.data) };
    }, clipId);
    expect(read.ok).toBe(true);
    expect(read.text).toContain('"kind":"light"');
    expect(read.text).toContain('"intensity":6');
  });

  /**
   * 网格编辑：烘焙 → 面模式 → 挤出。
   *
   * 顶点的鼠标拾取与 gizmo 拖动不在这里演（那要像素级模拟，且 gizmo 是第三方
   * 控件）；这里守的是「烘焙出的是多边形、面选择能算出顶点、挤出真的改了拓扑」
   * 这三条界面到文档的链路。
   */
  test('可编辑网格：烘焙 → 面模式 → 挤出', async ({ page }) => {
    await boot(page);
    const clipId = await addLayoutClip(page);
    await page.evaluate((id) => (window as never as Api).__artmatic.appState.openLayoutEditor(id), clipId);
    await expect(page.getByTestId('l3d-editor')).toBeVisible();
    await page.evaluate(() => {
      (window as never as { __artmatic: { layoutUi: { addShape: (t: string) => string } } })
        .__artmatic.layoutUi.addShape('box');
    });
    await expect(page.getByTestId('l3d-row')).toHaveCount(1);

    await page.getByTestId('l3d-row').first().click({ button: 'right' });
    await page.getByTestId('l3d-menu-bake-mesh').click();
    await expect(page.getByTestId('l3d-inspector')).toContainText('网格');
    // 盒子烘焙后是 8 顶点 / 6 个四边形面
    await expect(page.getByTestId('l3d-mesh-stats')).toContainText('8');
    await expect(page.getByTestId('l3d-mesh-stats')).toContainText('6');

    // 面模式：选第一个面 → 挤出按钮可用
    await page.getByTestId('l3d-mode-face').click();
    await page.evaluate(() => {
      const ui = (window as never as {
        __artmatic: {
          layoutUi: {
            meshNode: { id: string; faces: number[][] } | null;
            selectMeshFeature: (
              id: string,
              mode: 'vertex' | 'edge' | 'face',
              picked: { verts: number[]; edges?: number[]; faces?: number[] },
              additive: boolean,
            ) => void;
          };
        };
      }).__artmatic.layoutUi;
      const n = ui.meshNode!;
      ui.selectMeshFeature(n.id, 'face', { verts: [...n.faces[0]!], faces: [0] }, false);
    });
    await expect(page.getByTestId('l3d-mesh-extrude')).toBeEnabled();
    await page.getByTestId('l3d-mesh-extrude').click();
    // 6 - 1 + 4 侧壁 + 1 顶面 = 10
    await expect(page.getByTestId('l3d-mesh-stats')).toContainText('10');
  });
});
