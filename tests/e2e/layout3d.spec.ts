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
});
