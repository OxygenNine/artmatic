import { expect, test, type Page } from '@playwright/test';

/**
 * 字幕片段（v24）+ 多选批量改参数。
 *
 * 两条需求各自最容易坏的地方都在这儿：
 *  1. **字幕没有子界面**：文本 / 字体 / 字号全在检查器里改；改完必须**画出来**
 *     （光栅化链 → 纹理 → 合成）。只断言 store 等于没验（见 ui/AGENTS.md
 *     「界面实时性」那一节）。
 *  2. **多选批量**只在「参数表完全一致」时可用：字幕 × 2 必须能一起改，
 *     字幕 + 纯色必须**不**出参数区（否则会显示一张只对其中一条生效的表）。
 *
 * 另外覆盖 SRT 拖入：新轨 + 整批片段，且轨道在最前景（否则字幕被画面盖住）。
 */

interface ClipShape {
  id: string;
  source?: { type: string; text?: string; style?: { size: number } };
  label: string;
}

interface Snapshot {
  tracks: { name: string; clips: ClipShape[] }[];
}

async function bootBlank(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as never as { __artmatic?: unknown }).__artmatic));
  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { newProject: (demo?: boolean) => Promise<void> };
    }).__artmatic;
    void A.newProject(false);
  });
  await page.waitForFunction(() =>
    Boolean((window as never as { __artmatic?: { appState?: { hasProject: boolean } } }).__artmatic?.appState?.hasProject),
  );
  // 空白工程没有轨道：先建一条，否则行菜单与落点都无处可挂。
  await page.getByTestId('add-visual-track').click();
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { store: { project: { tracks: unknown[] } } };
    }).__artmatic;
    return { tracks: JSON.parse(JSON.stringify(A.store.project.tracks)) };
  });
}

/** 一条字幕：用行菜单建，落在播放头。 */
async function addSubtitleFromMenu(page: Page): Promise<void> {
  // 视觉轨默认插到最前，所以 `bootBlank` 加的那条恒是第 0 行。
  await page.locator('[data-testid=track-side-row]').first().getByTestId('track-menu').click();
  await page.getByTestId('add-subtitle').click();
  await expect(page.getByTestId('subtitle-text')).toBeVisible();
}

test('字幕：检查器改文本 / 字号，画面真的出现文字', async ({ page }) => {
  await bootBlank(page);

  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { appState: { playT: number } };
    }).__artmatic;
    A.appState.playT = 0;
  });
  await addSubtitleFromMenu(page);

  // 空白工程自带 V1 + A1；`add-visual-track` 把新视觉轨插到**最前**，
  // 所以菜单建出来的片段落在 tracks[0]。
  const lastClips = async () => (await snapshot(page)).tracks[0]!.clips;
  expect(await lastClips()).toHaveLength(1);
  expect((await lastClips())[0]!.source!.type).toBe('subtitle');

  // 文本：提交时顺手把时间轴显示名改成第一行。
  const text = page.getByTestId('subtitle-text');
  await text.fill('第一行\n第二行');
  await text.blur();
  await expect
    .poll(async () => (await lastClips())[0]!.source!.text)
    .toBe('第一行\n第二行');
  expect((await lastClips())[0]!.label).toBe('第一行');

  // 字号：数字框提交后落库。
  const size = page.getByTestId('subtitle-param-num-size');
  await size.fill('120');
  await size.press('Enter');
  await expect
    .poll(async () => (await lastClips())[0]!.source!.style!.size)
    .toBe(120);

  // 画面：白色文字压在黑底上。光栅化是异步的，轮询到出现足够亮像素为止。
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const A = (window as never as {
            __artmatic: {
              renderFrame: (t: number) => void;
              readPixels: () => { data: number[]; w: number; h: number };
            };
          }).__artmatic;
          A.renderFrame(0.4);
          const { data } = A.readPixels();
          let bright = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200) bright += 1;
          }
          return bright;
        }),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(200);
});

test('字幕：竖排、阴影参数与背景框参数落库，背景框真的包住竖排文字', async ({ page }) => {
  await bootBlank(page);
  await page.evaluate(() => {
    const A = (window as never as { __artmatic: { appState: { playT: number } } }).__artmatic;
    A.appState.playT = 0;
  });
  await addSubtitleFromMenu(page);

  // 竖排
  await page.getByTestId('subtitle-param-writingMode').click();
  await page.getByTestId('subtitle-param-opt-writingMode-vertical-rl').click();

  // 背景框开启 + 参数
  await page.getByTestId('subtitle-param-background').click();
  const setNum = async (key: string, value: number): Promise<void> => {
    const input = page.getByTestId(`subtitle-param-num-${key}`);
    await input.fill(String(value));
    await input.press('Enter');
  };
  await setNum('backgroundRadius', 14);
  await setNum('backgroundPadding', 18);
  await setNum('backgroundOpacity', 0.5);
  await setNum('shadowOffsetX', 6);
  await setNum('shadowOffsetY', 7);
  await setNum('shadowBlur', 9);

  const styleOf = () =>
    page.evaluate(() => {
      const A = (window as never as {
        __artmatic: {
          store: { project: { tracks: { clips: { source: { style: Record<string, unknown> } }[] }[] } };
        };
      }).__artmatic;
      return A.store.project.tracks[0]!.clips[0]!.source.style;
    });
  await expect
    .poll(async () => {
      const s = await styleOf();
      return {
        writingMode: s.writingMode,
        background: s.background,
        backgroundRadius: s.backgroundRadius,
        backgroundPadding: s.backgroundPadding,
        backgroundOpacity: s.backgroundOpacity,
        shadowOffsetX: s.shadowOffsetX,
        shadowOffsetY: s.shadowOffsetY,
        shadowBlur: s.shadowBlur,
      };
    })
    .toEqual({
      writingMode: 'vertical-rl',
      background: true,
      backgroundRadius: 14,
      backgroundPadding: 18,
      backgroundOpacity: 0.5,
      shadowOffsetX: 6,
      shadowOffsetY: 7,
      shadowBlur: 9,
    });

  // 画面：把背景改成红色不透明，才看得见框（默认黑底黑框分不出来）。
  // 同时验证竖排的贴字框是**高 > 宽**（横排会反过来）。
  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: {
        appState: { selectedClipId: string | null };
        store: { updateClip: (id: string, label: string, fn: (c: { source: { style: Record<string, unknown> } }) => void) => void };
      };
    }).__artmatic;
    const id = A.appState.selectedClipId!;
    A.store.updateClip(id, 'e2e: red backdrop', (c) => {
      c.source.style.backgroundColor = '#ff0000';
      c.source.style.backgroundOpacity = 1;
    });
  });

  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const A = (window as never as {
            __artmatic: {
              renderFrame: (t: number) => void;
              readPixels: () => { data: number[]; w: number; h: number };
            };
          }).__artmatic;
          A.renderFrame(0.4);
          const { data, w, h } = A.readPixels();
          let red = 0;
          let white = 0;
          let minX = w;
          let maxX = -1;
          let minY = h;
          let maxY = -1;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4;
              const r = data[i]!;
              const g = data[i + 1]!;
              const b = data[i + 2]!;
              if (r > 180 && g < 80 && b < 80) {
                red += 1;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              } else if (r > 200 && g > 200 && b > 200) {
                white += 1;
              }
            }
          }
          return {
            red,
            white,
            redTall: red > 0 && maxY - minY > (maxX - minX) * 1.2,
          };
        }),
      { timeout: 15_000 },
    )
    .toMatchObject({ redTall: true });
  // 白色字形仍在背景框里（文字没被背景盖掉）。
  const counts = await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { renderFrame: (t: number) => void; readPixels: () => { data: number[]; w: number; h: number } };
    }).__artmatic;
    A.renderFrame(0.4);
    const { data } = A.readPixels();
    let white = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200) white += 1;
    }
    return white;
  });
  expect(counts).toBeGreaterThan(50);
});

test('多选：两条字幕一起改字号；字幕 + 纯色不显示参数区', async ({ page }) => {
  await bootBlank(page);
  await addSubtitleFromMenu(page);

  // 第二条字幕：直接复制第一条（走 store 的同一套建片段路径，不另造数据）。
  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: {
        store: {
          findClip: (id: string) => { track: { id: string }; clip: Record<string, unknown> } | null;
          addClip: (trackId: string, clip: unknown) => void;
        };
        appState: { selectedClipIds: string[] };
      };
    }).__artmatic;
    const first = A.appState.selectedClipIds[0]!;
    const found = A.store.findClip(first)!;
    const copy = JSON.parse(JSON.stringify(found.clip)) as Record<string, unknown>;
    copy.id = 'sub-copy';
    copy.start = 2;
    copy.end = 3;
    (copy as { source: { style: { size: number } } }).source.style.size = 40;
    A.store.addClip(found.track.id, copy);
    A.appState.selectedClipIds = [first, 'sub-copy'];
  });

  await expect(page.getByTestId('inspector-multi')).toBeVisible();
  await expect(page.getByTestId('multi-params')).toBeVisible();
  // 两条字号不同（64 / 40）⇒ 那一行必须标「值不一致」，否则用户会以为
  // 输入框里的 64 是两条共同的值。
  await expect(page.getByTestId('mixed-mark').first()).toBeVisible();

  const size = page.getByTestId('multi-param-num-sub.size');
  await size.fill('80');
  await size.press('Enter');
  await expect
    .poll(async () => {
      const s = await snapshot(page);
      return s.tracks[0]!.clips.map((c) => c.source!.style!.size);
    })
    .toEqual([80, 80]);
  await expect(page.getByTestId('mixed-mark')).toHaveCount(0);

  // 字幕 + 纯色：参数表不一致 ⇒ 不出参数区，但基础属性仍在。
  await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: {
        store: {
          addClip: (trackId: string, clip: unknown) => void;
          project: { tracks: { id: string }[] };
        };
        appState: { selectedClipIds: string[] };
      };
    }).__artmatic;
    const trackId = A.store.project.tracks[0]!.id;
    A.store.addClip(trackId, {
      kind: 'source',
      id: 'solid-1',
      start: 4,
      end: 5,
      label: 'solid',
      fadeSec: 0,
      curves: {},
      source: { type: 'solid', color: '#112233' },
      blend: 'normal',
      opacity: 1,
      transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
      fit: 'stretch',
    });
    A.appState.selectedClipIds = ['solid-1', 'sub-copy'];
  });

  await expect(page.getByTestId('multi-params-mismatch')).toBeVisible();
  await expect(page.getByTestId('multi-params')).toHaveCount(0);
  await expect(page.getByTestId('multi-base')).toBeVisible();
});

test('拖入 SRT：新建最前景的字幕轨，按文件时间整批建片段', async ({ page }) => {
  await bootBlank(page);

  await page.evaluate(() => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:02,500',
      'Hello',
      '',
      '2',
      '00:00:03,000 --> 00:00:04,000',
      'World',
      '',
    ].join('\r\n');
    const file = new File([srt], 'movie.zh.srt', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const rows = document.querySelector('.rows')!;
    rows.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    rows.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });

  await expect
    .poll(async () => {
      const s = await snapshot(page);
      return { name: s.tracks[0]!.name, n: s.tracks[0]!.clips.length };
    })
    .toEqual({ name: 'movie.zh', n: 2 });

  const snap = await snapshot(page);
  expect(snap.tracks[0]!.clips.map((c) => [c.source!.text, c.label])).toEqual([
    ['Hello', 'Hello'],
    ['World', 'World'],
  ]);
  // 时间完全按文件：不吸拍、不接在上一段之后。
  const times = await page.evaluate(() => {
    const A = (window as never as {
      __artmatic: { store: { project: { tracks: { clips: { start: number; end: number }[] }[] } } };
    }).__artmatic;
    return A.store.project.tracks[0]!.clips.map((c) => [c.start, c.end]);
  });
  expect(times).toEqual([
    [1, 2.5],
    [3, 4],
  ]);
});

test('拖入双语 LRC：同一时刻两行分到两条字幕轨，默认位置不同且不丢行', async ({ page }) => {
  await bootBlank(page);

  await page.evaluate(() => {
    const lrc = [
      '[00:00:00] 何も無いけど寂しくなった',
      '[00:03:00] 尽管一无所有还是感到寂寞',
      '[00:03:00] 僕の心はアンティークの色',
      '[00:05:00] 我的心已就此开始泛黄褪色',
      '[00:05:00] だから旅に出る遠く旅に出る',
      '[00:08:00] 所以我踏上旅程奔赴遥远之处',
      '[00:08:00] オマジナイの衣装ひとつ抱いて',
      '[00:11:00] 怀中只揣着那件魔法女仆的衣服',
      '[00:11:00] ぽっかり空いた空白だけが',
    ].join('\r\n');
    const file = new File([lrc], 'song.lrc', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const rows = document.querySelector('.rows')!;
    rows.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    rows.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });

  const readTracks = () =>
    page.evaluate(() => {
      const A = (window as never as {
        __artmatic: {
          store: {
            project: {
              tracks: {
                name: string;
                clips: {
                  start: number;
                  end: number;
                  source?: { type?: string; text?: string; style?: { vertical?: string } };
                }[];
              }[];
            };
          };
        };
      }).__artmatic;
      return A.store.project.tracks.slice(0, 2).map((t) => ({
        name: t.name,
        verticals: t.clips.map((c) => c.source?.style?.vertical ?? ''),
        texts: t.clips.map((c) => c.source?.text ?? ''),
        spans: t.clips.map((c) => [c.start, c.end]),
      }));
    });

  await expect
    .poll(async () => (await readTracks()).map((t) => [t.name, t.texts.length]))
    .toEqual([
      ['song', 5],
      ['song 2', 4],
    ]);

  const tracks = await readTracks();
  expect(new Set(tracks[0]!.verticals)).toEqual(new Set(['bottom']));
  expect(new Set(tracks[1]!.verticals)).toEqual(new Set(['top']));
  // 同一时刻的两条分别落在两条轨上：9 行全部保留，没有丢日文行。
  const all = tracks.flatMap((t) => t.texts);
  expect(all).toHaveLength(9);
  expect(all).toContain('何も無いけど寂しくなった');
  expect(all).toContain('ぽっかり空いた空白だけが');
  // 每条轨内部不重叠（同轨不重叠的不变量）。
  for (const t of tracks) {
    for (let i = 1; i < t.spans.length; i++) {
      expect(t.spans[i]![0]).toBeGreaterThanOrEqual(t.spans[i - 1]![1]);
    }
  }
});
