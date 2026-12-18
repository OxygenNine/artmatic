/**
 * demo-gallery.spec.ts — Demo 画廊页 + 自定义 Demo 的端到端验收。
 *
 * 覆盖 P2 验收：内置 demo tab 不落盘 / 关闭不询问 / 不产生草稿；
 * 另存为自定义 demo 后落盘到演示目录、刷新页面后仍能在画廊里再打开；
 * 以及 Rail 新顺序与画廊页的搜索 / 筛选交互。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

const ROOT = 'e2e-demo-library';

type W = {
  __artmatic: {
    demo: {
      useOpfsRoot(name?: string): Promise<string>;
      wipeRoot(name?: string): Promise<void>;
      resetPrefs(): Promise<void>;
      state(): { builtins: string[]; customs: string[]; hidden: string[]; rootName: string | null };
      activeProjectDemo(): { kind: string; id: string; title: string } | null;
    };
    project: {
      read(path: string): Promise<string | null>;
      list(path?: string): Promise<{ name: string; kind: string }[]>;
      wipe(name?: string): Promise<void>;
      drafts(): Promise<{ key: string; name: string; savedAt: number }[]>;
      wipeDrafts(): Promise<void>;
      draftKey(): string | null;
      autosaveNow(): Promise<void>;
    };
    store: {
      project: { name: string; tracks: unknown[]; assets: Record<string, { kind: string; name: string }> };
      commit(label: string, fn: (p: { name: string }) => void): boolean;
    };
    projects(): { name: string; dirty: boolean; active: boolean; saved: boolean; dir: string | null }[];
  };
};

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as W).__artmatic?.demo));
  await page.waitForSelector('[data-testid=rail]');
}

/** OPFS 真目录当演示根（系统目录选择器自动化驱动不了；与工程持久化 E2E 同一手法）。 */
async function freshDemoRoot(page: Page): Promise<void> {
  await page.evaluate(async (root) => {
    const A = (window as never as W).__artmatic;
    await A.demo.resetPrefs();
    await A.demo.wipeRoot(root);
    await A.project.wipeDrafts();
    await A.demo.useOpfsRoot(root);
  }, ROOT);
}

test('Rail 顺序与 Demo 画廊页：layout-dashboard 入口 / 搜索 / 筛选', async ({ page }) => {
  await boot(page);

  const railOrder = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="rail"] .rail-main > *')].map((el) => {
      if (el.classList.contains('rail-sep')) return 'sep';
      return (
        el.getAttribute('data-testid') ??
        el.querySelector('[data-testid]')?.getAttribute('data-testid') ??
        el.tagName
      );
    }),
  );
  expect(railOrder).toEqual([
    'rail-shortcuts',
    'rail-save',
    'rail-project',
    'rail-demo-gallery',
    'sep',
    'rail-media',
    'rail-modulators',
    'rail-plugins',
    'sep',
    'rail-agent',
    'rail-issues',
    'sep',
    'rail-export',
  ]);

  const galleryBtn = page.getByTestId('rail-demo-gallery');
  await expect(galleryBtn).toHaveAttribute('aria-label', 'Demo画廊');
  expect(await galleryBtn.locator('svg').count()).toBeGreaterThan(0);

  await galleryBtn.click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
  await expect(page.getByTestId('project-tab-gallery')).toBeVisible();
  await expect(page.getByTestId('demo-custom-section')).toBeVisible();
  await expect(page.getByTestId('demo-create-tile')).toBeVisible();
  await expect(page.getByTestId('demo-builtin-section')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toBeVisible();
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-type-tension-weight')).toBeVisible();

  // 搜索：中英文词都能命中（cjk / 竖排）
  await page.getByTestId('demo-search').fill('cjk');
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await page.getByTestId('demo-search').fill('竖排');
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-type-tension-weight')).toHaveCount(0);
  await page.getByTestId('demo-search').fill('');

  // 筛选：下拉是 Artmatic 自绘控件，不是原生 select
  await page.getByTestId('demo-filter-toggle').click();
  await expect(page.getByTestId('demo-filters')).toBeVisible();
  expect(await page.locator('[data-testid=demo-filters] select').count()).toBe(0);
  await page.getByTestId('demo-filter-mood').click();
  await expect(page.getByTestId('demo-filter-mood-pop')).toBeVisible();
  await page.getByTestId('demo-filter-mood-opt-classical').click();
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await page.getByTestId('demo-filter-clear').click();

  // 筛选：配色口径——黑白只命中控制变量的条目，彩色只命中 builtin-default
  await page.getByTestId('demo-filter-palette').click();
  await expect(page.getByTestId('demo-filter-palette-pop')).toBeVisible();
  await page.getByTestId('demo-filter-palette-opt-mono').click();
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await page.getByTestId('demo-filter-palette').click();
  await page.getByTestId('demo-filter-palette-opt-color').click();
  await expect(page.getByTestId('demo-card-builtin-default')).toBeVisible();
  await expect(page.getByTestId('demo-card-type-cjk')).toHaveCount(0);
  await page.getByTestId('demo-filter-clear').click();

  // 筛选：技法标签 vertical-text 只命中 type-cjk
  await page.getByTestId('demo-filter-tag-vertical-text').click();
  await expect(page.getByTestId('demo-card-type-cjk')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await page.getByTestId('demo-filter-clear').click();
  await expect(page.getByTestId('demo-card-type-tension-weight')).toBeVisible();

  // 再点 Rail 入口关掉画廊：回到无工程首页
  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  await expect(page.getByTestId('empty-state')).toBeVisible();
});

test('内置演示 tab：新开 tab、不落盘、不产生草稿、关闭不弹保存确认', async ({ page }) => {
  await boot(page);
  await openDemo(page); // 用户工程 tab 0
  await freshDemoRoot(page);

  const userBefore = await page.evaluate(() => JSON.stringify((window as never as W).__artmatic.store.project));

  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-card-builtin-default').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.demo.activeProjectDemo()?.kind === 'builtin',
  );
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  await expect(page.getByTestId('project-tab-demo-1')).toBeVisible();

  const tabs = await page.evaluate(() => (window as never as W).__artmatic.projects());
  expect(tabs).toHaveLength(2);
  expect(tabs[1]).toMatchObject({ name: 'Artmatic Demo', dir: null });
  expect(tabs[1]!.dirty).toBe(false);

  // 修改 + 触发自动保存：内置演示 tab 不落盘、也不产生草稿
  const draftCheck = await page.evaluate(async () => {
    const A = (window as never as W).__artmatic;
    A.store.commit('e2e: demo edit', (p) => {
      p.name = 'Edited Demo';
    });
    await A.project.autosaveNow();
    const key = A.project.draftKey();
    const drafts = await A.project.drafts();
    return { key, draftKeys: drafts.map((d) => d.key) };
  });
  expect(draftCheck.key).toBeTruthy();
  expect(draftCheck.draftKeys).not.toContain(draftCheck.key);

  // 关闭内置演示 tab：不弹确认、不留草稿，用户工程原封不动回到前台
  await page.getByTestId('project-tab-close-1').click();
  await expect(page.getByTestId('confirm-close-project')).toHaveCount(0);
  await expect(page.getByTestId('project-tab-1')).toHaveCount(0);
  await expect(page.getByTestId('project-tab-0')).toBeVisible();

  const after = await page.evaluate(async () => {
    const A = (window as never as W).__artmatic;
    const drafts = await A.project.drafts();
    return {
      user: JSON.stringify(A.store.project),
      draftKeys: drafts.map((d) => d.key),
      demo: A.demo.activeProjectDemo(),
    };
  });
  expect(after.user).toBe(userBefore);
  expect(after.draftKeys).not.toContain(draftCheck.key);
  // 回到前台的是 tab 0（从首页「载入演示」开出的可保存副本，来源标 template），不是内置沙盒 tab。
  expect(after.demo).toMatchObject({ kind: 'template', id: 'builtin-default' });
});

test('自定义 Demo：创建落盘、刷新页面后仍在画廊并可再打开', async ({ page }) => {
  await boot(page);
  await openDemo(page);
  await freshDemoRoot(page);

  await page.evaluate(() => {
    const A = (window as never as W).__artmatic;
    A.store.commit('e2e: rename source', (p) => {
      p.name = '我的源工程';
    });
  });

  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-create-tile').click();
  await expect(page.getByTestId('demo-create-modal')).toBeVisible();
  await page.getByTestId('demo-create-name').fill('My Custom Demo');
  await expect(page.getByTestId('demo-create-folder')).toHaveValue('my-custom-demo');
  await page.getByTestId('demo-create-description').fill('Saved from current project');
  await page.getByTestId('demo-create-confirm').click();
  await expect(page.getByTestId('demo-create-modal')).toHaveCount(0);

  const card = page.getByTestId('demo-card-my-custom-demo');
  await expect(card).toBeVisible();
  // 源工程没被改名覆盖
  expect(await page.evaluate(() => (window as never as W).__artmatic.store.project.name)).toBe('我的源工程');

  // 磁盘上真的有一份标准工程 + demo.json
  const listing = await page.evaluate(
    (root) => (window as never as W).__artmatic.project.list(`${root}/my-custom-demo`),
    ROOT,
  );
  expect(listing.map((x) => x.name)).toEqual(
    expect.arrayContaining(['project.json', 'assets.json', 'demo.json']),
  );
  const diskName = await page.evaluate(async (root) => {
    const text = await (window as never as W).__artmatic.project.read(
      `${root}/my-custom-demo/project.json`,
    );
    return JSON.parse(text ?? '{}').name as string;
  }, ROOT);
  expect(diskName).toBe('My Custom Demo');

  // 打开自定义 demo：新开 tab，来源标记 custom、dir 指向演示目录
  await card.click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.demo.activeProjectDemo()?.kind === 'custom',
  );
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  const opened = await page.evaluate(() => {
    const A = (window as never as W).__artmatic;
    return {
      name: A.store.project.name,
      demo: A.demo.activeProjectDemo(),
      dir: A.projects().find((p) => p.active)?.dir ?? null,
    };
  });
  expect(opened.name).toBe('My Custom Demo');
  expect(opened.demo).toMatchObject({ kind: 'custom', id: 'my-custom-demo' });
  expect(opened.dir).toBe('my-custom-demo');

  // 关闭自定义 tab（不脏，直接关），刷新页面后画廊仍列出它并能打开
  await page.waitForFunction(
    () => !(window as never as W).__artmatic.projects().find((p) => p.active)?.dirty,
  );
  await page.getByTestId('project-tab-close-1').click();
  await expect(page.getByTestId('project-tab-1')).toHaveCount(0);

  await page.reload();
  await page.waitForFunction(() => Boolean((window as never as W).__artmatic?.demo));
  await page.waitForSelector('[data-testid=rail]');
  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-card-my-custom-demo')).toBeVisible();
  await page.getByTestId('demo-card-my-custom-demo').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.store.project.name === 'My Custom Demo',
  );
  expect(await page.evaluate(() => (window as never as W).__artmatic.demo.activeProjectDemo())).toMatchObject({
    kind: 'custom',
    id: 'my-custom-demo',
  });
});

test('从内置演示新建自定义 Demo：空白工程 + 共享媒体池，不隐藏原条目', async ({ page }) => {
  await boot(page);
  await freshDemoRoot(page);

  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-card-builtin-default').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.demo.activeProjectDemo()?.kind === 'builtin',
  );

  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();
  await page.getByTestId('demo-create-tile').click();
  await expect(page.getByTestId('demo-create-modal')).toBeVisible();
  await page.getByTestId('demo-create-name').fill('Variant Demo');
  await page.getByTestId('demo-create-confirm').click();
  await expect(page.getByTestId('demo-create-modal')).toHaveCount(0);

  await expect(page.getByTestId('demo-card-variant-demo')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toBeVisible();
  await expect(page.getByTestId('demo-restore-hidden')).toHaveCount(0);
  const hidden = await page.evaluate(() => (window as never as W).__artmatic.demo.state().hidden);
  expect(hidden).toEqual([]);

  // 新建出来的是空白工程：一空视觉轨 + 一空音频轨，无片段；媒体池仍共享全部演示素材
  await page.getByTestId('demo-card-variant-demo').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.store.project.name === 'Variant Demo',
  );
  const opened = await page.evaluate(() => {
    const p = (window as never as W).__artmatic.store.project;
    return {
      tracks: p.tracks as { kind: string; clips: unknown[] }[],
      assets: Object.keys(p.assets),
    };
  });
  expect(opened.tracks).toHaveLength(2);
  expect(opened.tracks.every((t) => t.clips.length === 0)).toBe(true);
  expect(opened.assets).toEqual(expect.arrayContaining(['demo-song', 'demo-mascot']));

  await page.getByTestId('rail-media').click();
  await expect(page.getByTestId('media-drawer')).toBeVisible();
  await expect(page.locator('[data-testid=pool-name]', { hasText: 'Mascot' })).toBeVisible();
  await expect(page.locator('[data-testid=pool-name]', { hasText: '演示节拍 120 BPM' })).toBeVisible();
});


test('共享媒体池：演示工程媒体池里能看到 mascot.webp 与演示节拍', async ({ page }) => {
  await boot(page);
  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-card-builtin-default').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.demo.activeProjectDemo()?.kind === 'builtin',
  );
  await page.getByTestId('rail-media').click();
  await expect(page.getByTestId('media-drawer')).toBeVisible();
  await expect(page.locator('[data-testid=pool-name]', { hasText: 'Mascot' })).toBeVisible();
  await expect(page.locator('[data-testid=pool-name]', { hasText: '演示节拍 120 BPM' })).toBeVisible();
  const assets = await page.evaluate(() =>
    Object.keys((window as never as W).__artmatic.store.project.assets),
  );
  expect(assets).toEqual(expect.arrayContaining(['demo-song', 'demo-mascot']));
});

test('画廊视图切换：列表模式紧凑无缩略图、卡片 hover 背景透明、创建卡片带加号', async ({ page }) => {
  await boot(page);
  await page.getByTestId('rail-demo-gallery').click();
  const gallery = page.getByTestId('demo-gallery');
  await expect(gallery).toBeVisible();
  expect(await gallery.locator('.g-cover').count()).toBeGreaterThan(0);

  const card = page.getByTestId('demo-card-builtin-default');
  await card.hover();
  const bg = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe('rgba(0, 0, 0, 0)');
  await expect(page.getByTestId('demo-create-tile').locator('svg').first()).toBeVisible();
  const createIcon = await page
    .getByTestId('demo-create-tile')
    .locator('.g-cover-create')
    .evaluate((el) => {
      const svg = el.querySelector('svg');
      return {
        cover: getComputedStyle(el).backgroundColor,
        icon: svg ? getComputedStyle(svg).color : null,
      };
    });
  expect(createIcon.icon).not.toBeNull();
  expect(createIcon.icon).not.toBe(createIcon.cover);

  await page.getByTestId('demo-view-toggle').click();
  await expect(gallery.locator('.g-cover')).toHaveCount(0);
  await expect(page.getByTestId('demo-card-type-tension-weight')).toBeVisible();
  await expect(page.getByTestId('demo-create-tile').locator('svg').first()).toBeVisible();
  // 列表模式下卡片 hover 仍保持透明
  await page.getByTestId('demo-card-type-tension-weight').hover();
  const listBg = await page
    .getByTestId('demo-card-type-tension-weight')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(listBg).toBe('rgba(0, 0, 0, 0)');

  await page.getByTestId('demo-view-toggle').click();
  expect(await gallery.locator('.g-cover').count()).toBeGreaterThan(0);
});

test('画廊页签常驻：切到工程不消失、可再点回、有关闭按钮', async ({ page }) => {
  await boot(page);
  await openDemo(page);
  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();
  const gtab = page.getByTestId('project-tab-gallery');
  await expect(gtab).toBeVisible();
  await expect(page.locator('.tab.gallery-tab')).toHaveAttribute('aria-selected', 'true');

  // 切到现有工程：画廊页离开，但页签留在顶栏
  await page.getByTestId('project-tab-0').click();
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  await expect(gtab).toBeVisible();
  await expect(page.locator('.tab.gallery-tab')).toHaveAttribute('aria-selected', 'false');

  // 点回画廊页签
  await gtab.click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();

  // 关闭页签：回到现有工程
  await page.getByTestId('project-tab-gallery-close').click();
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  await expect(gtab).toHaveCount(0);
  await expect(page.getByTestId('project-tab-0')).toBeVisible();
});

test('无工程时关闭画廊页签：回到空状态，主编辑区保持隐藏不闪烁', async ({ page }) => {
  await boot(page);
  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();
  await page.getByTestId('project-tab-gallery-close').click();
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);
  await expect(page.getByTestId('project-tab-gallery')).toHaveCount(0);
  await expect(page.getByTestId('empty-state')).toBeVisible();
  const bodyHidden = await page.evaluate(() =>
    document.querySelector('.body')?.classList.contains('is-hidden'),
  );
  expect(bodyHidden).toBe(true);
});

test('自定义演示：自定义文件夹名并可在创建后修改说明', async ({ page }) => {
  await boot(page);
  await openDemo(page);
  await freshDemoRoot(page);
  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-create-tile').click();
  await expect(page.getByTestId('demo-create-modal')).toBeVisible();
  await page.getByTestId('demo-create-name').fill('Folder Demo');
  await page.getByTestId('demo-create-folder').fill('my-folder-name');
  await page.getByTestId('demo-create-description').fill('first description');
  await page.getByTestId('demo-create-confirm').click();
  await expect(page.getByTestId('demo-create-modal')).toHaveCount(0);

  const card = page.getByTestId('demo-card-my-folder-name');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('title', 'first description');
  const listing = await page.evaluate(
    (root) => (window as never as W).__artmatic.project.list(`${root}/my-folder-name`),
    ROOT,
  );
  expect(listing.map((x) => x.name)).toEqual(
    expect.arrayContaining(['project.json', 'assets.json', 'demo.json']),
  );

  // 编辑说明
  await page.getByTestId('demo-edit-my-folder-name').click();
  await expect(page.getByTestId('demo-edit-modal')).toBeVisible();
  await page.getByTestId('demo-edit-description').fill('updated description');
  await page.getByTestId('demo-edit-confirm').click();
  await expect(page.getByTestId('demo-edit-modal')).toHaveCount(0);
  await expect(card).toHaveAttribute('title', 'updated description');

  const disk = await page.evaluate(async (root) => {
    const text = await (window as never as W).__artmatic.project.read(
      `${root}/my-folder-name/demo.json`,
    );
    return JSON.parse(text ?? '{}').description as string;
  }, ROOT);
  expect(disk).toBe('updated description');

  // 刷新页面后说明仍在
  await page.reload();
  await page.waitForFunction(() => Boolean((window as never as W).__artmatic?.demo));
  await page.waitForSelector('[data-testid=rail]');
  await page.getByTestId('rail-demo-gallery').click();
  await expect(page.getByTestId('demo-card-my-folder-name')).toHaveAttribute(
    'title',
    'updated description',
  );
});


test('主界面「载入演示」与画廊入口一致地打「演示」标', async ({ page }) => {
  await boot(page);
  // 零工程首页：rail 的工程面板仍可打开（操作页不依赖当前工程）
  await page.getByTestId('rail-project').click();
  await expect(page.getByTestId('project-demo')).toBeVisible();
  await page.getByTestId('project-demo').click();
  await expect(page.getByTestId('project-tab-demo-0')).toBeVisible();
  expect(await page.evaluate(() => (window as never as W).__artmatic.demo.activeProjectDemo())).toMatchObject({
    kind: 'template',
    id: 'builtin-default',
  });
});

test('关闭从画廊打开的演示工程后回到演示工程页签，而不是空状态首页', async ({ page }) => {
  await boot(page);
  await page.getByTestId('rail-demo-gallery').click();
  await page.getByTestId('demo-card-builtin-default').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.demo.activeProjectDemo()?.kind === 'builtin',
  );
  await expect(page.getByTestId('demo-gallery')).toHaveCount(0);

  await page.getByTestId('project-tab-close-0').click();
  await expect(page.getByTestId('demo-gallery')).toBeVisible();
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
  await expect(page.locator('.tab.gallery-tab')).toHaveAttribute('aria-selected', 'true');
});
