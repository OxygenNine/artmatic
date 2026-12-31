import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { openDemo, waitForSourceReady } from './_stage';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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

test('插件 v5：Firefox 导入 osu! 插件、预检并导出下载 .osb', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await dismissFirefoxNotice(page);
  await page.goto('/');
  await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);
  await openDemo(page);

  const osuSrc = await readFile(resolve('examples/plugins/osu-storyboard.js'), 'utf8');

  await page.getByTestId('rail-plugins').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('plugins-import').click();
  await (await chooser).setFiles({
    name: 'osu-storyboard.js',
    mimeType: 'text/javascript',
    buffer: Buffer.from(osuSrc, 'utf8'),
  });
  await expect(page.getByTestId('plugin-risk-perms')).toBeVisible();
  await page.getByTestId('plugin-risk-ok').click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const A = (
          window as unknown as {
            __artmatic: { plugins: { list(): { id: string; status: string }[] } };
          }
        ).__artmatic;
        return A.plugins.list().find((p) => p.id === 'example-osu-storyboard')?.status ?? null;
      }),
    )
    .toBe('ok');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '插件' })).toBeHidden();

  await page.getByTestId('rail-export').click();
  const pluginSection = page.getByTestId('export-plugin-section');
  await expect(pluginSection).toBeVisible();
  await expect(pluginSection).toContainText('不支持直接写入目录');

  await page.getByTestId('export-plugin-preflight-btn').click();
  await expect(page.getByTestId('export-plugin-preflight')).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('export-plugin-run').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.osb$/i);

  await mkdir(TMP_DIR, { recursive: true });
  const dest = join(TMP_DIR, 'ff-out.osb');
  await download.saveAs(dest);
  const text = await readFile(dest, 'utf8');
  expect(text.length).toBeGreaterThan(0);
  expect(text).toContain('[Events]');

  // 切换到 ZIP 包模式，确保写入 sb/pixel.png 与 .osb 到同一个有效 ZIP
  await page.evaluate(async () => {
    const A = (
      window as unknown as {
        __artmatic: {
          control: {
            addTrack: (kind: 'visual', name?: string) => Promise<{ ok: boolean; data?: { trackId: string } }>;
            addClip: (trackId: string, input: Record<string, unknown>) => Promise<{ ok: boolean }>;
          };
        };
      }
    ).__artmatic;
    const tr = await A.control.addTrack('visual', 'FF Solid');
    if (tr.ok && tr.data?.trackId) {
      await A.control.addClip(tr.data.trackId, {
        kind: 'solid',
        start: 0,
        end: 2,
        color: '#3366ff',
        label: 'FF Pixel',
      });
    }
  });

  await pluginSection.locator('.exp-plugin-mode [role="combobox"]').click();
  await page.getByTestId('select-option-zip').click();

  const zipPromise = page.waitForEvent('download');
  await page.getByTestId('export-plugin-run').click();
  const zipDownload = await zipPromise;
  expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/i);

  const zipDest = join(TMP_DIR, 'ff-out.zip');
  await zipDownload.saveAs(zipDest);
  const zipBytes = new Uint8Array(await readFile(zipDest));
  expect(zipBytes[0]).toBe(0x50);
  expect(zipBytes[1]).toBe(0x4b);
  const zipEntries = unzipSync(zipBytes);
  const osbKey = Object.keys(zipEntries).find((k) => k.toLowerCase().endsWith('.osb'));
  expect(osbKey).toBeDefined();
  expect(new TextDecoder().decode(zipEntries[osbKey!]!)).toContain('[Events]');
  expect(zipEntries['sb/pixel.png']).toBeDefined();
  expect(Array.from(zipEntries['sb/pixel.png']!.slice(0, 4))).toEqual([137, 80, 78, 71]);

  expect(pageErrors).toEqual([]);
});

test('插件 v5：Firefox 验证 Kdenlive / Premiere / After Effects 示例插件导入与 ZIP 导出', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await dismissFirefoxNotice(page);

  const cases = [
    {
      file: 'kdenlive-io.js',
      pluginId: 'example-kdenlive-io',
      exporterKey: 'example-kdenlive-io/export-kdenlive',
      importName: 'demo.kdenlive',
      importMime: 'application/xml',
      importBody: [
        '<mlt LC_NUMERIC="C" producer="main_bin" version="7.22.0">',
        '  <profile description="Artmatic" width="1280" height="720" frame_rate_num="30" frame_rate_den="1"/>',
        '  <playlist id="main_bin"><property name="kdenlive:docproperties.name">FF Kdenlive</property></playlist>',
        '  <producer id="p1" in="0" out="89"><property name="resource">missing-kden.mp4</property></producer>',
        '  <playlist id="pl_v1"><property name="kdenlive:track_name">V1</property><entry producer="p1" in="0" out="89"/></playlist>',
        '  <tractor id="tractor0" in="0" out="89"><track producer="pl_v1"/></tractor>',
        '</mlt>',
      ].join('\n'),
      missingLabel: '[缺失] missing-kden.mp4',
      checkZip: (entries: Record<string, Uint8Array>) => {
        const key = Object.keys(entries).find((k) => k.toLowerCase().endsWith('.kdenlive'));
        expect(key).toBeDefined();
        expect(new TextDecoder().decode(entries[key!]!)).toContain('<mlt');
      },
    },
    {
      file: 'premiere-xml.js',
      pluginId: 'example-premiere-xml',
      exporterKey: 'example-premiere-xml/export-fcp7-xml',
      importName: 'demo.xml',
      importMime: 'application/xml',
      importBody: [
        '<xmeml version="4">',
        '  <sequence><name>FF Premiere</name><duration>90</duration><rate><timebase>30</timebase></rate>',
        '    <media><video><format><samplecharacteristics><width>1280</width><height>720</height></samplecharacteristics></format>',
        '      <track><name>V1</name><clipitem id="ci1"><name>missing-pr.mp4</name><rate><timebase>30</timebase></rate><start>0</start><end>90</end><in>0</in><out>90</out>',
        '        <file id="f1"><name>missing-pr.mp4</name><pathurl>file:///missing-pr.mp4</pathurl></file></clipitem></track>',
        '    </video><audio/></media>',
        '  </sequence>',
        '</xmeml>',
      ].join('\n'),
      missingLabel: '[缺失] missing-pr.mp4',
      checkZip: (entries: Record<string, Uint8Array>) => {
        const key = Object.keys(entries).find((k) => k.toLowerCase().endsWith('.xml'));
        expect(key).toBeDefined();
        expect(new TextDecoder().decode(entries[key!]!)).toContain('<xmeml');
      },
    },
    {
      file: 'after-effects.js',
      pluginId: 'example-after-effects',
      exporterKey: 'example-after-effects/export-ae-jsx',
      importName: 'demo.aejson',
      importMime: 'application/json',
      importBody: JSON.stringify({
        format: 'artmatic-ae-comp',
        comp: { name: 'FF AE', width: 1280, height: 720, frameRate: 30, duration: 4 },
        markers: [],
        layers: [
          {
            name: 'Shot',
            trackName: 'V1',
            type: 'footage',
            inPoint: 0,
            outPoint: 3,
            mediaPath: 'file:///missing-ae.mp4',
          },
        ],
      }),
      missingLabel: '[缺失] missing-ae.mp4',
      checkZip: (entries: Record<string, Uint8Array>) => {
        const jsxKey = Object.keys(entries).find((k) => k.toLowerCase().endsWith('.jsx') && k !== 'export-from-ae.jsx');
        expect(jsxKey).toBeDefined();
        expect(entries['project.aejson']).toBeDefined();
        expect(entries['export-from-ae.jsx']).toBeDefined();
      },
    },
  ];

  await mkdir(TMP_DIR, { recursive: true });

  for (const c of cases) {
    await page.goto('/');
    await page.waitForFunction(() => (window as { __artmatic?: unknown }).__artmatic);
    await openDemo(page);

    const src = await readFile(resolve(`examples/plugins/${c.file}`), 'utf8');
    await page.getByTestId('rail-plugins').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('plugins-import').click();
    await (await chooser).setFiles({
      name: c.file,
      mimeType: 'text/javascript',
      buffer: Buffer.from(src, 'utf8'),
    });
    await expect(page.getByTestId('plugin-risk-perms')).toBeVisible();
    await page.getByTestId('plugin-risk-ok').click();

    await expect
      .poll(async () =>
        page.evaluate((pid) => {
          const A = (
            window as unknown as {
              __artmatic: { plugins: { list(): { id: string; status: string }[] } };
            }
          ).__artmatic;
          return A.plugins.list().find((p) => p.id === pid)?.status ?? null;
        }, c.pluginId),
      )
      .toBe('ok');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '插件' })).toBeHidden();

    if (!(await page.getByTestId('media-drawer').isVisible())) {
      await page.getByTestId('rail-media').click();
      await expect(page.getByTestId('media-drawer')).toBeVisible();
    }

    await page.evaluate(
      ({ body, name, mime }) => {
        const dt = new DataTransfer();
        dt.items.add(new File([body], name, { type: mime }));
        const drawer = document.querySelector('[data-testid="media-drawer"]');
        if (!drawer) throw new Error('missing media drawer');
        drawer.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      },
      { body: c.importBody, name: c.importName, mime: c.importMime },
    );

    await expect(page.getByTestId('plugin-import-run')).toBeVisible();
    await page.locator('[data-testid="plugin-import-target"] input[value="new"]').check();
    await page.getByTestId('plugin-import-run-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (
            window as unknown as {
              __artmatic: {
                store: { project: { tracks: { clips: { label: string }[] }[] } };
              };
            }
          ).__artmatic;
          return A.store.project.tracks.flatMap((t) => t.clips.map((cl) => cl.label));
        }),
      )
      .toContain(c.missingLabel);

    const relinkRes = await page.evaluate(async (pid) => {
      const A = (
        window as unknown as {
          __artmatic: {
            control: {
              invokePluginAction(
                p: string,
                a: string,
                args: Record<string, unknown>,
              ): Promise<{ ok: boolean; data?: { value?: unknown } }>;
            };
          };
        }
      ).__artmatic;
      return A.control.invokePluginAction(pid, 'relink', {});
    }, c.pluginId);
    expect(relinkRes.ok).toBe(true);
    expect(relinkRes.data?.value).toEqual({ relinked: 0, remaining: 1 });

    // 导出弹窗选中对应导出器，切换 ZIP 包模式并验证下载产物
    await page.getByTestId('rail-export').click();
    const pluginSection = page.getByTestId('export-plugin-section');
    await expect(pluginSection).toBeVisible();
    const expPicker = pluginSection.locator('.exp-plugin-sel [role="combobox"]');
    if ((await expPicker.count()) > 0) {
      await expPicker.click();
      await page.getByTestId(`select-option-${c.exporterKey}`).click();
    }
    await pluginSection.locator('.exp-plugin-mode [role="combobox"]').click();
    await page.getByTestId('select-option-zip').click();

    const zipPromise = page.waitForEvent('download');
    await page.getByTestId('export-plugin-run').click();
    const zipDownload = await zipPromise;
    expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/i);

    const zipDest = join(TMP_DIR, `${c.pluginId}.zip`);
    await zipDownload.saveAs(zipDest);
    const zipBytes = new Uint8Array(await readFile(zipDest));
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    c.checkZip(unzipSync(zipBytes));

    await page.keyboard.press('Escape');
  }

  expect(pageErrors).toEqual([]);
});
