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
      project: { name: string; tracks: unknown[] };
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
  await expect(page.getByTestId('demo-card-neon-pulse')).toBeVisible();

  // 搜索
  await page.getByTestId('demo-search').fill('pulse');
  await expect(page.getByTestId('demo-card-neon-pulse')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await page.getByTestId('demo-search').fill('');

  // 筛选：标签 typography 只命中 builtin-default
  await page.getByTestId('demo-filter-toggle').click();
  await expect(page.getByTestId('demo-filters')).toBeVisible();
  await page.getByTestId('demo-filter-tag-typography').click();
  await expect(page.getByTestId('demo-card-builtin-default')).toBeVisible();
  await expect(page.getByTestId('demo-card-neon-pulse')).toHaveCount(0);
  await page.getByTestId('demo-filter-clear').click();
  await expect(page.getByTestId('demo-card-neon-pulse')).toBeVisible();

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
  expect(after.demo).toBeNull();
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

test('从内置演示另存为自定义 Demo：隐藏原条目并一键恢复', async ({ page }) => {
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
  await expect(page.getByTestId('demo-create-hide-note')).toBeVisible();
  await page.getByTestId('demo-create-name').fill('Variant Demo');
  await page.getByTestId('demo-create-confirm').click();
  await expect(page.getByTestId('demo-create-modal')).toHaveCount(0);

  await expect(page.getByTestId('demo-card-variant-demo')).toBeVisible();
  await expect(page.getByTestId('demo-card-builtin-default')).toHaveCount(0);
  await expect(page.getByTestId('demo-restore-hidden')).toBeVisible();

  // 一键回退
  await page.getByTestId('demo-restore-hidden').click();
  await expect(page.getByTestId('demo-card-builtin-default')).toBeVisible();
  await expect(page.getByTestId('demo-restore-hidden')).toHaveCount(0);

  // 另存出来的自定义 demo 可以直接打开（含共享音频的生成工程）
  await page.getByTestId('demo-card-variant-demo').click();
  await page.waitForFunction(
    () => (window as never as W).__artmatic.store.project.name === 'Variant Demo',
  );
  expect(await page.evaluate(() => (window as never as W).__artmatic.store.project.tracks.length)).toBe(7);
});
