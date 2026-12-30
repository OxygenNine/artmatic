import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { validateManifest } from '../../src/plugins/manifest';
import { createExportOutput } from '../../src/plugins/export-output';
import { memoryRoot } from '../../src/project/fs';
import { createBlankProject } from '../../src/core/demo-project';
import { ProjectStore } from '../../src/core/project-store';
import { createControlPlane } from '../../src/agent/control-plane';
import { runPluginCommand, runPluginTimelineCommand } from '../../src/ui/plugins/plugin-commands';
import { createTypographyDocument } from '../../src/typography/document';
import { defaultSubtitleStyle } from '../../src/core/subtitle';
import type { ControlContext } from '../../src/agent/types';
import type { PluginCommandName, PluginTimelineCommandName } from '../../src/plugins/api-types';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as osuPlugin, parseOsuBeatmap, parseOsb, importOsbIntoProject, planOsb, emitOsb, buildWhitePixelPng, buildMonotonicKeys, readZipEntries, relinkPending } from '../../examples/plugins/osu-storyboard.js';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as otioPlugin } from '../../examples/plugins/otio-io.js';

const SAMPLE_OSU = `\uFEFFosu file format v14

[General]
AudioFilename: audio.mp3
AudioLeadIn: 0
PreviewTime: 12000

[Editor]
Bookmarks: 1000,4000,8000

[Metadata]
Title:Test Track
TitleUnicode:测试曲目
Artist:Artmatic
ArtistUnicode:Artmatic
Creator:Tester
Version:Normal

[Events]
0,0,"bg.jpg",0,0
2,5000,7000

[TimingPoints]
500,333.333333333333,4,1,0,100,1,0
2000,-100,4,1,0,100,0,1
6000,-100,4,1,0,100,0,0
9000,400,3,1,0,100,1,0

[HitObjects]
256,192,1000,5,0,0:0:0:0:
100,100,1500,1,0,0:0:0:0:
400,300,2000,5,0,0:0:0:0:
`;

function makeRealApi(store: ProjectStore) {
  const stateMap = new Map<string, unknown>();
  const ctx: ControlContext = {
    getStore: () => store,
    getRenderer: () => null,
    getAssets: () => null,
    getPlayT: () => 0,
    setPlayT: () => {},
    getAudioBuffer: () => null,
    listProjects: () => [],
    saveProject: async () => false,
    openProject: async () => false,
    newProject: async () => null,
    cancelPendingGesture: () => {},
    refreshPreview: () => {},
  };
  const control = createControlPlane(ctx);
  return {
    pluginId: 'example-osu-storyboard',
    log() {},
    async transaction<T>(_label: string, fn: () => Promise<T> | T): Promise<T> {
      return await fn();
    },
    project: {
      revision: () => store.version,
      snapshot: () => store.project,
      textClips: () => [],
    },
    assets: {
      list: () => Object.values(store.project.assets),
      meta: (id: string) => store.project.assets[id] ?? null,
    },
    ui: {
      notify() {},
      openPanel() {},
      closePanel() {},
      openTypography() {},
      theme: () => ({ mode: 'dark' as const, family: 'dark' as const }),
    },
    state: {
      get: (k: string) => stateMap.get(k),
      set: (k: string, v: unknown) => {
        stateMap.set(k, v);
      },
    },
    on: () => () => {},
    timeline: {
      command: (name: string, args: Record<string, unknown>) =>
        runPluginTimelineCommand(control, name as PluginTimelineCommandName, args),
    },
    typography: {
      doc: () => null,
      selection: () => null,
      command: (name: string, args: Record<string, unknown>) =>
        runPluginCommand(control, name as PluginCommandName, args),
    },
  };
}

function makeRichProject() {
  const p = createBlankProject();
  p.name = 'Osu Demo';
  p.fps = 30;
  p.resolution = { w: 1280, h: 720 };
  p.duration = 10;
  p.assets = {
    img1: { id: 'img1', kind: 'image', name: 'hero.png', size: { w: 640, h: 360 } },
    aud1: { id: 'aud1', kind: 'audio', name: 'hit.wav', durationSec: 1.2 },
  };
  p.tracks = [
    {
      id: 'tv_bg',
      kind: 'visual',
      name: 'Background',
      enabled: true,
      clips: [
        {
          id: 'c_solid',
          kind: 'source',
          label: 'Backdrop',
          start: 0,
          end: 4,
          fadeSec: 0.5,
          blend: 'normal',
          opacity: 0.8,
          fit: 'stretch',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'solid', color: '#3366ff' },
        },
        {
          id: 'c_hidden',
          kind: 'source',
          label: 'Hidden',
          hidden: true,
          start: 0,
          end: 2,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'solid', color: '#ff0000' },
        },
      ],
    },
    {
      id: 'tv_fg',
      kind: 'visual',
      name: 'Foreground',
      enabled: true,
      clips: [
        {
          id: 'c_img',
          kind: 'source',
          label: 'Hero',
          start: 1,
          end: 5,
          fadeSec: 0,
          blend: 'add',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.25, y: 0.75, sx: -1, sy: 1, rot: 0.5 },
          curves: {
            'transform.x': {
              mode: 'keyframe',
              keys: [
                { t: 0, v: 0.25, interp: 'linear' },
                { t: 4, v: 0.75, interp: 'linear' },
              ],
            },
            'transform.rot': {
              mode: 'keyframe',
              keys: [
                { t: 0, v: 0, interp: 'linear' },
                { t: 4, v: 1.0, interp: 'linear' },
              ],
            },
            opacity: {
              mode: 'keyframe',
              keys: [
                { t: 0, v: 0, interp: 'linear' },
                { t: 2, v: 1, interp: 'smooth' },
                { t: 4, v: 0.2, interp: 'linear' },
              ],
            },
          },
          source: { type: 'image', assetId: 'img1' },
        },
      ],
    },
    {
      id: 'ta_1',
      kind: 'audio',
      name: 'SFX',
      enabled: true,
      bus: 'master',
      clips: [
        {
          id: 'c_sfx',
          kind: 'audio',
          label: 'Hit',
          start: 2,
          end: 3,
          fadeSec: 0,
          assetId: 'aud1',
          srcIn: 0,
          gainDb: -6,
          curves: {},
        },
      ],
    },
  ];
  return p;
}

describe('example-osu-storyboard 插件清单校验', () => {
  it('validateManifest 通过且无 errors / warnings，ID 全局唯一', () => {
    const res = validateManifest(osuPlugin);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings).toEqual([]);
    expect(res.manifest.id).toBe('example-osu-storyboard');
    expect(res.manifest.apiVersion).toBe(5);
    expect(res.manifest.importers.map((i) => i.id)).toEqual(['import-osu', 'import-osb', 'import-osz']);
    expect(res.manifest.exporters.map((e) => e.id)).toEqual(['export-osb']);
    expect(res.manifest.actions.map((a) => a.id)).toEqual(['plan-osb', 'parse-osu', 'parse-osb', 'relink']);
  });
});

describe('.osu 解析、导入与一键重连', () => {
  it('parseOsuBeatmap 正确提取元数据、红线 BPM、Kiai、Break、书签与 HitObjects', () => {
    const parsed = parseOsuBeatmap(SAMPLE_OSU);
    expect(parsed.metadata.titleUnicode).toBe('测试曲目');
    expect(parsed.general.audioFilename).toBe('audio.mp3');
    expect(parsed.background).toBe('bg.jpg');
    expect(parsed.bookmarksMs).toEqual([1000, 4000, 8000]);
    expect(parsed.breaks).toEqual([{ startMs: 5000, endMs: 7000 }]);
    expect(parsed.primaryBeatGrid.bpm).toBe(180);
    expect(parsed.primaryBeatGrid.offset).toBe(0.5);
    expect(parsed.kiaiRanges).toEqual([{ startMs: 2000, endMs: 6000 }]);
    expect(parsed.hitObjects.length).toBe(3);
    expect(parsed.hitObjects.filter((h: { newCombo: boolean }) => h.newCombo).length).toBe(2);
  });

  it('import-osu 写入节拍网格/标记/分段并创建占位背景，补齐素材后 relinkPending 恢复', async () => {
    const p = createBlankProject();
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);

    const imp = osuPlugin.importers.find((i: { id: string }) => i.id === 'import-osu');
    const summary = await imp.run(api, new File([SAMPLE_OSU], 'test.osu', { type: 'text/plain' }), {
      beatMarksSource: 'bookmarks-timing',
      importKiaiSections: 1,
      bindAudioAndBg: 1,
      importEmbeddedStoryboard: 1,
    });

    expect(summary.bpm).toBe(180);
    expect(summary.missing).toBe(2);
    expect(ps.project.name).toBe('Artmatic - 测试曲目');
    expect(ps.project.beatGrid.bpm).toBe(180);
    expect(ps.project.beatMarks).toEqual([0.5, 1, 4, 8, 9]);
    expect(ps.project.sections.map((s) => s.name)).toContain('Kiai');
    expect(ps.project.sections.map((s) => s.name)).toContain('Break');

    // 模拟用户把 bg.jpg 和 audio.mp3 拖进素材池
    ps.project.assets.bg_id = { id: 'bg_id', kind: 'image', name: 'bg.jpg', size: { w: 1920, h: 1080 } };
    ps.project.assets.aud_id = { id: 'aud_id', kind: 'audio', name: 'audio.mp3', durationSec: 12 };

    const relinkRes = await relinkPending(api);
    expect(relinkRes).toEqual({ relinked: 2, remaining: 0 });
    const visualClips = ps.project.tracks.filter((t) => t.kind === 'visual').flatMap((t) => t.clips);
    expect(visualClips.some((c) => c.kind === 'source' && c.source.type === 'image' && c.source.assetId === 'bg_id')).toBe(true);
    const audioClips = ps.project.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips);
    expect(audioClips.some((c) => c.kind === 'audio' && c.assetId === 'aud_id')).toBe(true);
  });
});

describe('.osb 解析、导入、分道与往返（Roundtrip）', () => {
  it('parseOsb 支持变量展开、数字层/原点、L 循环展开、T 触发器告警与简写参数', () => {
    const osbText = `\uFEFF[Variables]
$sb=sb/assets
$s=$sb/extra

[Events]
Sprite,3,4,"$s/glow.png",320,240
 F,0,1000,,1
 L,2000,3
  S,0,0,500,1,2
 T,HitSound,1000,3000
  F,0,0,100,1,0
 P,0,1000,3500,A
Animation,4,Centre,"$sb/spark.png",320,240,4,100,LoopOnce
 F,0,0,400,1,0
Sample,1500,0,"$sb/click.wav",80
`;
    const parsed = parseOsb(osbText);
    expect(parsed.variables.$sb).toBe('sb/assets');
    expect(parsed.stats.spriteCount).toBe(1);
    expect(parsed.stats.animationCount).toBe(1);
    expect(parsed.stats.sampleCount).toBe(1);
    expect(parsed.stats.loopExpandedCount).toBe(1);
    expect(parsed.stats.triggerSkippedCount).toBe(1);
    expect(parsed.sprites[0].path).toBe('sb/assets/extra/glow.png');
    expect(parsed.sprites[0].layer).toBe('Foreground');
    expect(parsed.sprites[0].origin).toBe('Centre');
    expect(parsed.sprites[0].minStartMs).toBe(1000);
    expect(parsed.sprites[0].maxEndMs).toBe(3500);
    expect(parsed.sprites[1].firstFramePath).toBe('sb/assets/spark0.png');
    expect(parsed.warnings.some((w: { code: string }) => w.code === 'trigger-skipped')).toBe(true);
  });

  it('Artmatic → emitOsb → parseOsb → import-osb 完整往返并保留属性、翻转、加法混合与曲线', async () => {
    const srcProj = makeRichProject();
    const plan = planOsb(srcProj, { playfield: 'widescreen', exportSamples: true });
    expect(plan.needsWhitePixel).toBe(true);
    const osbText = emitOsb(plan);

    const dstProj = createBlankProject();
    dstProj.name = 'Target Map';
    dstProj.beatGrid = { bpm: 175, offset: 0.25, beatsPerBar: 4 };
    dstProj.assets = {
      hero_dst: { id: 'hero_dst', kind: 'image', name: 'hero.png', size: { w: 640, h: 360 } },
      sfx_dst: { id: 'sfx_dst', kind: 'audio', name: 'hit.wav', durationSec: 1.2 },
    };
    const ps = new ProjectStore(dstProj);
    const api = makeRealApi(ps);

    const imp = osuPlugin.importers.find((i: { id: string }) => i.id === 'import-osb');
    const summary = await imp.run(api, new File([osbText], 'rt.osb', { type: 'text/plain' }), {
      playfield: 'widescreen',
      audioOffsetMs: 0,
      importSamples: 1,
      importMode: 'clips',
      maxSprites: 500,
    });

    // 不覆盖现有工程名与 BPM
    expect(ps.project.name).toBe('Target Map');
    expect(ps.project.beatGrid.bpm).toBe(175);
    expect(summary.importedSprites).toBe(2);
    expect(summary.importedSamples).toBe(1);

    const visuals = ps.project.tracks.filter((t) => t.kind === 'visual').flatMap((t) => t.clips);
    const solid = visuals.find((c) => c.kind === 'source' && c.source.type === 'solid');
    const hero = visuals.find((c) => c.kind === 'source' && c.source.type === 'image');
    expect(solid && solid.kind === 'source' && solid.source.type === 'solid' && solid.source.color).toBe('#3366ff');
    expect(hero && hero.kind === 'source' && hero.blend).toBe('add');
    if (hero && hero.kind === 'source') {
      expect(hero.transform.x).toBeCloseTo(0.25, 2);
      expect(hero.transform.y).toBeCloseTo(0.75, 2);
      expect(hero.transform.sx).toBeCloseTo(-1, 2);
      expect(hero.transform.sy).toBeCloseTo(1, 2);
      expect(hero.curves['transform.x']?.keys.length).toBeGreaterThanOrEqual(2);
      expect(hero.curves['transform.rot']?.keys.length).toBeGreaterThanOrEqual(2);
      const lastRot = hero.curves['transform.rot']!.keys[hero.curves['transform.rot']!.keys.length - 1].v;
      expect(lastRot).toBeCloseTo(1.0, 2);
      expect(hero.curves.opacity?.keys.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('重叠精灵自动贪心分 lane，且 missing 占位重连时保留 transform/blend/curves', async () => {
    const osb = `[Events]
Sprite,Background,Centre,"sb/a.png",320,240
 F,0,0,4000,0,1
 P,0,0,4000,A
Sprite,Background,Centre,"sb/b.png",100,240
 F,0,1000,3000,1
`;
    const p = createBlankProject();
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);
    const summary = await importOsbIntoProject(api, parseOsb(osb), { playfield: 'widescreen', importMode: 'clips' });
    expect(summary.importedSprites).toBe(2);
    expect(summary.tracksCreated).toBe(2);
    expect(summary.missing).toBe(2);

    ps.project.assets.a_img = { id: 'a_img', kind: 'image', name: 'a.png', size: { w: 854, h: 480 } };
    const relinkRes = await relinkPending(api);
    expect(relinkRes).toEqual({ relinked: 1, remaining: 1 });
    const aClip = ps.project.tracks
      .filter((t) => t.kind === 'visual')
      .flatMap((t) => t.clips)
      .find((c) => c.kind === 'source' && c.source.type === 'image');
    expect(aClip && aClip.kind === 'source' && aClip.blend).toBe('add');
    expect(aClip && aClip.kind === 'source' && aClip.curves.opacity?.keys.length).toBeGreaterThanOrEqual(2);
  });

  it('import-osu 在 importEmbeddedStoryboard 开启时一并导入内嵌故事版', async () => {
    const osuWithSb = `${SAMPLE_OSU}
[Events]
Sprite,Foreground,Centre,"sb/fx.png",320,240
 F,0,1000,3000,0,1
 P,0,1000,3000,A
`;
    const p = createBlankProject();
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);
    const imp = osuPlugin.importers.find((i: { id: string }) => i.id === 'import-osu');
    const res = await imp.run(api, new File([osuWithSb], 'embedded.osu', { type: 'text/plain' }), {
      beatMarksSource: 'bookmarks-timing',
      importKiaiSections: 1,
      bindAudioAndBg: 1,
      importEmbeddedStoryboard: 1,
      importMode: 'clips',
    });
    expect(res.storyboard?.importedSprites).toBe(1);
    const allLabels = ps.project.tracks.flatMap((t) => t.clips.map((c) => c.label));
    expect(allLabels.some((l) => l.includes('fx.png'))).toBe(true);
  });
});

describe('planOsb / buildWhitePixelPng / 真实 createExportOutput 三模式导出', () => {
  it('buildWhitePixelPng 生成合法 PNG（签名 + IHDR + IDAT + IEND）', () => {
    const png = buildWhitePixelPng();
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const text = new TextDecoder('latin1').decode(png);
    expect(text).toContain('IHDR');
    expect(text).toContain('IDAT');
    expect(text).toContain('IEND');
  });

  it('preflight 告警覆盖不支持混合模式、quad/crop/key、EffectClip、转场与未烘焙 algo', () => {
    const p = createBlankProject();
    p.tracks = [
      {
        id: 't1',
        kind: 'visual',
        name: 'V1',
        enabled: true,
        clips: [
          {
            id: 'c_warn',
            kind: 'source',
            label: 'Complex',
            start: 0,
            end: 3,
            fadeSec: 0,
            blend: 'screen',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            quad: { tl: [0, 0], tr: [1, 0], br: [1, 1], bl: [0, 1] },
            crop: { left: 0.1, right: 0, top: 0, bottom: 0 },
            key: { color: '#00ff00', tolerance: 0.2, softness: 0.1, spill: 0 },
            transitionOut: { defId: 'fade', duration: 0.5, values: {} },
            curves: {},
            source: { type: 'algo', generator: 'noise', params: {} },
          },
          {
            id: 'c_eff',
            kind: 'effect',
            label: 'Glow',
            start: 0,
            end: 3,
            fadeSec: 0,
            chain: [],
            curves: {},
          },
        ],
      },
    ];
    const plan = planOsb(p, { bakeMode: 'skip' });
    const codes = new Set(plan.warnings.map((w: { code: string }) => w.code));
    expect(codes.has('unsupported-blend')).toBe(true);
    expect(codes.has('unsupported-quad')).toBe(true);
    expect(codes.has('unsupported-crop')).toBe(true);
    expect(codes.has('unsupported-key')).toBe(true);
    expect(codes.has('unsupported-transition')).toBe(true);
    expect(codes.has('skipped-procedural')).toBe(true);
    expect(codes.has('unsupported-effect-clip')).toBe(true);

    const bakedPlan = planOsb(p, { bakeMode: 'animation', bakeFps: 8, bakeSize: '480x270' });
    // algo 片段 + EffectClip 各生成一份 Animation 请求
    expect(bakedPlan.animationRequests.length).toBe(2);
    expect(bakedPlan.animationRequests[0].frameTimes.length).toBe(24);
  });

  it('export-osb 与 export-otio 通过真实 createExportOutput 在 file / zip / directory 三模式下成功写出', async () => {
    const p = makeRichProject();
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);
    const makeCtx = (output: ReturnType<typeof createExportOutput>['output']) => ({
      signal: new AbortController().signal,
      reportProgress() {},
      assets: {
        meta: (id: string) => p.assets[id] ?? null,
        readBlob: async () => new Blob([new Uint8Array([1, 2, 3, 4])]),
      },
      typography: { rasterizeElement: async () => null },
      eval: {
        curveAt: () => null,
        clipAt: () => null,
        typographyAt: () => null,
      },
      renderFrame: async () => new Blob([buildWhitePixelPng()], { type: 'image/png' }),
      output,
    });

    const osuExporter = osuPlugin.exporters.find((e: { id: string }) => e.id === 'export-osb');
    const otioExporter = otioPlugin.exporters.find((e: { id: string }) => e.id === 'export-otio');

    for (const [label, exp, args, expectPaths] of [
      ['osu', osuExporter, { playfield: 'widescreen', audioOffsetMs: 0, bakeMode: 'skip', bakeFps: '8', bakeSize: '480x270', exportSamples: 1 }, ['Osu Demo.osb', 'sb/pixel.png', 'sb/hero.png', 'sb/hit.wav']],
      ['otio', otioExporter, { includeMedia: 1, bakeProcedural: 'none', bakeTypography: 'none' }, ['Osu Demo.otio', 'media/hero.png']],
    ] as const) {
      // file mode
      let fileSaved: { name: string; bytes: Uint8Array } | null = null;
      const tFile = createExportOutput({
        mode: 'file',
        signal: new AbortController().signal,
        onDownload: async (blob, name) => {
          fileSaved = { name, bytes: new Uint8Array(await blob.arrayBuffer()) };
        },
      });
      await exp.run(api, args, makeCtx(tFile.output));
      expect(fileSaved, `${label} file mode`).not.toBeNull();
      expect(fileSaved!.bytes.length).toBeGreaterThan(10);

      // zip mode
      let zipSaved: { name: string; bytes: Uint8Array } | null = null;
      const tZip = createExportOutput({
        mode: 'zip',
        signal: new AbortController().signal,
        onDownload: async (blob, name) => {
          zipSaved = { name, bytes: new Uint8Array(await blob.arrayBuffer()) };
        },
      });
      await exp.run(api, args, makeCtx(tZip.output));
      expect(zipSaved, `${label} zip mode`).not.toBeNull();
      expect(zipSaved!.bytes[0]).toBe(0x50); // 'P'
      expect(zipSaved!.bytes[1]).toBe(0x4b); // 'K'
      const entries = unzipSync(zipSaved!.bytes);
      for (const expected of expectPaths) {
        expect(entries[expected], `${label} zip missing ${expected}`).toBeDefined();
      }

      // directory mode
      const root = memoryRoot();
      const tDir = createExportOutput({
        mode: 'directory',
        signal: new AbortController().signal,
        dir: root,
      });
      await exp.run(api, args, makeCtx(tDir.output));
      for (const expected of expectPaths) {
        expect(root.inspect(expected), `${label} dir missing ${expected}`).not.toBeNull();
      }
    }
  });

  it('buildMonotonicKeys 对密集重叠时间点保持严格单调不减，parseOsuBeatmap 主 BPM 避开 1 BPM 特效红线', () => {
    const keys = buildMonotonicKeys(
      [
        { tSec: 1.0, v: 0, interp: 'linear' },
        { tSec: 1.0, v: 1, interp: 'linear' },
        { tSec: 1.0005, v: 0.5, interp: 'linear' },
        { tSec: 1.0008, v: 0.8, interp: 'linear' },
      ],
      1.0,
    );
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i].t).toBeGreaterThanOrEqual(keys[i - 1].t);
    }

    const gimmickOsu = `[TimingPoints]
-1,60000,4,1,0,100,1,0
1000,300,4,1,0,100,1,0
[HitObjects]
256,192,60000,1,0,0:0:0:0:
`;
    const parsed = parseOsuBeatmap(gimmickOsu);
    expect(parsed.primaryBeatGrid.bpm).toBe(200);
    expect(parsed.primaryBeatGrid.offset).toBe(1);
  });

  it('readZipEntries 与 import-osz 仅将实际引用的媒体导入素材池并自动绑定', async () => {
    const enc = new TextEncoder();
    const oszBytes = zipSync({
      'map.osu': enc.encode(SAMPLE_OSU),
      'map.osb': enc.encode('[Events]\nSprite,Foreground,Centre,"sb/used.png",320,240\n F,0,0,2000,1\n'),
      'bg.jpg': buildWhitePixelPng(),
      'sb/used.png': buildWhitePixelPng(),
      'unused-hitsound.wav': enc.encode('RIFF0000WAVE'),
    });

    const entries = readZipEntries(oszBytes);
    expect(entries.has('map.osu')).toBe(true);
    expect(new TextDecoder().decode(await entries.get('map.osu')!())).toContain('Test Track');

    const p = createBlankProject();
    const ps = new ProjectStore(p);
    const baseApi = makeRealApi(ps);
    const importedNames: string[] = [];
    const apiWithImport = {
      ...baseApi,
      assets: {
        ...baseApi.assets,
        async import(input: { name: string }) {
          importedNames.push(input.name);
          const id = `imp_${importedNames.length}`;
          const meta = { id, kind: 'image' as const, name: input.name, size: { w: 1, h: 1 } };
          ps.project.assets[id] = meta;
          return meta;
        },
      },
    };

    const oszImp = osuPlugin.importers.find((i: { id: string }) => i.id === 'import-osz');
    const res = await oszImp.run(apiWithImport, new File([oszBytes], 'pack.osz', { type: 'application/octet-stream' }), {
      difficulty: '',
      beatMarksSource: 'bookmarks-timing',
      importKiaiSections: 1,
      importStoryboard: 1,
      importReferencedMedia: 1,
      importMode: 'clips',
      maxSprites: 500,
    });
    expect(res.importedAssets).toBe(2);
    expect(importedNames.sort()).toEqual(['bg.jpg', 'used.png']);
    expect(importedNames).not.toContain('unused-hitsound.wav');
    const imageClips = ps.project.tracks
      .filter((t) => t.kind === 'visual')
      .flatMap((t) => t.clips)
      .filter((c) => c.kind === 'source' && c.source.type === 'image');
    expect(imageClips.length).toBe(2);
  });

  it('import-osz 兼容无扩展名精灵路径、子目录同名文件隔离及 1x1 像素着色转纯色片段', async () => {
    const enc = new TextEncoder();
    const osbText = [
      '[Events]',
      // 1x1 像素背景着深灰并半透明：应转为 solid #0e0e0e 而非白图
      'Sprite,Background,Centre,"sb/q.png",320,240',
      ' C,0,500,500,14,14,14',
      ' V,0,500,4000,854,480',
      ' F,0,500,4000,0.5',
      // 省略 .png 扩展名的精灵
      'Sprite,Foreground,Centre,"mania-note-2",320,240',
      ' F,0,1000,2000,1',
      // 不同子目录下的同名文件
      'Sprite,Foreground,Centre,"sb/f/break/3042.png",320,240',
      ' F,0,2000,3000,1',
      'Sprite,Foreground,Centre,"sb/f/verse/3042.png",320,240',
      ' F,0,3000,4000,1',
    ].join('\n');
    const oszBytes = zipSync({
      'map.osu': enc.encode(SAMPLE_OSU),
      'map.osb': enc.encode(osbText),
      'bg.jpg': buildWhitePixelPng(),
      'sb/q.png': buildWhitePixelPng(),
      'mania-note-2.png': buildWhitePixelPng(),
      'sb/f/break/3042.png': buildWhitePixelPng(),
      'sb/f/verse/3042.png': buildWhitePixelPng(),
    });

    const p = createBlankProject();
    const ps = new ProjectStore(p);
    const baseApi = makeRealApi(ps);
    const importedNames: string[] = [];
    const apiWithImport = {
      ...baseApi,
      assets: {
        ...baseApi.assets,
        async import(input: { name: string }) {
          importedNames.push(input.name);
          const id = `imp_${importedNames.length}`;
          const size = input.name.endsWith('q.png') ? { w: 1, h: 1 } : { w: 64, h: 64 };
          const meta = { id, kind: 'image' as const, name: input.name, size };
          ps.project.assets[id] = meta;
          return meta;
        },
      },
    };

    const oszImp = osuPlugin.importers.find((i: { id: string }) => i.id === 'import-osz');
    const res = await oszImp.run(apiWithImport, new File([oszBytes], 'edge.osz', { type: 'application/octet-stream' }), {
      difficulty: '',
      beatMarksSource: 'none',
      importKiaiSections: 0,
      importStoryboard: 1,
      importReferencedMedia: 1,
      importMode: 'clips',
      maxSprites: 500,
    });
    expect(res.storyboard.missing).toBe(0);
    expect(importedNames).toContain('sb/f/break/3042.png');
    expect(importedNames).toContain('sb/f/verse/3042.png');
    expect(importedNames).toContain('mania-note-2.png');

    const visualClips = ps.project.tracks.filter((t) => t.kind === 'visual').flatMap((t) => t.clips);
    const solidQ = visualClips.find((c) => c.kind === 'source' && c.source.type === 'solid' && c.label === 'q.png');
    expect(solidQ).toBeTruthy();
    if (solidQ && solidQ.kind === 'source' && solidQ.source.type === 'solid') {
      expect(solidQ.source.color).toBe('#0e0e0e');
      expect(solidQ.opacity).toBeCloseTo(0.5, 2);
    }
  });

  it('importOsbIntoProject 严格保留 .osb 声明层级（后声明文字不会被先声明背景块遮挡）并换算非 Centre 原点', async () => {
    const p = createBlankProject();
    p.assets = {
      a_early: { id: 'a_early', kind: 'image', name: 'early.png', size: { w: 100, h: 100 } },
      a_bg: { id: 'a_bg', kind: 'image', name: 'bgblock.png', size: { w: 100, h: 100 } },
      a_text: { id: 'a_text', kind: 'image', name: 'lyric.png', size: { w: 100, h: 100 } },
    };
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);

    // 1) early (0..5s) 占 lane 0
    // 2) bgblock (4..20s) 与 early 重叠，占 lane 1（高于 lane 0）
    // 3) lyric (10..15s) 声明在 bgblock 之后且与 bgblock 重叠，不得复用已空出的 lane 0，必须落在 lane 2（高于 bgblock）
    const osb = [
      '[Events]',
      'Sprite,Background,Centre,"early.png",320,240',
      ' F,0,0,5000,1',
      'Sprite,Background,Centre,"bgblock.png",320,240',
      ' F,0,4000,20000,1',
      'Sprite,Background,TopLeft,"lyric.png",100,100',
      ' F,0,10000,15000,1',
    ].join('\n');

    await importOsbIntoProject(api, parseOsb(osb), { playfield: 'standard', importMode: 'clips' });
    const visualTracks = ps.project.tracks.filter((t) => t.kind === 'visual');
    const trackIdxOf = (label: string) => visualTracks.findIndex((t) => t.clips.some((c) => c.label === label));
    // Artmatic 中 tracks[0] 在最前景：后声明的 lyric 索引必须小于 bgblock
    expect(trackIdxOf('lyric.png')).toBeLessThan(trackIdxOf('bgblock.png'));
    expect(trackIdxOf('bgblock.png')).toBeLessThan(trackIdxOf('early.png'));

    // TopLeft 原点 (100, 100) + 100x100 图 → 中心在 osu (150, 150) → standard 640x480 UV (150/640, 1 - 150/480)
    const lyricClip = visualTracks[trackIdxOf('lyric.png')]!.clips.find((c) => c.label === 'lyric.png')!;
    if (lyricClip.kind === 'source') {
      expect(lyricClip.transform.x).toBeCloseTo(150 / 640, 3);
      expect(lyricClip.transform.y).toBeCloseTo(1 - 150 / 480, 3);
    }
  });

  it('对齐 osu!lazer：endTime 钳制不小于 startTime、L,t,0 展开一次、跳过 Fail 层与恒定透明精灵', async () => {
    const parsed = parseOsb([
      '[Events]',
      'Sprite,Background,Centre,"clamp.png",320,240',
      ' F,0,91558,0,1',
      'Sprite,Background,Centre,"loop0.png",320,240',
      ' L,500,0',
      '  F,0,0,1000,1',
      'Sprite,Fail,Centre,"fail.png",320,240',
      ' F,0,0,2000,1',
      'Sprite,Background,Centre,"hidden.png",320,240',
      ' F,0,0,0,0',
    ].join('\n'));

    const clampSp = parsed.sprites.find((s: { path: string }) => s.path === 'clamp.png')!;
    expect(clampSp.commands[0]!.startTime).toBe(91558);
    expect(clampSp.commands[0]!.endTime).toBe(91558);

    const loop0Sp = parsed.sprites.find((s: { path: string }) => s.path === 'loop0.png')!;
    expect(loop0Sp.commands).toHaveLength(1);
    expect(loop0Sp.minStartMs).toBe(500);
    expect(loop0Sp.maxEndMs).toBe(1500);

    const p = createBlankProject();
    p.assets = {
      a_loop: { id: 'a_loop', kind: 'image', name: 'loop0.png', size: { w: 100, h: 100 } },
      a_fail: { id: 'a_fail', kind: 'image', name: 'fail.png', size: { w: 100, h: 100 } },
      a_hidden: { id: 'a_hidden', kind: 'image', name: 'hidden.png', size: { w: 100, h: 100 } },
    };
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);
    await importOsbIntoProject(api, parsed, { playfield: 'standard', importMode: 'clips' });
    const labels = ps.project.tracks
      .filter((t) => t.kind === 'visual')
      .flatMap((t) => t.clips)
      .map((c) => c.label);
    expect(labels).toContain('loop0.png');
    expect(labels).not.toContain('fail.png');
    expect(labels).not.toContain('hidden.png');
  });

  it('importMode="typography" 将重叠与加法精灵压缩至低轨道，并支持超 20 关键帧 CSS @keyframes', async () => {
    const p = createBlankProject();
    p.assets = {
      a_bg: { id: 'a_bg', kind: 'image', name: 'bg.png', size: { w: 854, h: 480 } },
      a_fg: { id: 'a_fg', kind: 'image', name: 'fg.png', size: { w: 120, h: 120 } },
      a_add: { id: 'a_add', kind: 'image', name: 'glow.png', size: { w: 100, h: 100 } },
    };
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);

    const manyMoves = Array.from({ length: 26 }, (_, i) => ` MX,0,${i * 200},${(i + 1) * 200},${100 + i * 10},${110 + i * 10}`);
    const osb = [
      '[Events]',
      'Sprite,Background,Centre,"bg.png",320,240',
      ' F,0,0,5000,1',
      'Sprite,Foreground,Centre,"fg.png",320,240',
      ' F,0,0,6000,1',
      ' R,0,0,0,1.5708',
      ...manyMoves,
      'Sprite,Foreground,Centre,"glow.png",320,240',
      ' F,0,1000,4000,0.8',
      ' P,0,1000,4000,A',
      'Sprite,Foreground,Centre,"pixel.png",320,240',
      ' C,0,500,500,255,0,0',
      ' V,0,500,3000,200,100',
    ].join('\n');

    const res = await importOsbIntoProject(api, parseOsb(osb), { playfield: 'widescreen', importMode: 'typography' });
    expect(res.mode).toBe('typography');
    expect(res.importedSprites).toBe(4);
    expect(res.missing).toBe(0);

    const visualTracks = ps.project.tracks.filter((t) => t.kind === 'visual');
    // 新增 Background + Foreground + Additive = 3 轨（加上空白工程原有 V1）
    expect(res.tracksCreated).toBe(3);
    const addTrack = visualTracks.find((t) => t.name === 'Additive')!;
    expect(addTrack).toBeTruthy();
    expect(addTrack.clips[0]!.kind === 'source' && addTrack.clips[0]!.blend).toBe('add');
    if (addTrack.clips[0]!.kind === 'source' && addTrack.clips[0]!.source.type === 'text') {
      const addEl = addTrack.clips[0]!.source.doc.elements[0]!;
      // 外层动画门控 opacity 时，内层 el.opacity 必须保持 1，避免父子相乘导致永久透明或平方变暗。
      expect(addEl.opacity).toBe(1);
      expect(addEl.animations.some((a) => a.kind === 'tracks' && a.prop === 'opacity')).toBe(true);
    }

    const fgTrack = visualTracks.find((t) => t.name === 'Foreground')!;
    const fgClip = fgTrack.clips[0]!;
    expect(fgClip.kind === 'source' && fgClip.source.type === 'text').toBe(true);
    if (fgClip.kind === 'source' && fgClip.source.type === 'text') {
      expect(fgClip.source.doc.size).toEqual({ w: 854, h: 480 });
      expect(fgClip.source.doc.elements).toHaveLength(2);
      const fgEl = fgClip.source.doc.elements[0]!;
      expect(fgEl.kind).toBe('image');
      // frame.rot 以弧度存储（osu! R=1.5708 CW → +1.5708 rad，而非 90°）。
      expect(fgEl.frame.rot).toBeCloseTo(1.5708, 3);
      // 超过 20 关键帧的 MX 轨道应生成 custom css @keyframes 动画
      expect(fgEl.animations.some((a) => a.kind === 'custom' && a.css.includes('@keyframes'))).toBe(true);
      const solidEl = fgClip.source.doc.elements[1]!;
      expect(solidEl.kind).toBe('shape');
      // 延迟出现的纯色块必须保持 el.opacity === 1，由 opacity 动画控制出现时刻。
      expect(solidEl.opacity).toBe(1);
      expect(solidEl.animations.some((a) => a.kind === 'tracks' && a.prop === 'opacity')).toBe(true);
    }
  });

  it('planOsb / export-osb 修复：z 序反转、Animation F endMs、subtitle 无双重变换、排版元素定位/空图剔除/动画烘焙、EffectClip 烘焙', async () => {
    const p = createBlankProject();
    p.fps = 30;
    p.resolution = { w: 1280, h: 720 };
    p.duration = 6;
    const staticDoc = createTypographyDocument({ w: 1280, h: 720 });
    staticDoc.elements = [
      {
        id: 'el_ok',
        kind: 'shape',
        name: 'Box',
        shape: 'rect',
        frame: { x: 100, y: 100, w: 200, h: 100, rot: 25 },
        opacity: 0.5,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#ffffff' },
        stroke: null,
        animations: [],
      },
      {
        id: 'el_null',
        kind: 'shape',
        name: 'Empty',
        shape: 'rect',
        frame: { x: 0, y: 0, w: 50, h: 50, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'none' },
        stroke: null,
        animations: [],
      },
    ];
    const animDoc = createTypographyDocument({ w: 1280, h: 720 });
    animDoc.elements = [
      {
        id: 'el_anim',
        kind: 'shape',
        name: 'Spin',
        shape: 'rect',
        frame: { x: 200, y: 200, w: 100, h: 100, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#ff0000' },
        stroke: null,
        animations: [{ kind: 'preset', id: 'a1', preset: 'fade-in', duration: 1, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both' }],
      },
    ];

    p.tracks = [
      // tracks[0] 是最前景（Overlay）
      {
        id: 't_top',
        kind: 'visual',
        name: 'LayerTop',
        enabled: true,
        clips: [
          {
            id: 'c_eff',
            kind: 'effect',
            label: 'FX',
            start: 0,
            end: 2,
            fadeSec: 0,
            chain: [],
            curves: {},
          },
          {
            id: 'c_sub',
            kind: 'source',
            label: 'Sub',
            start: 2,
            end: 4,
            fadeSec: 0,
            blend: 'normal',
            opacity: 0.9,
            fit: 'contain',
            transform: { x: 0.2, y: 0.8, sx: 2, sy: 2, rot: 0.5 },
            curves: {},
            source: { type: 'subtitle', text: 'Line', style: defaultSubtitleStyle() },
          },
        ],
      },
      // tracks[1] 是中景（Foreground）
      {
        id: 't_mid',
        kind: 'visual',
        name: 'LayerMid',
        enabled: true,
        clips: [
          {
            id: 'c_typo_static',
            kind: 'source',
            label: 'TypoStatic',
            start: 0,
            end: 2,
            fadeSec: 0,
            blend: 'normal',
            opacity: 0.8,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: staticDoc },
          },
          {
            id: 'c_typo_anim',
            kind: 'source',
            label: 'TypoAnim',
            start: 2,
            end: 3,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: animDoc },
          },
        ],
      },
      // tracks[2] 是最底（Background）
      {
        id: 't_bot',
        kind: 'visual',
        name: 'LayerBot',
        enabled: true,
        clips: [
          {
            id: 'c_algo',
            kind: 'source',
            label: 'BG',
            start: 0,
            end: 3,
            fadeSec: 0,
            blend: 'normal',
            opacity: 0.7,
            fit: 'stretch',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'algo', generator: 'noise', params: {} },
          },
        ],
      },
    ];

    const plan = planOsb(p, { playfield: 'widescreen', bakeMode: 'animation', bakeFps: 4, bakeSize: '480x270', bundle: true });
    // Z 序：底层 Background -> 中层 Foreground -> 顶层 Overlay
    const bgSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_algo')!;
    expect(bgSp.layer).toBe('Background');
    expect(bgSp.commands.some((c: string) => c.includes('F,0,0,3000,0.7'))).toBe(true);

    const effSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_eff')!;
    expect(effSp.layer).toBe('Overlay');
    const effReq = plan.animationRequests.find((r: { clipId: string }) => r.clipId === 'c_eff')!;
    expect(effReq.trackId).toBeNull();

    const subSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_sub')!;
    expect(subSp.layer).toBe('Overlay');
    expect(subSp.x).toBe(320);
    expect(subSp.y).toBe(240);
    expect(subSp.commands.some((c: string) => c.startsWith(' R,'))).toBe(false);
    expect(subSp.commands.some((c: string) => c.includes('F,0,2000,4000,0.9'))).toBe(true);

    const staticSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_ok')!;
    expect(staticSp.layer).toBe('Foreground');
    // 纯色矩形直接复用 pixel.png + C + V，并应用自身 frame.rot 与 el.opacity * clip.opacity
    expect(staticSp.path).toBe('sb/pixel.png');
    expect(staticSp.commands.some((c: string) => c.startsWith(' C,'))).toBe(true);
    expect(staticSp.commands.some((c: string) => c.startsWith(' R,'))).toBe(true);
    expect(staticSp.commands.some((c: string) => c.includes('F,0,0,2000,0.4'))).toBe(true);

    const animSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_typo_anim')!;
    expect(animSp.kind).toBe('animation');

    // export-osb run() 剔除 rasterizeElement 返回 null 的悬空 Sprite，并用 res.box 重算中心
    const ps = new ProjectStore(p);
    const api = makeRealApi(ps);
    const seenOnlyTrack: Array<string | undefined> = [];
    let zipBytes = new Uint8Array();
    const out = createExportOutput({
      mode: 'zip',
      signal: new AbortController().signal,
      onDownload: async (blob) => {
        zipBytes = new Uint8Array(await blob.arrayBuffer());
      },
    });
    const exp = osuPlugin.exporters.find((e: { id: string }) => e.id === 'export-osb');
    await exp.run(
      api,
      { playfield: 'widescreen', audioOffsetMs: 0, bakeMode: 'animation', bakeFps: '4', bakeSize: '480x270', exportSamples: 0 },
      {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        typography: {
          rasterizeElement: async (_cid: string, eid: string) => {
            if (eid === 'el_null') return null;
            return {
              blob: new Blob([buildWhitePixelPng()], { type: 'image/png' }),
              box: { x: 300, y: 180, w: 100, h: 120 },
            };
          },
        },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        renderFrame: async (_t: number, ro: { onlyTrackId?: string }) => {
          seenOnlyTrack.push(ro?.onlyTrackId);
          return new Blob([buildWhitePixelPng()], { type: 'image/png' });
        },
        output: out.output,
      },
    );
    const zipEntries = unzipSync(zipBytes);
    const osbOut = new TextDecoder().decode(zipEntries[Object.keys(zipEntries).find((k) => k.endsWith('.osb'))!]);
    expect(osbOut).not.toContain('el_null');
    expect(seenOnlyTrack).toContain(undefined);
  });

  it('排版直译原生 .osb：图片/纯色复用、文字 static:true 动画、超 20 帧 CSS 往返、不可直译回退与镜头采样', async () => {
    const p = createBlankProject();
    p.fps = 30;
    p.resolution = { w: 854, h: 480 };
    p.duration = 6;
    p.assets = {
      img_card: { id: 'img_card', kind: 'image', name: 'card.png', size: { w: 200, h: 100 } },
    };

    const doc = createTypographyDocument({ w: 854, h: 480 });
    doc.background = { kind: 'solid', color: '#112233' };
    doc.elements = [
      {
        id: 'el_img',
        kind: 'image',
        name: 'Card',
        assetId: 'img_card',
        fit: 'fill',
        frame: { x: 100, y: 100, w: 200, h: 100, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        flipX: true,
        animations: [
          { id: 'ax', kind: 'tracks', prop: 'x', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 100 }] },
          { id: 'ay', kind: 'tracks', prop: 'y', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 50 }] },
          { id: 'asx', kind: 'tracks', prop: 'sx', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 1 }, { t: 2, v: 1.5 }] },
          { id: 'asy', kind: 'tracks', prop: 'sy', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 1 }, { t: 2, v: 2 }] },
          { id: 'ar', kind: 'tracks', prop: 'rot', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 90 }] },
          { id: 'ao', kind: 'tracks', prop: 'opacity', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 1 }] },
        ],
      },
      {
        id: 'el_rect',
        kind: 'shape',
        name: 'Bar',
        shape: 'rect',
        frame: { x: 20, y: 40, w: 120, h: 30, rot: 0 },
        opacity: 0.9,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#ff8800' },
        stroke: null,
        animations: [],
      },
      {
        id: 'el_txt',
        kind: 'text',
        name: 'Title',
        frame: { x: 300, y: 200, w: 240, h: 60, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        runs: [{ text: 'Hello' }],
        autoHeight: true,
        style: {
          fontFamily: 'sans-serif',
          fontSize: 32,
          fontWeight: 700,
          fontStyle: 'normal',
          letterSpacing: 0,
          lineHeight: 1.2,
          color: '#ffffff',
          align: 'left',
          vAlign: 'top',
          textDecoration: 'none',
          textTransform: 'none',
          writingMode: 'horizontal-tb',
        },
        animations: [
          { id: 'ty', kind: 'tracks', prop: 'y', duration: 2, delay: 0, easing: 'ease-out', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: -20 }, { t: 2, v: 0 }] },
          { id: 'to', kind: 'tracks', prop: 'opacity', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 1 }] },
        ],
      },
    ];

    p.tracks = [
      {
        id: 't_main',
        kind: 'visual',
        name: 'Foreground',
        enabled: true,
        clips: [
          {
            id: 'c_rich_typo',
            kind: 'source',
            label: 'RichTypo',
            start: 1,
            end: 4,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc },
          },
        ],
      },
    ];

    const plan = planOsb(p, { playfield: 'widescreen', bakeMode: 'animation', bundle: true });
    expect(plan.animationRequests).toHaveLength(0);
    expect(plan.needsWhitePixel).toBe(true);
    // 只有 el_txt 需要光栅化，el_img 和 el_rect 直接复用
    expect(plan.typographyRequests).toHaveLength(1);
    expect(plan.typographyRequests[0]!.elementId).toBe('el_txt');
    expect(plan.typographyRequests[0]!.static).toBe(true);

    const imgSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_img')!;
    expect(imgSp.path).toBe('sb/card.png');
    expect(imgSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);
    expect(imgSp.commands.some((c: string) => c.startsWith(' MY,'))).toBe(true);
    expect(imgSp.commands.some((c: string) => c.startsWith(' V,'))).toBe(true);
    expect(imgSp.commands.some((c: string) => c.startsWith(' R,'))).toBe(true);
    expect(imgSp.commands.some((c: string) => c.startsWith(' F,'))).toBe(true);
    expect(imgSp.commands.some((c: string) => c.endsWith(',H'))).toBe(true);

    const rectSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_rect')!;
    expect(rectSp.path).toBe('sb/pixel.png');
    expect(rectSp.commands.some((c: string) => c.includes('C,0,1000,,255,136,0'))).toBe(true);

    const txtSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_txt')!;
    expect(txtSp.commands.some((c: string) => c.startsWith(' MY,4,'))).toBe(true);
    expect(txtSp.commands.some((c: string) => c.startsWith(' F,'))).toBe(true);

    // file 模式下纯可复用元素仍可导出
    const filePlan = planOsb(p, { playfield: 'widescreen', bakeMode: 'skip', bundle: false });
    expect(filePlan.sprites.some((s: { elementId?: string }) => s.elementId === 'el_img')).toBe(true);
    expect(filePlan.warnings.some((w: { code: string }) => w.code === 'typography-requires-bundle')).toBe(true);

    // 完整往返：.osb（超 20 帧 MX）→ importMode="typography"（生成 custom CSS @keyframes）→ planOsb → emitOsb → parseOsb
    const rtProj = createBlankProject();
    rtProj.assets = { a_fg: { id: 'a_fg', kind: 'image', name: 'fg.png', size: { w: 100, h: 100 } } };
    const rtStore = new ProjectStore(rtProj);
    const rtApi = makeRealApi(rtStore);
    const manyMoves = Array.from({ length: 24 }, (_, i) => ` MX,0,${i * 150},${(i + 1) * 150},${100 + i * 10},${110 + i * 10}`);
    const srcOsb = ['[Events]', 'Sprite,Foreground,Centre,"fg.png",320,240', ' F,0,0,4000,1', ...manyMoves].join('\n');
    await importOsbIntoProject(rtApi, parseOsb(srcOsb), { playfield: 'widescreen', importMode: 'typography' });
    const rtPlan = planOsb(rtStore.project, { playfield: 'widescreen', bakeMode: 'animation', bundle: true });
    expect(rtPlan.animationRequests).toHaveLength(0);
    const rtOsbText = emitOsb(rtPlan);
    const rtParsed = parseOsb(rtOsbText);
    const rtFg = rtParsed.sprites.find((s: { path: string }) => s.path.includes('fg.png'))!;
    expect(rtFg).toBeTruthy();
    expect(rtFg.commands.filter((c: { type: string }) => c.type === 'MX').length).toBeGreaterThanOrEqual(20);

    // blur 降级告警但保持原生直译；doc.scripts 才触发整片段回退烘焙
    const blurDoc = createTypographyDocument({ w: 854, h: 480 });
    blurDoc.elements = [
      {
        id: 'el_blur',
        kind: 'shape',
        name: 'Blur',
        shape: 'rect',
        frame: { x: 10, y: 10, w: 50, h: 50, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        blur: 8,
        fill: { kind: 'solid', color: '#ffffff' },
        stroke: null,
        animations: [],
      },
    ];
    const blurProj = createBlankProject();
    blurProj.tracks = [
      {
        id: 't1',
        kind: 'visual',
        name: 'V1',
        enabled: true,
        clips: [
          {
            id: 'c_blur',
            kind: 'source',
            label: 'Blur',
            start: 0,
            end: 2,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: blurDoc },
          },
        ],
      },
    ];
    const blurPlan = planOsb(blurProj, { bakeMode: 'animation', bundle: true });
    expect(blurPlan.animationRequests).toHaveLength(0);
    expect(blurPlan.warnings.some((w: { code: string }) => w.code === 'unsupported-blur')).toBe(true);

    const badDoc = createTypographyDocument({ w: 854, h: 480 });
    badDoc.scripts = [{ id: 'sc1', name: 'anim', enabled: true, code: 'return {}' }];
    badDoc.elements = [];
    const badProj = createBlankProject();
    badProj.tracks = [
      {
        id: 't1',
        kind: 'visual',
        name: 'V1',
        enabled: true,
        clips: [
          {
            id: 'c_bad',
            kind: 'source',
            label: 'Bad',
            start: 0,
            end: 2,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: badDoc },
          },
        ],
      },
    ];
    expect(planOsb(badProj, { bakeMode: 'animation', bundle: true }).animationRequests).toHaveLength(1);
    expect(
      planOsb(badProj, { bakeMode: 'skip', bundle: true }).warnings.some((w: { code: string }) => w.code === 'typography-non-translatable'),
    ).toBe(true);

    // 镜头动画采样
    const camDoc = createTypographyDocument({ w: 854, h: 480 });
    camDoc.animations = [
      { id: 'cam_x', kind: 'tracks', prop: 'camera.x', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 120 }] },
    ];
    camDoc.elements = [
      {
        id: 'el_cam',
        kind: 'shape',
        name: 'CamRect',
        shape: 'rect',
        frame: { x: 100, y: 100, w: 80, h: 80, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#00ff88' },
        stroke: null,
        animations: [],
      },
    ];
    const camProj = createBlankProject();
    camProj.tracks = [
      {
        id: 't1',
        kind: 'visual',
        name: 'V1',
        enabled: true,
        clips: [
          {
            id: 'c_cam',
            kind: 'source',
            label: 'Cam',
            start: 0,
            end: 2,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: camDoc },
          },
        ],
      },
    ];
    const camPlan = planOsb(camProj, {
      playfield: 'widescreen',
      bakeMode: 'animation',
      bundle: true,
      evalApi: {
        curveAt: () => null,
        clipAt: () => null,
        typographyAt: (_cid: string, tSec: number) => ({
          clipId: 'c_cam',
          localT: tSec,
          size: { w: 854, h: 480 },
          elements: [
            {
              id: 'el_cam',
              kind: 'shape',
              visible: true,
              opacity: 1,
              frame: { x: 100 + tSec * 60, y: 100, w: 80, h: 80, rot: 0 },
            },
          ],
        }),
      },
    });
    const camSp = camPlan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_cam')!;
    expect(camSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);
    expect(camSp.commands.some((c: string) => c.startsWith(' V,'))).toBe(true);
  });

  it('渐进式直译：clip-path inset 揭露、letter-spacing 逐字符拆分、transform/skew 降级、EffectClip 透明叠加与按轨层级', () => {
    const p = createBlankProject();
    p.resolution = { w: 854, h: 480 };
    p.duration = 25;

    const progDoc = createTypographyDocument({ w: 854, h: 480 });
    progDoc.elements = [
      {
        id: 'el_wipe',
        kind: 'shape',
        name: 'Wipe',
        shape: 'rect',
        frame: { x: 100, y: 100, w: 200, h: 40, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#ffffff' },
        stroke: null,
        animations: [
          {
            id: 'a_cp',
            kind: 'tracks',
            prop: 'clip-path',
            duration: 1,
            delay: 0,
            easing: 'linear',
            iterations: 1,
            direction: 'normal',
            fill: 'both',
            target: 'box',
            keys: [
              { t: 0, v: 'inset(0 100% 0 0)' },
              { t: 1, v: 'inset(0 0% 0 0)' },
            ],
          },
        ],
      },
      {
        id: 'el_css_wipe',
        kind: 'shape',
        name: 'CssWipe',
        shape: 'rect',
        frame: { x: 100, y: 200, w: 200, h: 40, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#00aaff' },
        stroke: null,
        animations: [
          {
            id: 'a_csw',
            kind: 'custom',
            css: '@keyframes wp{0%{clip-path:inset(0 100% 0 0)}100%{clip-path:inset(0 0 0 0)}}',
            animation: 'wp 0.5s ease-out 0s 1 normal both',
            duration: 0.5,
            delay: 0,
            easing: 'ease-out',
            iterations: 1,
            direction: 'normal',
            fill: 'both',
            target: 'box',
          },
        ],
      },
      {
        id: 'el_skew',
        kind: 'shape',
        name: 'Skew',
        shape: 'rect',
        frame: { x: 200, y: 300, w: 100, h: 30, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '#ffaa00' },
        stroke: null,
        animations: [
          {
            id: 'a_sk',
            kind: 'tracks',
            prop: 'transform',
            duration: 1,
            delay: 0,
            easing: 'linear',
            iterations: 1,
            direction: 'normal',
            fill: 'both',
            target: 'box',
            keys: [
              { t: 0, v: 'skewX(-12deg) translateX(-40px)' },
              { t: 1, v: 'skewX(0deg) translateX(0)' },
            ],
          },
        ],
      },
      {
        id: 'el_ls',
        kind: 'text',
        name: 'Lockup',
        frame: { x: 100, y: 360, w: 500, h: 80, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        autoHeight: false,
        runs: [
          { text: 'ab', style: { color: '#ff0000' } },
          { text: ';', style: { color: '#0000ff' } },
        ],
        style: {
          fontFamily: 'monospace',
          fontSize: 48,
          fontWeight: 700,
          fontStyle: 'normal',
          letterSpacing: 0,
          lineHeight: 1.1,
          color: '#ffffff',
          align: 'left',
          vAlign: 'middle',
          textDecoration: 'none',
          textTransform: 'none',
          writingMode: 'horizontal-tb',
        },
        animations: [
          {
            id: 'a_ls',
            kind: 'tracks',
            prop: 'letter-spacing',
            duration: 2,
            delay: 0,
            easing: 'ease-out',
            iterations: 1,
            direction: 'normal',
            fill: 'both',
            target: 'box',
            keys: [{ t: 0, v: 20 }, { t: 2, v: 0 }],
          },
        ],
      },
    ];

    p.tracks = [
      // 顶层字幕轨（Overlay）
      {
        id: 't_sub',
        kind: 'visual',
        name: 'Overlay',
        enabled: true,
        clips: [],
      },
      // 中层排版 + EffectClip（Foreground）
      {
        id: 't_mid',
        kind: 'visual',
        name: 'Foreground',
        enabled: true,
        clips: [
          {
            id: 'c_prog',
            kind: 'source',
            label: 'Prog',
            start: 0,
            end: 4,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc: progDoc },
          },
          {
            id: 'c_grade',
            kind: 'effect',
            label: 'Finish',
            start: 0,
            end: 20,
            fadeSec: 0,
            chain: [
              { instanceId: 'f1', defId: 'color-correction', enabled: true, values: {} },
              { instanceId: 'f2', defId: 'vignette', enabled: true, values: {} },
              { instanceId: 'f3', defId: 'grain', enabled: true, values: {} },
            ],
            curves: {},
          },
          {
            id: 'c_glitch',
            kind: 'effect',
            label: 'Glitch',
            start: 5,
            end: 6.2,
            fadeSec: 0,
            chain: [{ instanceId: 'g1', defId: 'stylize-glitch', enabled: true, values: {} }],
            curves: {},
          },
        ],
      },
      {
        id: 't_bg',
        kind: 'visual',
        name: 'Background',
        enabled: true,
        clips: [],
      },
    ];

    const plan = planOsb(p, { playfield: 'widescreen', bakeMode: 'animation', bundle: true });
    const wipeSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_wipe')!;
    expect(wipeSp.commands.some((c: string) => c.startsWith(' V,'))).toBe(true);
    expect(wipeSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);
    expect(wipeSp.commands.some((c: string) => c.startsWith(' F,'))).toBe(true);

    const cssWipeSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_css_wipe')!;
    expect(cssWipeSp.commands.some((c: string) => c.startsWith(' V,'))).toBe(true);
    expect(cssWipeSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);

    const skewSp = plan.sprites.find((s: { elementId?: string }) => s.elementId === 'el_skew')!;
    expect(skewSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);
    expect(plan.warnings.some((w: { code: string }) => w.code === 'unsupported-transform-fn')).toBe(true);

    // letter-spacing 拆出 3 个非空字符精灵并保留各自颜色
    expect(plan.glyphRequests).toHaveLength(3);
    expect(plan.glyphRequests.map((g: { ch: string; color: string }) => `${g.ch}:${g.color}`)).toEqual([
      'a:#ff0000',
      'b:#ff0000',
      ';:#0000ff',
    ]);

    // Finish 调色轨生成透明叠加层而不产生动画帧；短时 Glitch 留在 Foreground 层
    expect(plan.fxRequests.map((r: { kind: string }) => r.kind)).toEqual(['vignette', 'grain']);
    expect(plan.animationRequests).toHaveLength(1);
    const glitchSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_glitch')!;
    expect(glitchSp.layer).toBe('Foreground');
  });

  it('泛化能力：参数化 fx 叠加层（强度/间距/additive）、letter-spacing 叠合元素变换与 flipX', () => {
    const p = createBlankProject();
    p.resolution = { w: 854, h: 480 };
    p.duration = 10;

    const doc = createTypographyDocument({ w: 854, h: 480 });
    doc.elements = [
      {
        id: 'el_ls_xf',
        kind: 'text',
        name: 'Combo',
        frame: { x: 100, y: 200, w: 400, h: 80, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        flipX: true,
        autoHeight: false,
        runs: [{ text: 'hi', style: { color: '#ffffff' } }],
        style: {
          fontFamily: 'sans-serif',
          fontSize: 40,
          fontWeight: 700,
          fontStyle: 'normal',
          letterSpacing: 0,
          lineHeight: 1.2,
          color: '#ffffff',
          align: 'center',
          vAlign: 'middle',
          textDecoration: 'none',
          textTransform: 'none',
          writingMode: 'horizontal-tb',
        },
        animations: [
          { id: 'ls', kind: 'tracks', prop: 'letter-spacing', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 4 }, { t: 2, v: 20 }] },
          { id: 'py', kind: 'tracks', prop: 'y', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 40 }] },
          { id: 'psx', kind: 'tracks', prop: 'sx', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 1 }, { t: 2, v: 1.5 }] },
          { id: 'pr', kind: 'tracks', prop: 'rot', duration: 2, delay: 0, easing: 'linear', iterations: 1, direction: 'normal', fill: 'both', target: 'box', keys: [{ t: 0, v: 0 }, { t: 2, v: 30 }] },
        ],
      },
    ];

    p.tracks = [
      {
        id: 't1',
        kind: 'visual',
        name: 'Foreground',
        enabled: true,
        clips: [
          {
            id: 'c_combo',
            kind: 'source',
            label: 'Combo',
            start: 0,
            end: 3,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc },
          },
          {
            id: 'c_fx_a',
            kind: 'effect',
            label: 'FxA',
            start: 0,
            end: 3,
            fadeSec: 0,
            chain: [
              { instanceId: 'v1', defId: 'vignette', enabled: true, values: { size: 0.2, amount: 0.8 } },
              { instanceId: 's1', defId: 'scanlines', enabled: true, values: { intensity: 0.4, spacing: 4 } },
              { instanceId: 'g1', defId: 'grain', enabled: true, values: { amount: 0.5, rgb: 0, blendMode: 'additive' } },
            ],
            curves: {},
          },
          {
            id: 'c_fx_b',
            kind: 'effect',
            label: 'FxB',
            start: 3,
            end: 6,
            fadeSec: 0,
            chain: [
              { instanceId: 'v2', defId: 'vignette', enabled: true, values: { size: 0.9, amount: 0.3 } },
            ],
            curves: {},
          },
        ],
      },
    ];

    const plan = planOsb(p, { playfield: 'widescreen', bakeMode: 'skip', bundle: true });
    // 不同参数生成不同 fx 路径，additive grain 输出 P,...,A
    expect(plan.fxRequests.map((r: { path: string }) => r.path)).toEqual([
      'sb/fx_vignette_s20_a80.png',
      'sb/fx_scanlines_i40_g4.png',
      'sb/fx_grain_a50_rgb0.png',
      'sb/fx_vignette_s90_a30.png',
    ]);
    const grainSp = plan.sprites.find((s: { path: string }) => s.path === 'sb/fx_grain_a50_rgb0.png')!;
    expect(grainSp.commands.some((c: string) => c.endsWith(',A'))).toBe(true);

    // letter-spacing + y/sx/rot/flipX 叠合输出完整变换指令
    const gSp = plan.sprites.find((s: { path: string }) => s.path.startsWith('sb/glyph_'))!;
    expect(gSp.commands.some((c: string) => c.startsWith(' MX,'))).toBe(true);
    expect(gSp.commands.some((c: string) => c.startsWith(' MY,'))).toBe(true);
    expect(gSp.commands.some((c: string) => c.startsWith(' V,'))).toBe(true);
    expect(gSp.commands.some((c: string) => c.startsWith(' R,'))).toBe(true);
    expect(gSp.commands.some((c: string) => c.endsWith(',H'))).toBe(true);
  });

  it('修复：@dk1/@lt1 主题色令牌解析、空底轨过滤、静态 gradient 单帧化与字幕透明光栅化优先', async () => {
    const p = createBlankProject();
    p.fps = 30;
    p.resolution = { w: 854, h: 480 };
    p.duration = 6;

    const doc = createTypographyDocument({ w: 854, h: 480 });
    doc.background = { kind: 'solid', color: '@dk1' };
    doc.elements = [
      {
        id: 'el_mask',
        kind: 'shape',
        name: 'MaskBar',
        shape: 'rect',
        frame: { x: 0, y: 0, w: 854, h: 60, rot: 0 },
        opacity: 1,
        visible: true,
        locked: false,
        blend: 'normal',
        fill: { kind: 'solid', color: '@dk1' },
        stroke: null,
        animations: [],
      },
    ];

    p.tracks = [
      {
        id: 'tr_sub',
        kind: 'visual',
        name: '双语字幕',
        enabled: true,
        clips: [
          {
            id: 'c_sub1',
            kind: 'source',
            label: 'Sub1',
            start: 0,
            end: 2,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'subtitle', text: 'Hello World', style: defaultSubtitleStyle() },
          },
          {
            id: 'c_sub2',
            kind: 'source',
            label: 'Sub2',
            start: 2,
            end: 4,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'subtitle', text: 'Fallback', style: defaultSubtitleStyle() },
          },
        ],
      },
      {
        id: 'tr_mask',
        kind: 'visual',
        name: '黑边遮罩',
        enabled: true,
        clips: [
          {
            id: 'c_mask',
            kind: 'source',
            label: 'Mask',
            start: 0,
            end: 6,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: { type: 'text', doc },
          },
        ],
      },
      {
        id: 'tr_base',
        kind: 'visual',
        name: '基面',
        enabled: true,
        clips: [
          {
            id: 'c_grad',
            kind: 'source',
            label: '底·灰阶',
            start: 0,
            end: 6,
            fadeSec: 0,
            blend: 'normal',
            opacity: 1,
            fit: 'contain',
            transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
            curves: {},
            source: {
              type: 'algo',
              generator: 'gradient',
              params: { mode: 'linear', speed: 0, colorA: '#3A3F44', colorB: '#14171A' },
            },
          },
        ],
      },
      {
        id: 'tr_empty',
        kind: 'visual',
        name: 'V4 心',
        enabled: true,
        clips: [],
      },
    ];

    // 1) skip 与 animation 模式均将静止 gradient 降为单帧 stillRequest，空底轨不抢占 Background 层
    for (const mode of ['skip', 'animation'] as const) {
      const plan = planOsb(p, { playfield: 'widescreen', bakeMode: mode, bundle: true });
      const gradSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_grad')!;
      expect(gradSp.kind).toBe('sprite');
      expect(gradSp.layer).toBe('Background');
      expect(plan.animationRequests).toHaveLength(0);
      expect(plan.stillRequests).toHaveLength(1);

      // @dk1 背景与纯色矩形必须解析为黑色 0,0,0（而非回退纯白 255,255,255）
      const maskSprites = plan.sprites.filter((s: { clipId: string }) => s.clipId === 'c_mask');
      expect(maskSprites.length).toBeGreaterThanOrEqual(2);
      for (const ms of maskSprites) {
        expect(ms.commands.some((c: string) => c.endsWith(',0,0,0'))).toBe(true);
      }

      const subSp = plan.sprites.find((s: { clipId: string }) => s.clipId === 'c_sub1')!;
      expect(subSp.layer).toBe('Overlay');
    }

    // 2) run() 中字幕优先调用 rasterizeElement(clipId, '__subtitle__', { size })，返回 null 时回退 renderFrame
    const subCalls: Array<{ clipId: string; elId: string; size?: { w: number; h: number } }> = [];
    const fallbackClips: number[] = [];
    const stillCalls: Array<{ trackId?: string; replay?: boolean }> = [];
    let zipBytes = new Uint8Array();
    const out = createExportOutput({
      mode: 'zip',
      signal: new AbortController().signal,
      onDownload: async (blob) => {
        zipBytes = new Uint8Array(await blob.arrayBuffer());
      },
    });
    const fakeApi = makeRealApi(new ProjectStore(p));

    await osuPlugin.exporters[0]!.run(
      fakeApi as never,
      { playfield: 'widescreen', audioOffsetMs: 0, bakeMode: 'skip', bakeFps: '8', bakeSize: '480x270', exportSamples: 0 },
      {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        typography: {
          rasterizeElement: async (clipId: string, elId: string, opts?: { size?: { w: number; h: number } }) => {
            subCalls.push({ clipId, elId, size: opts?.size });
            if (clipId === 'c_sub1') {
              return { blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }), box: { x: 0, y: 0, w: 854, h: 480 } };
            }
            return null;
          },
        },
        renderFrame: async (tMid: number, opts?: { onlyTrackId?: string; replay?: boolean }) => {
          if (opts?.onlyTrackId === 'tr_base') {
            stillCalls.push({ trackId: opts.onlyTrackId, replay: opts.replay });
            return new Blob([new Uint8Array([9, 8, 7])], { type: 'image/png' });
          }
          fallbackClips.push(tMid);
          return new Blob([new Uint8Array([5, 6, 7])], { type: 'image/png' });
        },
        output: out.output,
      },
    );

    expect(subCalls).toEqual([
      { clipId: 'c_sub1', elId: '__subtitle__', size: { w: 854, h: 480 } },
      { clipId: 'c_sub2', elId: '__subtitle__', size: { w: 854, h: 480 } },
    ]);
    expect(fallbackClips).toHaveLength(1);
    expect(stillCalls).toEqual([{ trackId: 'tr_base', replay: false }]);
    const entries = unzipSync(zipBytes);
    expect(Object.keys(entries).some((k) => k.startsWith('sb/still_'))).toBe(true);
    expect(Object.keys(entries).filter((k) => k.startsWith('sb/sub_'))).toHaveLength(2);
  });
});
