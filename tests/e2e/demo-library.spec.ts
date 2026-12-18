/**
 * demo-library.spec.ts — 范例库 P0 的真浏览器验收。
 *
 * 单测已经守住路由 / 事务 / 检索；这里只验两件 Node 测不到的事：
 *  1. 离屏 render core 真能在沙盒里渲出一帧（WebGL2 + 捕获面）；
 *  2. 整段「会话事务 → demo_open → 改参数 → 渲一帧 → demo_close → endTx」
 *     走完，用户工程逐字节不变、撤销栈没有悬空事务。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
  );
  await openDemo(page);
}

test('范例沙盒：开 demo 改参数渲一帧，用户工程零变化且事务不悬空', async ({ page }) => {
  await boot(page);

  const result = await page.evaluate(async () => {
    const A = (
      window as never as {
        __artmatic: {
          control: Record<string, (...args: unknown[]) => Promise<unknown>>;
          appState: { store: { project: unknown; docVersion: number; version: number } };
        };
      }
    ).__artmatic;
    const C = A.control;
    const store = A.appState.store;
    const userBefore = JSON.stringify(store.project);
    const docBefore = store.docVersion;
    const versionBefore = store.version;
    const undoBefore = await C.undoState!();

    const txBegin = (await C.beginTx!('session')) as { ok: boolean };

    const search = (await C.demoSearch!({ q: 'glitch' })) as {
      ok: boolean;
      data?: { items: { id: string }[]; facets?: { when: string[]; mood: string[] } };
    };
    // 中文别名搜索：竖排 / 古典 都应命中 type-cjk（词表归一化 + facets 可发现）
    const aliasSearch = (await C.demoSearch!({ q: '竖排' })) as {
      ok: boolean;
      data?: { items: { id: string }[] };
    };
    const moodSearch = (await C.demoSearch!({ mood: '古典' })) as {
      ok: boolean;
      data?: { items: { id: string }[] };
    };
    const paletteSearch = (await C.demoSearch!({ palette: '黑白', when: '歌词空间' })) as {
      ok: boolean;
      data?: { items: { id: string }[] };
    };
    const opened = (await C.demoOpen!('builtin-default')) as {
      ok: boolean;
      data?: { sandbox: boolean };
      error?: { code: string; message: string };
    };
    const openedTwice = (await C.demoOpen!('builtin-default')) as {
      ok: boolean;
      error?: { code: string };
    };
    if (!opened.ok) return { openError: opened.error };

    const scene = (await C.getScene!({ t: 2, detail: 'full' })) as {
      ok: boolean;
      data?: {
        tracks: {
          clips: { id: string; kind: string; source?: { type: string; generator?: string } }[];
        }[];
      };
    };
    const algo = scene.ok
      ? scene.data!.tracks
          .flatMap((t) => t.clips)
          .find(
            (c) =>
              c.kind === 'source' && c.source?.type === 'algo' && c.source.generator === 'mandelbrot',
          )
      : null;

    // 沙盒里的写 / 事务 / 撤销
    const write = algo
      ? ((await C.setClipSourceParams!(algo.id, { maxIter: 450 })) as {
          ok: boolean;
          data?: { values: Record<string, unknown> };
          error?: { code: string; message: string };
        })
      : { ok: false, error: { code: 'not-found', message: 'no algo clip in sandbox' } };
    const modelTx = (await C.beginTx!()) as { ok: boolean; error?: { code: string } };
    const modelUndo = (await C.undo!()) as { ok: boolean; error?: { code: string } };
    const modelExport = (await C.export!({ format: 'png' })) as {
      ok: boolean;
      error?: { code: string };
    };

    const rf = (await C.renderFrame!({ t: 2, size: { w: 160, h: 90 } })) as {
      ok: boolean;
      data?: { t: number; w: number; h: number };
      error?: { code: string; message: string };
    };
    const sig = (await C.frameSignature!({ t: 2, size: { w: 160, h: 90 } })) as {
      ok: boolean;
      data?: { lit: number; spread: number; total: number };
      error?: { code: string; message: string };
    };

    const userDuring = JSON.stringify(store.project);
    const docDuring = store.docVersion;
    const versionDuring = store.version;
    const undoDuring = await C.undoState!();

    const closed = (await C.demoClose!()) as { ok: boolean; data?: { closed: boolean; was: string } };
    const txEnd = (await C.endTx!('agent: turn', 'session')) as {
      ok: boolean;
      data?: { changed: boolean };
    };
    const txState = (A.control.txState as unknown as () => { open: boolean; owner: string | null })();

    const userAfter = JSON.stringify(store.project);
    const undoAfter = await C.undoState!();

    return {
      txBeginOk: txBegin.ok,
      searchOk: search.ok,
      searchIds: search.ok ? search.data!.items.map((x) => x.id) : [],
      searchFacetWhen: search.ok ? search.data!.facets?.when ?? [] : [],
      aliasIds: aliasSearch.ok ? aliasSearch.data!.items.map((x) => x.id) : [],
      moodIds: moodSearch.ok ? moodSearch.data!.items.map((x) => x.id) : [],
      paletteIds: paletteSearch.ok ? paletteSearch.data!.items.map((x) => x.id) : [],
      openedOk: opened.ok,
      openedSandbox: opened.ok ? opened.data!.sandbox : null,
      openedTwiceCode: openedTwice.ok ? 'ok' : openedTwice.error?.code ?? null,
      algoId: algo?.id ?? null,
      writeOk: write.ok,
      writeMaxIter: write.ok ? write.data?.values?.maxIter ?? null : write.error?.message ?? null,
      modelTxCode: modelTx.ok ? 'ok' : modelTx.error?.code ?? null,
      modelUndoCode: modelUndo.ok ? 'ok' : modelUndo.error?.code ?? null,
      modelExportCode: modelExport.ok ? 'ok' : modelExport.error?.code ?? null,
      rfOk: rf.ok,
      rfSize: rf.ok ? { w: rf.data!.w, h: rf.data!.h } : rf.error ?? null,
      sigOk: sig.ok,
      sigLit: sig.ok ? sig.data!.lit : sig.error ?? null,
      sigSpread: sig.ok ? sig.data!.spread : null,
      userUnchangedDuring: userDuring === userBefore,
      docVersionUnchangedDuring: docDuring === docBefore,
      versionUnchangedDuring: versionDuring === versionBefore,
      userUnchangedAfter: userAfter === userBefore,
      undoBefore,
      undoDuring,
      undoAfter,
      closedOk: closed.ok,
      closedData: closed.ok ? closed.data : null,
      txEndOk: txEnd.ok,
      txEndChanged: txEnd.ok ? txEnd.data!.changed : null,
      txState,
    };
  });

  expect(result).toBeTruthy();
  if ('openError' in result) throw new Error(`demo_open failed: ${JSON.stringify(result.openError)}`);

  expect(result.txBeginOk).toBe(true);
  expect(result.searchOk).toBe(true);
  expect(result.searchIds).toContain('builtin-default');
  expect(result.searchFacetWhen).toEqual(expect.arrayContaining(['type-only', 'title-card']));
  expect(result.aliasIds).toContain('type-cjk');
  expect(result.moodIds).toContain('type-cjk');
  expect(result.paletteIds).toContain('type-tension-rotation');
  expect(result.openedOk).toBe(true);
  expect(result.openedSandbox).toBe(true);
  expect(result.openedTwiceCode).toBe('conflict');

  expect(result.algoId).toBeTruthy();
  expect(result.writeOk).toBe(true);
  expect(result.writeMaxIter).toBe(450);
  expect(result.modelTxCode).toBe('unsupported');
  expect(result.modelUndoCode).toBe('unsupported');
  expect(result.modelExportCode).toBe('unsupported');

  expect(result.rfOk).toBe(true);
  expect(result.rfSize).toEqual({ w: 160, h: 90 });
  expect(result.sigOk).toBe(true);
  // 画面真的出图了（不是黑帧 / 空帧）；判据是亮度跨度与非零像素数。
  expect(result.sigSpread).toBeGreaterThan(0);
  expect(result.sigLit).toBeGreaterThan(0);

  // 沙盒打开期间与关闭之后，用户工程逐字节不变、不碰版本
  expect(result.userUnchangedDuring).toBe(true);
  expect(result.docVersionUnchangedDuring).toBe(true);
  expect(result.versionUnchangedDuring).toBe(true);
  expect(result.userUnchangedAfter).toBe(true);

  // 事务 / 撤销栈：沙盒期间用户撤销状态不变；会话事务正常关闭，不悬空
  expect(result.undoBefore).toEqual(result.undoDuring);
  expect(result.undoBefore).toEqual(result.undoAfter);
  expect(result.closedOk).toBe(true);
  expect(result.closedData).toEqual({ closed: true, was: 'builtin-default' });
  expect(result.txEndOk).toBe(true);
  expect(result.txEndChanged).toBe(false);
  expect(result.txState).toEqual({ open: false, owner: null });
});

test('P1：builtin-default 已入范例库，载入演示照常，沙盒共享音频可用', async ({ page }) => {
  await boot(page);

  const userVisible = await page.evaluate(() => {
    const A = (
      window as never as {
        __artmatic: { appState: { store: { project: { name: string; duration: number; tracks: unknown[] } } } };
      }
    ).__artmatic;
    const p = A.appState.store.project;
    return { name: p.name, duration: p.duration, tracks: p.tracks.length };
  });
  // 「载入演示」现在读的是 src/demo/builtin-default/project.json
  expect(userVisible).toEqual({ name: 'Artmatic Demo', duration: 24, tracks: 7 });

  const result = await page.evaluate(async () => {
    const A = (
      window as never as {
        __artmatic: {
          control: Record<string, (...args: unknown[]) => Promise<unknown>>;
          appState: { store: { project: unknown } };
        };
      }
    ).__artmatic;
    const C = A.control;
    const userBefore = JSON.stringify(A.appState.store.project);

    const search = (await C.demoSearch!({ q: 'Artmatic Demo' })) as {
      ok: boolean;
      data?: { items: { id: string }[] };
    };
    if (!search.ok) return { error: 'search', detail: search };
    const opened = (await C.demoOpen!('builtin-default')) as {
      ok: boolean;
      data?: { id: string; tracks: number; clips: number; durationSec: number };
      error?: unknown;
    };
    if (!opened.ok) return { error: 'open', detail: opened };

    const scene = (await C.getScene!({ t: 10, detail: 'full' })) as {
      ok: boolean;
      data?: { tracks: { kind: string }[] };
    };
    const sig = (await C.frameSignature!({ t: 10, size: { w: 160, h: 90 } })) as {
      ok: boolean;
      data?: { spread: number; lit: number };
      error?: unknown;
    };
    const music = (await C.analyzeMusic!({ markSections: false })) as {
      ok: boolean;
      data?: { written: { added: number } };
      error?: { code: string; message: string };
    };
    const closed = (await C.demoClose!()) as { ok: boolean; data?: { closed: boolean } };
    const userAfter = JSON.stringify(A.appState.store.project);

    return {
      searchIds: search.data?.items.map((x) => x.id) ?? [],
      opened: opened.data ?? null,
      sceneOk: scene.ok,
      trackCount: scene.data?.tracks.length ?? 0,
      sigOk: sig.ok,
      spread: sig.data?.spread ?? 0,
      lit: sig.data?.lit ?? 0,
      musicOk: music.ok,
      musicWrittenAdded: music.ok ? music.data?.written.added ?? 0 : null,
      musicErr: music.ok ? null : music.error ?? null,
      closedOk: closed.ok ? closed.data?.closed ?? false : false,
      userUnchanged: userAfter === userBefore,
    };
  });

  expect(result.searchIds).toContain('builtin-default');
  expect(result.opened).toMatchObject({ id: 'builtin-default', durationSec: 24 });
  expect(result.sceneOk).toBe(true);
  expect(result.trackCount).toBe(7);
  expect(result.sigOk).toBe(true);
  expect(result.spread).toBeGreaterThan(0);
  expect(result.lit).toBeGreaterThan(0);
  expect(result.musicOk, JSON.stringify(result.musicErr)).toBe(true);
  expect(result.musicWrittenAdded).toBe(0);
  expect(result.closedOk).toBe(true);
  expect(result.userUnchanged).toBe(true);
});

test('范例沙盒：纯排版 Demo 的单帧与逐帧联系表不是黑屏', async ({ page }) => {
  await boot(page);

  const result = await page.evaluate(async () => {
    const A = (
      window as never as {
        __artmatic: {
          control: Record<string, (...args: unknown[]) => Promise<unknown>>;
        };
      }
    ).__artmatic;
    const C = A.control;

    const opened = (await C.demoOpen!('type-tension-weight')) as {
      ok: boolean;
      error?: { code: string; message: string };
    };
    if (!opened.ok) return { openError: opened.error };

    const sig = async (t: number) =>
      (await C.frameSignature!({ t, size: { w: 240, h: 135 } })) as {
        ok: boolean;
        data?: { lit: number; spread: number };
        error?: { message: string };
      };
    const sig1 = await sig(1);
    const sig2 = await sig(3);
    const rf = (await C.renderFrame!({ t: 1, size: { w: 240, h: 135 } })) as {
      ok: boolean;
      data?: { w: number; h: number };
      error?: { message: string };
    };
    const seq = (await C.renderSequence!({
      from: 0.5,
      to: 4.5,
      step: 1,
      size: { w: 240, h: 135 },
    })) as {
      ok: boolean;
      data?: { times: number[]; cols: number; rows: number; w: number; h: number; png: Uint8Array };
      error?: { message: string };
    };

    let cellInk: number[] = [];
    if (seq.ok && seq.data) {
      const { cols, rows, w, h, png } = seq.data;
      // 复制进独立的 ArrayBuffer，避免 Uint8Array<ArrayBufferLike> 与 BlobPart 的类型冲突。
      const bmp = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      const img = ctx.getImageData(0, 0, w, h).data;
      // 取帧尺寸会被规整成偶数（135 → 136），所以按拼图实际宽高反推每格尺寸。
      const gap = 4;
      const cellW = (w - gap * (cols - 1)) / cols;
      const cellH = (h - gap * (rows - 1)) / rows;
      for (let i = 0; i < cols * rows; i += 1) {
        const ox = (i % cols) * (cellW + gap);
        const oy = Math.floor(i / cols) * (cellH + gap);
        let ink = 0;
        // 跳过底部 14px 时间戳条：时间戳本身不能算画面内容。
        for (let y = oy + 2; y < oy + cellH - 16; y += 2) {
          for (let x = ox + 2; x < ox + cellW - 2; x += 2) {
            const k = (y * w + x) * 4;
            if (img[k]! + img[k + 1]! + img[k + 2]! > 24) ink += 1;
          }
        }
        cellInk.push(ink);
      }
      bmp.close();
    }

    const closed = (await C.demoClose!()) as { ok: boolean };
    return {
      sig1Ok: sig1.ok,
      sig1Lit: sig1.ok ? sig1.data!.lit : 0,
      sig1Spread: sig1.ok ? sig1.data!.spread : 0,
      sig2Ok: sig2.ok,
      sig2Lit: sig2.ok ? sig2.data!.lit : 0,
      sig2Spread: sig2.ok ? sig2.data!.spread : 0,
      rfOk: rf.ok,
      rfSize: rf.ok ? rf.data : rf.error ?? null,
      seqOk: seq.ok,
      seqTimes: seq.ok ? seq.data!.times : [],
      seqCols: seq.ok ? seq.data!.cols : 0,
      seqRows: seq.ok ? seq.data!.rows : 0,
      cellInk,
      closedOk: closed.ok,
    };
  });

  if ('openError' in result) throw new Error(`demo_open failed: ${JSON.stringify(result.openError)}`);
  expect(result.sig1Ok).toBe(true);
  expect(result.sig1Spread).toBeGreaterThan(0);
  expect(result.sig1Lit).toBeGreaterThan(0);
  expect(result.sig2Ok).toBe(true);
  expect(result.sig2Spread).toBeGreaterThan(0);
  expect(result.sig2Lit).toBeGreaterThan(0);
  expect(result.rfOk).toBe(true);
  // 135 会被规整为偶数 136。
  expect(result.rfSize).toMatchObject({ w: 240, h: 136 });
  expect(result.seqOk).toBe(true);
  expect(result.seqTimes.length).toBeGreaterThanOrEqual(4);
  // 每一格都必须真画了内容（排除底部时间戳条之后仍有非零像素）。
  expect(result.cellInk.length).toBe(result.seqCols * result.seqRows);
  for (const ink of result.cellInk) expect(ink).toBeGreaterThan(50);
  expect(result.closedOk).toBe(true);
});
