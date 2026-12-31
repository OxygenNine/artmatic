/**
 * plugin-examples.spec.ts — API v5 示例插件端到端闭环（OTIO 导入目标选择、占位、重连与 preflight）。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { openDemo } from './_stage';

const OTIO_SRC = readFileSync(resolve('examples/plugins/otio-io.js'), 'utf8');
const OSU_SRC = readFileSync(resolve('examples/plugins/osu-storyboard.js'), 'utf8');

test.describe('API v5 示例插件闭环', () => {
  test('导入 OTIO 插件后可选择「新建空白工程」导入、重连动作与导出预检', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.addInitScript(() => {
      try {
        localStorage.setItem('artmatic.firefoxNoticeDismissed', '1');
      } catch {
        /* ignore */
      }
    });
    await page.goto('/');
    await page.waitForFunction(() => Boolean((window as unknown as { __artmatic?: unknown }).__artmatic));
    await openDemo(page);

    // 通过管理面板导入真实 examples/plugins/otio-io.js
    await page.getByTestId('rail-plugins').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('plugins-import').click();
    await (await chooser).setFiles({
      name: 'otio-io.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from(OTIO_SRC, 'utf8'),
    });
    await expect(page.getByTestId('plugin-risk-perms')).toBeVisible();
    await page.getByTestId('plugin-risk-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (window as unknown as { __artmatic: { plugins: { list(): { id: string; status: string }[] } } }).__artmatic;
          return A.plugins.list().find((p) => p.id === 'example-otio-io')?.status ?? null;
        }),
      )
      .toBe('ok');

    // 关闭「插件」弹窗，否则遮罩层会拦住左侧 Rail 点击
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '插件' })).toBeHidden();

    // 通过素材池导入触发插件导入器弹窗，验证出现「当前工程 / 新建空白工程」选择
    const sampleOtio = JSON.stringify({
      OTIO_SCHEMA: 'Timeline.1',
      name: 'E2E OTIO Project',
      global_start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 },
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        name: 'tracks',
        markers: [
          {
            OTIO_SCHEMA: 'Marker.2',
            name: 'Drop',
            marked_range: {
              OTIO_SCHEMA: 'TimeRange.1',
              start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 30 },
              duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 },
            },
          },
        ],
        children: [
          {
            OTIO_SCHEMA: 'Track.1',
            name: 'Video 1',
            kind: 'Video',
            children: [
              {
                OTIO_SCHEMA: 'Clip.2',
                name: 'Missing Shot',
                active_media_reference_key: 'DEFAULT_MEDIA',
                media_references: {
                  DEFAULT_MEDIA: {
                    OTIO_SCHEMA: 'ExternalReference.1',
                    name: 'missing-shot.mp4',
                    target_url: 'file:///missing-shot.mp4',
                  },
                },
                source_range: {
                  OTIO_SCHEMA: 'TimeRange.1',
                  start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 },
                  duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 90 },
                },
              },
            ],
          },
        ],
      },
    });

    // 先打开素材池抽屉，然后通过真实拖拽落点触发插件导入分流
    if (!(await page.getByTestId('media-drawer').isVisible())) {
      await page.getByTestId('rail-media').click();
      await expect(page.getByTestId('media-drawer')).toBeVisible();
    }

    await page.evaluate(async (otioText) => {
      const A = (window as unknown as {
        __artmatic: {
          control: {
            pluginExportPreflight(p: string, e: string, args: unknown): Promise<{ ok: boolean }>;
          };
        };
      }).__artmatic;
      const pre = await A.control.pluginExportPreflight('example-otio-io', 'export-otio', {
        includeMedia: 1,
        bakeProcedural: 0,
        bakeTypography: 0,
      });
      if (!pre.ok) throw new Error('preflight failed');

      const dt = new DataTransfer();
      dt.items.add(new File([otioText], 'demo.otio', { type: 'application/json' }));
      const drawer = document.querySelector('[data-testid="media-drawer"]');
      if (!drawer) throw new Error('missing media drawer');
      drawer.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, sampleOtio);

    // 验证目标工程选择框出现，并选择「新建空白工程」
    await expect(page.getByTestId('plugin-import-run')).toBeVisible();
    await expect(page.getByTestId('plugin-import-target')).toBeVisible();
    await page.locator('[data-testid="plugin-import-target"] input[value="new"]').check();
    await page.getByTestId('plugin-import-run-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (window as unknown as {
            __artmatic: {
              store: {
                project: {
                  name: string;
                  sections: { name: string }[];
                  tracks: { clips: { label: string }[] }[];
                };
              };
            };
          }).__artmatic;
          return {
            name: A.store.project.name,
            sections: A.store.project.sections.map((s) => s.name),
            labels: A.store.project.tracks.flatMap((t) => t.clips.map((c) => c.label)),
          };
        }),
      )
      .toEqual({
        name: 'E2E OTIO Project',
        sections: ['Drop'],
        labels: ['[缺失] missing-shot.mp4'],
      });

    // 验证重连动作可正常调用并保留 1 条缺失项
    const relinkRes = await page.evaluate(async () => {
      const A = (window as unknown as {
        __artmatic: {
          control: {
            invokePluginAction(
              pluginId: string,
              actionId: string,
              args: Record<string, unknown>,
            ): Promise<{ ok: boolean; data?: { value?: unknown } }>;
          };
        };
      }).__artmatic;
      return A.control.invokePluginAction('example-otio-io', 'relink', {});
    });
    expect(relinkRes.ok).toBe(true);
    expect(relinkRes.data?.value).toEqual({ relinked: 0, remaining: 1 });

    expect(errors).toEqual([]);
  });

  test('导入 osu! 插件后新建导入 .osu，再叠加导入 .osb 到当前工程且保留 BPM', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.addInitScript(() => {
      try {
        localStorage.setItem('artmatic.firefoxNoticeDismissed', '1');
      } catch {
        /* ignore */
      }
    });
    await page.goto('/');
    await page.waitForFunction(() => Boolean((window as unknown as { __artmatic?: unknown }).__artmatic));
    await openDemo(page);

    await page.getByTestId('rail-plugins').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('plugins-import').click();
    await (await chooser).setFiles({
      name: 'osu-storyboard.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from(OSU_SRC, 'utf8'),
    });
    await expect(page.getByTestId('plugin-risk-perms')).toBeVisible();
    await page.getByTestId('plugin-risk-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (window as unknown as { __artmatic: { plugins: { list(): { id: string; status: string }[] } } }).__artmatic;
          return A.plugins.list().find((p) => p.id === 'example-osu-storyboard')?.status ?? null;
        }),
      )
      .toBe('ok');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '插件' })).toBeHidden();

    if (!(await page.getByTestId('media-drawer').isVisible())) {
      await page.getByTestId('rail-media').click();
      await expect(page.getByTestId('media-drawer')).toBeVisible();
    }

    const sampleOsu = [
      'osu file format v14',
      '[General]',
      'AudioFilename: song.mp3',
      '[Editor]',
      'Bookmarks: 1000,4000',
      '[Metadata]',
      'Title:E2E Beatmap',
      'Artist:Artmatic',
      '[Events]',
      '0,0,"bg.jpg",0,0',
      '[TimingPoints]',
      '500,333.333333333333,4,1,0,100,1,0',
      '2000,-100,4,1,0,100,0,1',
      '6000,-100,4,1,0,100,0,0',
      '[HitObjects]',
      '256,192,1000,5,0,0:0:0:0:',
    ].join('\n');

    await page.evaluate((osuText) => {
      const dt = new DataTransfer();
      dt.items.add(new File([osuText], 'demo.osu', { type: 'text/plain' }));
      const drawer = document.querySelector('[data-testid="media-drawer"]');
      if (!drawer) throw new Error('missing media drawer');
      drawer.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, sampleOsu);

    await expect(page.getByTestId('plugin-import-run')).toBeVisible();
    await page.locator('[data-testid="plugin-import-target"] input[value="new"]').check();
    await page.getByTestId('plugin-import-run-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (window as unknown as {
            __artmatic: {
              store: {
                project: {
                  name: string;
                  beatGrid: { bpm: number };
                  beatMarks: number[];
                  sections: { name: string }[];
                  tracks: { clips: { label: string }[] }[];
                };
              };
            };
          }).__artmatic;
          return {
            name: A.store.project.name,
            bpm: A.store.project.beatGrid.bpm,
            marks: A.store.project.beatMarks,
            sections: A.store.project.sections.map((s) => s.name),
            labels: A.store.project.tracks.flatMap((t) => t.clips.map((c) => c.label)),
          };
        }),
      )
      .toEqual({
        name: 'Artmatic - E2E Beatmap',
        bpm: 180,
        marks: [0.5, 1, 4],
        sections: ['Kiai'],
        labels: ['[缺失] bg.jpg'],
      });

    // 再拖入 .osb，选择「当前工程」叠加故事版且保留 180 BPM
    const sampleOsb = [
      '[Variables]',
      '$dir=sb',
      '[Events]',
      'Sprite,Foreground,Centre,"$dir/spark.png",320,240',
      ' L,1000,2',
      '  F,0,0,500,0,1',
      ' P,0,1000,2000,A',
    ].join('\n');

    await page.evaluate((osbText) => {
      const dt = new DataTransfer();
      dt.items.add(new File([osbText], 'overlay.osb', { type: 'text/plain' }));
      const drawer = document.querySelector('[data-testid="media-drawer"]');
      if (!drawer) throw new Error('missing media drawer');
      drawer.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, sampleOsb);

    await expect(page.getByTestId('plugin-import-run')).toBeVisible();
    await page.locator('[data-testid="plugin-import-target"] input[value="current"]').check();
    await page.getByTestId('plugin-import-run-ok').click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const A = (window as unknown as {
            __artmatic: {
              store: {
                project: {
                  beatGrid: { bpm: number };
                  tracks: { clips: { label: string; blend?: string }[] }[];
                };
              };
            };
          }).__artmatic;
          const clips = A.store.project.tracks.flatMap((t) => t.clips);
          const spark = clips.find((c) => c.label.includes('spark.png'));
          return {
            bpm: A.store.project.beatGrid.bpm,
            hasSpark: Boolean(spark),
            sparkBlend: spark?.blend ?? null,
          };
        }),
      )
      .toEqual({
        bpm: 180,
        hasSpark: true,
        sparkBlend: 'add',
      });

    // 预检与动作可达性
    const actionCheck = await page.evaluate(async (osbText) => {
      const A = (window as unknown as {
        __artmatic: {
          control: {
            pluginExportPreflight(p: string, e: string, args: unknown): Promise<{ ok: boolean }>;
            invokePluginAction(p: string, a: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: { value?: unknown } }>;
          };
        };
      }).__artmatic;
      const pre = await A.control.pluginExportPreflight('example-osu-storyboard', 'export-osb', {
        playfield: 'widescreen',
        audioOffsetMs: 0,
        bakeMode: 'skip',
        bakeFps: '8',
        bakeSize: '480x270',
        exportSamples: 0,
      });
      const plan = await A.control.invokePluginAction('example-osu-storyboard', 'plan-osb', {});
      const parsed = await A.control.invokePluginAction('example-osu-storyboard', 'parse-osb', { text: osbText });
      return { preOk: pre.ok, planOk: plan.ok, parsedOk: parsed.ok };
    }, sampleOsb);
    expect(actionCheck).toEqual({ preOk: true, planOk: true, parsedOk: true });

    expect(errors).toEqual([]);
  });
});
