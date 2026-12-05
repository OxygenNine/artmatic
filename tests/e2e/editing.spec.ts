import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as never as { __artmatic?: unknown }).__artmatic);
  await openDemo(page);
}

function trackCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { store: { project: { tracks: unknown[] } } };
    }).__artmatic;
    return A.store.project.tracks.length;
  });
}

function clipCount(page: Page, trackIndex: number): Promise<number> {
  return page.evaluate((idx) => {
    const A = (window as never as {
      __artmatic: { store: { project: { tracks: { clips: unknown[] }[] } } };
    }).__artmatic;
    return A.store.project.tracks[idx]!.clips.length;
  }, trackIndex);
}

/**
 * demo 工程的结构**从运行时读**，不写死数字。
 *
 * 这里原来是 `DEMO_TRACKS = 5` / `DEMO_CLIPS = 5`（那时 demo 是「V4+V3+V2+V1+A1」）。
 * 写死的代价在调整 demo 时兑现：明明是被测行为没变，用例先红了，
 * 而改守卫的时候很容易顺手把要守的东西一起改松。用例真正要守的是
 * 「新建的轨/片段落在数组末尾」这一条，与 demo 有几层无关。
 *
 * 约定：新视觉轨由 `addTrack` 插到**最前**（下标 0），所以「新轨」恒是第 0 行。
 */
async function demoShape(page: Page): Promise<{ tracks: number; clips: number }> {
  return page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { store: { project: { tracks: { clips: unknown[] }[] } } };
    }).__artmatic;
    const tracks = A.store.project.tracks;
    return { tracks: tracks.length, clips: tracks.reduce((n, t) => n + t.clips.length, 0) };
  });
}

/**
 * 轨道行的「新建片段」按钮已收进 ⋯ 菜单（一行 4 个小按钮区分度不够，且素材类型
 * 变多会挤爆）。菜单是一级平铺：+ 纯色片段 / + 特效片段 / + 算法片段（算法再展开
 * 一级列具体生成器）。所以测试走「开 ⋯ → 点目标项」。
 */
async function addClipViaMenu(page: Page, trackIndex: number, item: string): Promise<void> {
  await page.locator('[data-testid=track-side-row]').nth(trackIndex).getByTestId('track-menu').click();
  await page.getByTestId(item).click();
}

test('新建视觉轨与纯色片段', async ({ page }) => {
  await boot(page);
  const demo = await demoShape(page);
  expect(await trackCount(page)).toBe(demo.tracks);
  await page.getByTestId('add-visual-track').click();
  expect(await trackCount(page)).toBe(demo.tracks + 1);

  await addClipViaMenu(page, 0, 'add-solid');
  expect(await clipCount(page, 0)).toBe(1);
  await expect(page.locator('.clip')).toHaveCount(demo.clips + 1);
});


/**
 * 轨道菜单的「在上方 / 下方建立新轨道」。
 *
 * 位置**就是合成顺序**（`tracks[0]` 最前景），所以这两条不只是便利：它们是把新轨
 * 放到一个 z 关系已钉死的位置上的唯一入口 —— 页脚的加轨按钮只能给默认位置。
 */
test('轨道菜单：在指定轨的上方 / 下方建新轨', async ({ page }) => {
  await boot(page);
  const trackIds = (): Promise<string[]> =>
    page.evaluate(() => {
      const A = (window as never as {
        __artmatic: { store: { project: { tracks: { id: string }[] } } };
      }).__artmatic;
      return A.store.project.tracks.map((t) => t.id);
    });

  const before = await trackIds();
  await page.locator('[data-testid=track-side-row]').first().getByTestId('track-menu').click();
  await page.getByTestId('add-track-below').click();
  const afterBelow = await trackIds();
  const below = afterBelow.find((id) => !before.includes(id))!;
  expect(afterBelow.indexOf(below), '「下方建轨」应当落在那一行之后').toBe(1);

  await page.locator('[data-testid=track-side-row]').first().getByTestId('track-menu').click();
  await page.getByTestId('add-track-above').click();
  const afterAbove = await trackIds();
  const above = afterAbove.find((id) => !afterBelow.includes(id))!;
  expect(afterAbove.indexOf(above), '「上方建轨」应当落在那一行之前').toBe(0);
});

test('切分 + 撤销回到切分前', async ({ page }) => {
  await boot(page);
  await page.getByTestId('add-visual-track').click();
  // 新视觉轨插在最前，下标恒为 0。
  await addClipViaMenu(page, 0, 'add-solid');
  expect(await clipCount(page, 0)).toBe(1);

  // 播放头移到 0.5s（片段 0..1s 内），点「在播放头切分」
  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { appState: { seek: (t: number) => void } };
    }).__artmatic;
    A.appState.seek(0.5);
  });
  await page.getByTestId('split-at-playhead').click();
  expect(await clipCount(page, 0)).toBe(2);

  // Ctrl+Z 撤销
  await page.keyboard.press('Control+z');
  expect(await clipCount(page, 0)).toBe(1);
});

/* ---------------------------------------- 检查器取色卡（原生 input 已全量替换） */

test('检查器的纯色片段取色走取色卡：选标准色落库', async ({ page }) => {
  await boot(page);
  const demo = await demoShape(page);
  await page.getByTestId('add-visual-track').click();
  await addClipViaMenu(page, 0, 'add-solid');

  // 选中它 → 检查器自动展开，显示「颜色」字段（现在是取色卡入口）。
  // 新片段在**最上面那条轨**里，所以它是第一个 `.clip`（DOM 顺序 = 轨道顺序）。
  await page.locator('.clip').first().click();
  const field = page.getByTestId('clip-color');
  await expect(field).toBeVisible();

  // 点色块开面板 → 标准色里的纯红
  await field.click();
  await page.getByTestId('clip-color-palette-std-ff0000').click();

  expect(
    await page.evaluate(() => {
      const A = (window as never as {
        __artmatic: {
          store: {
            project: {
              tracks: {
                clips: { kind: string; source?: { type?: string; color?: string } }[];
              }[];
            };
          };
        };
      }).__artmatic;
      // 新片段在 tracks[0]：扁平化之后它是第一个。
      const clips = A.store.project.tracks.flatMap((t) => t.clips);
      return clips[0]!.source?.color;
    }),
  ).toBe('#ff0000');
});

/**
 * 波纹删除：删掉中间那段，同轨后面的片段前移补位；默认关。
 *
 * 断言分两层：按钮的**可见状态**（`aria-pressed`）与**片段的真实起点**。
 * 只断后者的话，开关没接上时「默认关」那条会碰巧通过（关着当然不动）。
 */
test('波纹删除：默认关，开着时后面的片段前移补位（一笔撤销）', async ({ page }) => {
  await boot(page);

  const trackId = await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: {
        store: {
          addTrack: (kind: 'visual', name?: string) => string;
          addClip: (trackId: string, clip: Record<string, unknown>) => void;
        };
      };
    }).__artmatic;
    const track = A.store.addTrack('visual', 'RIPPLE');
    const solid = (id: string, start: number, end: number): Record<string, unknown> => ({
      kind: 'source',
      id,
      start,
      end,
      label: id,
      fadeSec: 0,
      curves: {},
      source: { type: 'solid', color: '#3366cc' },
      blend: 'normal',
      opacity: 1,
      transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
      fit: 'stretch',
    });
    A.store.addClip(track, solid('rp-a', 0, 1));
    A.store.addClip(track, solid('rp-b', 1, 2));
    A.store.addClip(track, solid('rp-c', 3, 4));
    return track;
  });

  const starts = async (): Promise<number[]> =>
    page.evaluate((id) => {
      const A = (window as never as {
        __artmatic: { store: { track: (id: string) => { clips: { start: number }[] } | null } };
      }).__artmatic;
      return A.store.track(id)!.clips.map((c) => Number(c.start.toFixed(3)));
    }, trackId);

  const toggle = page.getByTestId('ripple-edit');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  const selectAndDelete = async (clipId: string): Promise<void> => {
    await page.locator(`[data-clip-id="${clipId}"]`).click();
    await page.keyboard.press('Delete');
  };

  // 关着：只删不挪（b 走了，c 还在 3s）
  await selectAndDelete('rp-b');
  expect(await starts()).toEqual([0, 3]);

  await page.keyboard.press('Control+z');
  expect(await starts()).toEqual([0, 1, 3]);

  // 开着：c 前移 1s 补位；按钮本身也要真的变成按下态
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await selectAndDelete('rp-b');
  expect(await starts()).toEqual([0, 2]);

  // 删除 + 补位是同一笔撤销
  await page.keyboard.press('Control+z');
  expect(await starts()).toEqual([0, 1, 3]);
});
