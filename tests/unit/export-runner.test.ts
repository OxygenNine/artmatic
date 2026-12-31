import { describe, expect, it } from 'vitest';
import { runExport } from '../../src/exporters/export-runner';
import type { FrameSink } from '../../src/exporters/frame-sink';
import { createBlankProject } from '../../src/core/demo-project';
import type { Project } from '../../src/core/schema';

interface FakeRenderer {
  setExportSize(w: number, h: number): void;
  onSeek(): void;
  enterExportMode(): void;
  clearExportSize(): void;
  exitExportMode(): void;
  prewarmFonts(p: Project): Promise<void>;
  prepareFrame(p: Project, t: number): Promise<void>;
  renderFrame(p: Project, t: number): void;
  kit: { canvas: HTMLCanvasElement };
}

function renderer(): FakeRenderer {
  return {
    setExportSize() {},
    onSeek() {},
    enterExportMode() {},
    clearExportSize() {},
    exitExportMode() {},
    async prewarmFonts() {},
    async prepareFrame() {},
    renderFrame() {},
    kit: { canvas: {} as HTMLCanvasElement },
  };
}

function sink(finalize: () => Promise<Blob | string>): FrameSink & { cancelled: number } {
  const s = {
    cancelled: 0,
    async configure() {},
    async submit() {},
    finalize,
    async cancel() {
      s.cancelled += 1;
    },
  };
  return s;
}

describe('runExport 收尾', () => {
  it('finalize 抛错时也要 cancel，释放编码器 / 流式写入', async () => {
    const s = sink(async () => {
      throw new Error('disk full');
    });
    const p = createBlankProject('t');
    p.duration = 0.1;
    await expect(
      runExport(renderer() as never, p, { sink: s, codec: 'png' }),
    ).rejects.toThrow('disk full');
    expect(s.cancelled).toBe(1);
  });

  it('finalize 成功时不调用 cancel', async () => {
    const s = sink(async () => new Blob(['ok']));
    const p = createBlankProject('t');
    p.duration = 0.1;
    const blob = await runExport(renderer() as never, p, { sink: s, codec: 'png' });
    expect(blob).toBeInstanceOf(Blob);
    expect(s.cancelled).toBe(0);
  });

  it('导出期间修改原工程不影响已开始的产物（使用快照）', async () => {
    const seen: string[] = [];
    const r = renderer();
    r.renderFrame = (p) => seen.push(p.name);
    const p = createBlankProject('before');
    p.duration = 0.3;
    const s = sink(async () => new Blob(['ok']));
    s.submit = async () => {
      // 模拟导出循环 await 期间用户在另一条路径改了工程。
      p.name = 'after';
    };
    await runExport(r as never, p, { sink: s, codec: 'png' });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((name) => name === 'before')).toBe(true);
  });
});

describe('runExport 离屏路由', () => {
  function makeTrackedRenderer() {
    const calls: string[] = [];
    const previewCanvas = { id: 'preview' } as unknown as HTMLCanvasElement;
    const surfaceCanvas = { id: 'surface' } as unknown as HTMLCanvasElement;
    const opaqueCanvas = { id: 'opaque' } as unknown as HTMLCanvasElement;
    let opaqueResult: 'ok' | 'null' = 'ok';
    let lastSurfaceTransparent: boolean | undefined;
    let lastOpaqueOpts: unknown;
    let configuredCanvas: HTMLCanvasElement | undefined;
    let submittedCanvases: HTMLCanvasElement[] = [];

    const renderer = {
      kit: { canvas: previewCanvas },
      exportSurface: {
        canvas: surfaceCanvas,
        prepare() {
          calls.push('surface.prepare');
        },
        renderFrame(_p: Project, _t: number, _opts: unknown, transparent?: boolean) {
          lastSurfaceTransparent = transparent;
          calls.push(`surface.renderFrame:${String(transparent)}`);
          return surfaceCanvas;
        },
        release() {
          calls.push('surface.release');
        },
        forget() {},
      },
      createOpaqueExportSession() {
        calls.push('createOpaqueExportSession');
        if (opaqueResult === 'null') return null;
        return {
          canvas: opaqueCanvas,
          async prewarm() {
            calls.push('opaque.prewarm');
          },
          async prewarmFonts() {
            calls.push('opaque.prewarmFonts');
          },
          async prepareFrame() {
            calls.push('opaque.prepareFrame');
          },
          renderFrame(_p: Project, _t: number, opts?: unknown) {
            lastOpaqueOpts = opts;
            calls.push('opaque.renderFrame');
          },
          dispose() {
            calls.push('opaque.dispose');
          },
        };
      },
      setExportSize() {
        calls.push('main.setExportSize');
      },
      onSeek() {
        calls.push('main.onSeek');
      },
      enterExportMode() {
        calls.push('main.enterExportMode');
      },
      clearExportSize() {
        calls.push('main.clearExportSize');
      },
      exitExportMode() {
        calls.push('main.exitExportMode');
      },
      async prewarmFonts() {
        calls.push('main.prewarmFonts');
      },
      async prepareFrame() {
        calls.push('main.prepareFrame');
      },
      renderFrame() {
        calls.push('main.renderFrame');
      },
    };

    const makeSink = (opts?: { failOnSubmit?: boolean }): FrameSink => ({
      async configure(_size, _fps, _codec, cfg) {
        configuredCanvas = cfg?.canvas;
        calls.push('sink.configure');
      },
      async submit(_i, source) {
        submittedCanvases.push(source);
        calls.push('sink.submit');
        if (opts?.failOnSubmit) throw new Error('submit boom');
      },
      async finalize() {
        return new Blob(['ok']);
      },
      async cancel() {
        calls.push('sink.cancel');
      },
    });

    return {
      renderer,
      calls,
      previewCanvas,
      surfaceCanvas,
      opaqueCanvas,
      makeSink,
      setOpaqueNull() {
        opaqueResult = 'null';
      },
      get lastSurfaceTransparent() {
        return lastSurfaceTransparent;
      },
      get lastOpaqueOpts() {
        return lastOpaqueOpts;
      },
      get configuredCanvas() {
        return configuredCanvas;
      },
      get submittedCanvases() {
        return submittedCanvases;
      },
    };
  }

  it('不透明 MP4 走独立离屏 WebGL2 会话，不碰 exportSurface 或主预览画布，并在成功与失败时都 dispose', async () => {
    const t = makeTrackedRenderer();
    const p = createBlankProject('mp4');
    p.duration = 0.05;
    p.fps = 30;
    await runExport(t.renderer as never, p, {
      sink: t.makeSink(),
      codec: 'avc1.4d0028',
    });

    expect(t.configuredCanvas).toBe(t.opaqueCanvas);
    expect(t.submittedCanvases).toEqual([t.opaqueCanvas, t.opaqueCanvas]);
    expect(t.calls.some((c) => c.startsWith('surface.'))).toBe(false);
    expect(t.calls.some((c) => c.startsWith('main.'))).toBe(false);
    expect(t.calls).toEqual([
      'createOpaqueExportSession',
      'sink.configure',
      'opaque.prewarm',
      'opaque.prewarmFonts',
      'opaque.prepareFrame',
      'opaque.renderFrame',
      'sink.submit',
      'opaque.prepareFrame',
      'opaque.renderFrame',
      'sink.submit',
      'opaque.dispose',
    ]);

    const tFail = makeTrackedRenderer();
    await expect(
      runExport(tFail.renderer as never, p, {
        sink: tFail.makeSink({ failOnSubmit: true }),
        codec: 'avc1.4d0028',
      }),
    ).rejects.toThrow('submit boom');
    expect(tFail.calls).toContain('sink.cancel');
    expect(tFail.calls).toContain('opaque.dispose');
  });

  it('单轨 MP4（onlyTrackId）仍按不透明处理并走离屏 WebGL2 会话', async () => {
    const t = makeTrackedRenderer();
    const p = createBlankProject('mp4-track');
    p.duration = 0.01;
    p.fps = 30;
    await runExport(t.renderer as never, p, {
      sink: t.makeSink(),
      codec: 'avc1.4d0028',
      onlyTrackId: 'v1',
    });

    expect(t.configuredCanvas).toBe(t.opaqueCanvas);
    expect(t.lastOpaqueOpts).toEqual({ onlyTrackId: 'v1' });
    expect(t.calls.some((c) => c.startsWith('surface.'))).toBe(false);
  });

  it('离屏 WebGL2 会话创建失败时 MP4 直接回退可见预览画布，不经 exportSurface', async () => {
    const t = makeTrackedRenderer();
    t.setOpaqueNull();
    const p = createBlankProject('mp4-fallback');
    p.duration = 0.01;
    p.fps = 30;
    await runExport(t.renderer as never, p, {
      sink: t.makeSink(),
      codec: 'avc1.4d0028',
    });

    expect(t.configuredCanvas).toBe(t.previewCanvas);
    expect(t.submittedCanvases).toEqual([t.previewCanvas]);
    expect(t.calls.some((c) => c.startsWith('surface.'))).toBe(false);
    expect(t.calls).toContain('main.setExportSize');
    expect(t.calls).toContain('main.clearExportSize');
    expect(t.calls.filter((c) => c === 'main.onSeek').length).toBe(2);
    expect(t.calls).toContain('main.exitExportMode');
  });

  it('PNG 与 GIF 继续走 exportSurface（PNG transparent=true，GIF transparent=false）且不创建离屏 WebGL2 会话', async () => {
    const tPng = makeTrackedRenderer();
    const p = createBlankProject('png');
    p.duration = 0.01;
    p.fps = 30;
    await runExport(tPng.renderer as never, p, {
      sink: tPng.makeSink(),
      codec: 'png',
    });
    expect(tPng.configuredCanvas).toBe(tPng.surfaceCanvas);
    expect(tPng.lastSurfaceTransparent).toBe(true);
    expect(tPng.calls).not.toContain('createOpaqueExportSession');

    const tGif = makeTrackedRenderer();
    await runExport(tGif.renderer as never, p, {
      sink: tGif.makeSink(),
      codec: 'gif',
    });
    expect(tGif.configuredCanvas).toBe(tGif.surfaceCanvas);
    expect(tGif.lastSurfaceTransparent).toBe(false);
    expect(tGif.calls).not.toContain('createOpaqueExportSession');
  });
});
