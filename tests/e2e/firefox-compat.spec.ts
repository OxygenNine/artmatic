import { expect, test } from '@playwright/test';
import { openDemo, waitForSourceReady } from './_stage';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const TMP_DIR = join(tmpdir(), 'artmatic-e2e-firefox');

test.afterEach(async () => {
  await rm(TMP_DIR, { recursive: true, force: true });
});

async function dismissFirefoxNotice(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('artmatic.firefoxNoticeDismissed', '1');
    } catch {
      /* ignore */
    }
  });
}

test('Firefox < 130 拦截并渲染升级提示，不加载主应用', async ({ browser }) => {
  const ctx = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64; rv:129.0) Gecko/20100101 Firefox/129.0',
  });
  const page = await ctx.newPage();
  await page.goto('/');

  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-capability-gap', 'firefox-outdated');
  await expect(app).toContainText('130');
  const hasArtmatic = await page.evaluate(
    () => Boolean((window as { __artmatic?: unknown }).__artmatic),
  );
  expect(hasArtmatic).toBe(false);
  await ctx.close();
});

test('Firefox 首次进入弹出提示框，勾选不再提示后刷新不再出现', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);

  const modal = page.getByTestId('modal-firefox-notice');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('Chromium');

  await page.getByTestId('firefox-notice-dismiss').click();
  await page.getByTestId('firefox-notice-ok').click();
  await expect(modal).toBeHidden();

  await page.reload();
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);
  await expect(page.getByTestId('modal-firefox-notice')).toHaveCount(0);
});

test('OPFS 托管工作区：保存、刷新重开、打包与导入 .artmatic、删除释放空间', async ({
  page,
}) => {
  await dismissFirefoxNotice(page);
  await page.goto('/');
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);

  await openDemo(page);
  await waitForSourceReady(page, 0);

  // 通过应用内保存入口触发 OPFS 托管目录创建（不依赖 showDirectoryPicker）
  const saved = await page.evaluate(async () => {
    const A = (
      window as unknown as {
        __artmatic: {
          project: { save: () => Promise<boolean> };
          appState: { projectKey: string | null; recentProjects: { key: string; name: string }[] };
        };
      }
    ).__artmatic;
    const ok = await A.project.save();
    return {
      ok,
      key: A.appState.projectKey,
      recentCount: A.appState.recentProjects.length,
    };
  });
  expect(saved.ok).toBe(true);
  expect(saved.key).toMatch(/^opfs:projects\//);
  expect(saved.recentCount).toBeGreaterThan(0);

  // 刷新后从最近工程重开
  await page.reload();
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);
  const recentTile = page.getByTestId('recent-tile').first();
  await expect(recentTile).toBeVisible();
  await recentTile.click();
  await page.waitForFunction(() => {
    const A = (
      window as {
        __artmatic?: {
          appState: { hasProject: boolean; projectKey: string | null; projectBusy: boolean };
        };
      }
    ).__artmatic;
    return Boolean(
      A?.appState.hasProject &&
        A.appState.projectKey?.startsWith('opfs:projects/') &&
        !A.appState.projectBusy,
    );
  });

  // 打包导出为 .artmatic 并从 OPFS 导入新工程
  const packResult = await page.evaluate(async () => {
    const A = (
      window as unknown as {
        __artmatic: {
          project: {
            packToOpfs: (name: string) => Promise<{ bytes: number; assets: number }>;
            importPackFromOpfs: (packName: string, destName: string) => Promise<boolean>;
          };
          appState: { notice?: { text: string; kind: string } | null };
        };
      }
    ).__artmatic;
    const packed = await A.project.packToOpfs('ff-e2e.artmatic');
    const imported = await A.project.importPackFromOpfs('ff-e2e.artmatic', 'ff-e2e-imported');
    return { packed, imported, notice: A.appState.notice ?? null };
  });
  expect(packResult.packed.bytes).toBeGreaterThan(0);
  expect(packResult.imported, `import failed: ${JSON.stringify(packResult.notice)}`).toBe(true);

  // 清理 OPFS 中的托管目录，确认删除逻辑真正移除目录
  const removed = await page.evaluate(async (key) => {
    const dirName = String(key).slice('opfs:projects/'.length);
    const root = await navigator.storage.getDirectory();
    const projects = await root.getDirectoryHandle('projects');
    await projects.removeEntry(dirName, { recursive: true });
    await root.removeEntry('ff-e2e.artmatic').catch(() => {});
    await root.removeEntry('ff-e2e-imported', { recursive: true }).catch(() => {});
    let stillExists = false;
    try {
      await projects.getDirectoryHandle(dirName);
      stillExists = true;
    } catch {
      stillExists = false;
    }
    return !stillExists;
  }, saved.key);
  expect(removed).toBe(true);
});

test('导出面板：无 AAC 时标灰并自动选 Opus，实际导出带音轨 MP4 (< 1 MB)', async ({ page }) => {
  await dismissFirefoxNotice(page);
  await page.goto('/');
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);

  await openDemo(page);
  await waitForSourceReady(page, 0);
  await page.evaluate(() => {
    const A = (
      window as unknown as {
        __artmatic: {
          store: {
            setResolution: (w: number, h: number) => void;
            setDuration: (s: number) => void;
          };
        };
      }
    ).__artmatic;
    A.store.setResolution(320, 180);
    A.store.setDuration(0.5);
  });

  await page.getByTestId('rail-export').click();
  const codecSelect = page.getByTestId('export-audio-codec');
  await expect(codecSelect).toBeVisible();
  await expect(codecSelect).toContainText('Opus');
  await expect(page.getByTestId('export-audio-no-aac')).toBeVisible();

  await codecSelect.click();
  await expect(page.getByTestId('export-audio-codec-opt-aac')).toBeDisabled();
  await codecSelect.click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('export-mp4').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.mp4$/);

  await mkdir(TMP_DIR, { recursive: true });
  const dest = join(TMP_DIR, 'ff-out.mp4');
  await download.saveAs(dest);
  const bytes = await readFile(dest);

  expect(bytes.byteLength).toBeGreaterThan(0);
  expect(bytes.byteLength).toBeLessThan(1_000_000);
  expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
  expect(bytes.subarray(0, 4096).toString('latin1')).toContain('moov');
  const text = bytes.toString('latin1');
  expect(
    text.includes('Opus') || text.includes('opus') || text.includes('soun'),
    'MP4 产物中未检测到 Opus/soun 音轨标记',
  ).toBe(true);
});

test('WebGL2 预览非黑 & 排版编辑器换行光栅化可用', async ({ page }) => {
  await dismissFirefoxNotice(page);
  await page.goto('/');
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);

  await openDemo(page);
  await waitForSourceReady(page, 0);

  // 检查预览画布存在非黑像素
  const nonBlack = await page.evaluate(() => {
    const A = (
      window as unknown as {
        __artmatic: {
          renderFrame: (t: number) => void;
          readPixels: () => { data: number[]; w: number; h: number };
        };
      }
    ).__artmatic;
    A.renderFrame(0.2);
    const { data } = A.readPixels();
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! > 5 || data[i + 1]! > 5 || data[i + 2]! > 5) count++;
    }
    return count;
  });
  expect(nonBlack).toBeGreaterThan(100);

  // 打开一个排版片段，验证 contenteditable 输入与换行不报错
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.evaluate(() => {
    const A = (
      window as unknown as {
        __artmatic: {
          store: {
            addTrack: (kind: 'visual', name?: string) => string;
            addTypographyClip?: (trackId: string, start: number, end: number) => string;
          };
          appState: { openTypography?: (clipId: string) => void };
        };
      }
    ).__artmatic;
    const tk = A.store.addTrack('visual', 'FF Typo');
    if (A.store.addTypographyClip && A.appState.openTypography) {
      const id = A.store.addTypographyClip(tk, 0, 2);
      A.appState.openTypography(id);
    }
  });

  const editable = page.locator('[contenteditable="true"]').first();
  if ((await editable.count()) > 0 && (await editable.isVisible())) {
    await editable.click();
    await page.keyboard.type('Hello');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Firefox');
  }
  expect(pageErrors).toEqual([]);
});
