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
      data?: { items: { id: string }[] };
    };
    const opened = (await C.demoOpen!('neon-pulse')) as {
      ok: boolean;
      data?: { sandbox: boolean };
      error?: { code: string; message: string };
    };
    const openedTwice = (await C.demoOpen!('neon-pulse')) as {
      ok: boolean;
      error?: { code: string };
    };
    if (!opened.ok) return { openError: opened.error };

    const scene = (await C.getScene!({ t: 2, detail: 'full' })) as {
      ok: boolean;
      data?: { tracks: { clips: { id: string; kind: string; source?: { type: string } }[] }[] };
    };
    const algo = scene.ok
      ? scene.data!.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.kind === 'source' && c.source?.type === 'algo')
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
  expect(result.searchIds).toContain('neon-pulse');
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
  expect(result.closedData).toEqual({ closed: true, was: 'neon-pulse' });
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
