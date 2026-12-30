import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { validateManifest } from '../../src/plugins/manifest';
import { createExportOutput } from '../../src/plugins/export-output';
import { PLUGIN_TIMELINE_COMMANDS } from '../../src/plugins/api-types';
import { makeAudioClip } from '../../src/agent/clip-factory';
import { createBlankProject } from '../../src/core/demo-project';
import { ProjectStore } from '../../src/core/project-store';
import { createControlPlane } from '../../src/agent/control-plane';
import { defaultSubtitleStyle } from '../../src/core/subtitle';
import type { ControlContext } from '../../src/agent/types';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as otioPlugin, serializeOtio, parseOtio, relinkPending as otioRelink } from '../../examples/plugins/otio-io.js';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as kdenlivePlugin, serializeKdenlive, parseKdenlive, relinkPending as kdenliveRelink } from '../../examples/plugins/kdenlive-io.js';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as premierePlugin, serializeFcp7Xml, parseFcp7Xml, parsePrprojBestEffort, relinkPending as premiereRelink } from '../../examples/plugins/premiere-xml.js';
// @ts-expect-error standalone zero-dependency ESM example plugin
import { plugin as aePlugin, serializeAeJson, serializeAeJsx, parseAeJson, relinkPending as aeRelink } from '../../examples/plugins/after-effects.js';

function makeSampleProject() {
  const p = createBlankProject();
  p.name = 'Interchange Demo';
  p.fps = 30;
  p.resolution = { w: 1280, h: 720 };
  p.duration = 12;
  p.assets = {
    v1: { id: 'v1', kind: 'video', name: 'hero.mp4', durationSec: 10, size: { w: 1280, h: 720 }, hasAudio: true },
    a1: { id: 'a1', kind: 'audio', name: 'bgm.wav', durationSec: 20 },
  };
  p.sections = [{ id: 's1', name: 'Intro', start: 2 }];
  p.tracks = [
    {
      id: 'tv1',
      kind: 'visual',
      name: 'V1',
      enabled: true,
      clips: [
        {
          id: 'c_vid',
          kind: 'source',
          label: 'Hero Shot',
          start: 1,
          end: 5,
          fadeSec: 0,
          blend: 'screen',
          opacity: 0.8,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1.2, sy: 1.2, rot: 0.1 },
          curves: {
            opacity: {
              keys: [
                { t: 0, v: 0, interp: 'linear' },
                { t: 4, v: 1, interp: 'linear' },
              ],
            },
          },
          source: { type: 'video', assetId: 'v1', srcIn: 1.5, speed: 1.5 },
          transitionOut: { defId: 'fade', duration: 0.5, values: {} },
        },
        {
          id: 'c_sub',
          kind: 'source',
          label: 'Title Line',
          start: 5,
          end: 8,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'subtitle', text: 'Hello NLE', style: defaultSubtitleStyle() },
        },
      ],
    },
    {
      id: 'ta1',
      kind: 'audio',
      name: 'A1',
      enabled: true,
      bus: 'master',
      clips: [
        {
          id: 'c_aud',
          kind: 'audio',
          label: 'Music',
          start: 0,
          end: 6,
          fadeSec: 0,
          assetId: 'a1',
          srcIn: 2,
          gainDb: -3,
          curves: {},
        },
      ],
    },
  ];
  return p;
}

function makeFakeApi(initialAssets: Array<{ id: string; kind: string; name: string; hasAudio?: boolean }> = []) {
  const store = new Map<string, unknown>();
  const rawAssets = [...initialAssets];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let seq = 1;
  return {
    calls,
    store,
    rawAssets,
    pluginId: 'test',
    log() {},
    async transaction<T>(_label: string, fn: () => Promise<T> | T): Promise<T> {
      return await fn();
    },
    project: {
      revision: () => 1,
      snapshot: () => null,
      textClips: () => [],
    },
    assets: {
      list: () => rawAssets,
      meta: (id: string) => rawAssets.find((a) => a.id === id) ?? null,
    },
    ui: {
      notify() {},
      openPanel() {},
      closePanel() {},
      openTypography() {},
      theme: () => ({ mode: 'dark', family: 'dark' }),
    },
    state: {
      get: (k: string) => store.get(k),
      set: (k: string, v: unknown) => {
        store.set(k, v);
      },
    },
    on: () => () => {},
    timeline: {
      async command(name: string, args: Record<string, unknown>) {
        calls.push({ name, args });
        if (name === 'add_track') return { trackId: `tr_${seq++}` };
        if (name === 'add_clip') return { clipId: `cl_${seq++}`, start: args.start, end: args.end };
        return { ok: true };
      },
    },
  };
}

describe('宿主新增能力（add_clip audio / set_transition / targetProject）', () => {
  it('PLUGIN_TIMELINE_COMMANDS 包含 set_transition', () => {
    expect(PLUGIN_TIMELINE_COMMANDS).toContain('set_transition');
  });

  it('makeAudioClip 与 control.addClip 支持 kind: "audio"', async () => {
    const clip = makeAudioClip({ start: 1, end: 4, assetId: 'aud1', srcIn: 0.5, gainDb: -2 });
    expect(clip.kind).toBe('audio');
    expect(clip.srcIn).toBe(0.5);
    expect(clip.gainDb).toBe(-2);

    const p = createBlankProject();
    p.assets.aud1 = { id: 'aud1', kind: 'audio', name: 'beat.wav', durationSec: 10 };
    const ps = new ProjectStore(p);
    const ctx: ControlContext = {
      getStore: () => ps,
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
    const trRes = await control.addTrack('audio', 'BGM');
    expect(trRes.ok).toBe(true);
    const trackId = trRes.ok ? trRes.data.trackId : '';

    const addRes = await control.addClip(trackId, {
      kind: 'audio',
      start: 0.5,
      end: 3.5,
      assetId: 'aud1',
      srcIn: 1,
      label: 'Beat',
    } as never);
    expect(addRes.ok).toBe(true);
    const addedId = addRes.ok ? addRes.data.clipId : '';
    const placed = ps.findClip(addedId);
    expect(placed?.clip.kind).toBe('audio');
  });

  it('validateManifest 校验 importers[].targetProject 须为布尔', () => {
    const bad = {
      format: 'artmatic-plugin',
      apiVersion: 5,
      id: 'bad-target',
      name: 'Bad',
      permissions: ['import:file'],
      importers: [
        { id: 'imp', name: 'Imp', extensions: ['.xyz'], params: [], targetProject: 'yes', run() {} },
      ],
    };
    const res = validateManifest(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.code === 'bad-importer' && i.detail === 'targetProject')).toBe(true);
    }
  });
});

describe('四个 API v5 示例插件清单与往返', () => {
  it('全部 4 个插件均通过 validateManifest 且无警告', () => {
    for (const p of [otioPlugin, kdenlivePlugin, premierePlugin, aePlugin]) {
      const res = validateManifest(p);
      expect(res.ok, p.id).toBe(true);
      if (res.ok) {
        expect(res.warnings, p.id).toEqual([]);
        expect(res.manifest.importers.every((i) => i.targetProject === true), p.id).toBe(true);
      }
    }
  });

  it('OTIO 往返解析与占位一键重连', async () => {
    const otio = serializeOtio(makeSampleProject());
    const parsed = parseOtio(JSON.stringify(otio));
    expect(parsed.name).toBe('Interchange Demo');
    expect(parsed.markers).toEqual([{ name: 'Intro', start: 2 }]);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]!.clips[0]!.mediaName).toBe('hero.mp4');
    expect(parsed.tracks[0]!.clips[0]!.speed).toBeCloseTo(1.5, 2);
    expect(parsed.tracks[0]!.transitions.length).toBeGreaterThanOrEqual(1);
    expect(parsed.tracks[1]!.clips[0]!.mediaName).toBe('bgm.wav');

    const api = makeFakeApi();
    const imp = await otioPlugin.importers[0]!.run(
      api as never,
      new File([JSON.stringify(otio)], 'demo.otio'),
    );
    expect(imp).toMatchObject({ imported: 2, missing: 2 });
    expect(api.calls.some((c) => c.name === 'add_clip' && c.args.kind === 'solid' && String(c.args.label).includes('[缺失] hero.mp4'))).toBe(true);
    expect(api.calls.some((c) => c.name === 'set_transition')).toBe(true);
    expect(api.calls.some((c) => c.name === 'edit_sections')).toBe(true);

    // 补入素材后一键重连
    api.rawAssets.push(
      { id: 'new_v', kind: 'video', name: 'HERO.MP4' },
      { id: 'new_a', kind: 'audio', name: 'bgm.wav' },
    );
    const rel = await otioRelink(api as never);
    expect(rel).toEqual({ relinked: 2, remaining: 0 });
    expect(api.calls.some((c) => c.name === 'add_clip' && c.args.kind === 'video' && c.args.assetId === 'new_v')).toBe(true);
    expect(api.calls.some((c) => c.name === 'add_clip' && c.args.kind === 'audio' && c.args.assetId === 'new_a')).toBe(true);
  });

  it('Kdenlive MLT XML 往返解析与一键重连', async () => {
    const xml = serializeKdenlive(makeSampleProject());
    const parsed = parseKdenlive(xml);
    expect(parsed.name).toBe('Interchange Demo');
    expect(parsed.markers).toEqual([{ name: 'Intro', start: 2 }]);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]!.clips[0]!.mediaName).toBe('hero.mp4');
    expect(parsed.tracks[0]!.clips[1]!.text).toBe('Hello NLE');
    expect(parsed.tracks[1]!.clips[0]!.mediaName).toBe('bgm.wav');

    const api = makeFakeApi();
    const imp = await kdenlivePlugin.importers[0]!.run(api as never, new File([xml], 'demo.kdenlive'));
    expect(imp).toMatchObject({ imported: 2, missing: 2 });
    api.rawAssets.push({ id: 'v', kind: 'video', name: 'hero.mp4' }, { id: 'a', kind: 'audio', name: 'bgm.wav' });
    expect(await kdenliveRelink(api as never)).toEqual({ relinked: 2, remaining: 0 });
  });

  it('Premiere FCP7 XML 往返解析、.prproj gzip 尽力提取与一键重连', async () => {
    const xml = serializeFcp7Xml(makeSampleProject());
    const parsed = parseFcp7Xml(xml);
    expect(parsed.name).toBe('Interchange Demo');
    expect(parsed.markers).toEqual([{ name: 'Intro', start: 2 }]);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]!.clips[0]!.mediaName).toBe('hero.mp4');
    expect(parsed.tracks[0]!.clips[0]!.curves?.opacity?.keys.length).toBe(2);
    expect(parsed.tracks[1]!.clips[0]!.mediaName).toBe('bgm.wav');

    const api = makeFakeApi();
    const imp = await premierePlugin.importers[0]!.run(api as never, new File([xml], 'demo.xml'));
    expect(imp).toMatchObject({ imported: 2, missing: 2 });
    api.rawAssets.push({ id: 'v', kind: 'video', name: 'hero.mp4' }, { id: 'a', kind: 'audio', name: 'bgm.wav' });
    expect(await premiereRelink(api as never)).toEqual({ relinked: 2, remaining: 0 });

    const prprojXml = `<PremiereData><Sequence><Name>MyPR</Name></Sequence><VideoClipTrackItem><Name>shotA.mp4</Name><Start>0</Start><End>${254016000000 * 3}</End></VideoClipTrackItem></PremiereData>`;
    const gz = gzipSync(Buffer.from(prprojXml, 'utf8'));
    const prParsed = await parsePrprojBestEffort(new Uint8Array(gz));
    expect(prParsed.name).toBe('MyPR');
    expect(prParsed.tracks[0]!.clips[0]!.mediaName).toBe('shotA.mp4');
    expect(prParsed.tracks[0]!.clips[0]!.end).toBeCloseTo(3, 2);
  });

  it('After Effects .jsx / .aejson 往返解析与一键重连', async () => {
    const aeJson = serializeAeJson(makeSampleProject());
    const jsx = serializeAeJsx(aeJson);
    expect(jsx).toContain('app.project.items.addComp');
    expect(jsx).toContain('BlendingMode.SCREEN');
    expect(jsx).toContain('setValueAtTime');

    const parsed = parseAeJson(JSON.stringify(aeJson));
    expect(parsed.name).toBe('Interchange Demo');
    expect(parsed.markers).toEqual([{ time: 2, comment: 'Intro' }]);
    expect(parsed.layers.some((l: { type: string; mediaName: string }) => l.type === 'footage' && l.mediaName === 'hero.mp4')).toBe(true);
    expect(parsed.layers.some((l: { type: string; mediaName: string }) => l.type === 'audio' && l.mediaName === 'bgm.wav')).toBe(true);

    const api = makeFakeApi();
    const imp = await aePlugin.importers[0]!.run(api as never, new File([JSON.stringify(aeJson)], 'demo.aejson'));
    expect(imp).toMatchObject({ imported: 2, missing: 2 });
    api.rawAssets.push({ id: 'v', kind: 'video', name: 'hero.mp4' }, { id: 'a', kind: 'audio', name: 'bgm.wav' });
    expect(await aeRelink(api as never)).toEqual({ relinked: 2, remaining: 0 });
  });

  it('Kdenlive 26.08 三层嵌套 tractor 与 OTIO global_start_time=null 帧率/空名回落', () => {
    const nestedKdenlive = `<?xml version="1.0" encoding="utf-8"?>
<mlt LC_NUMERIC="C" producer="main_bin" version="7.40.0">
  <profile width="1920" height="1080" frame_rate_num="25" frame_rate_den="1"/>
  <producer id="producer0"><property name="kdenlive:playlistid">black_track</property></producer>
  <chain id="chain0"><property name="resource">sub/shot.mkv</property><property name="mlt_service">avformat-novalidate</property></chain>
  <playlist id="playlist0"><entry producer="chain0" in="00:00:00.000" out="00:00:04.000"/></playlist>
  <playlist id="playlist1"/>
  <tractor id="tractor0"><property name="kdenlive:audio_track">1</property><track hide="video" producer="playlist0"/><track hide="video" producer="playlist1"/></tractor>
  <playlist id="playlist2"><entry producer="chain0" in="00:00:00.000" out="00:00:02.000"/></playlist>
  <playlist id="playlist3"/>
  <tractor id="tractor1"><track hide="audio" producer="playlist2"/><track hide="audio" producer="playlist3"/></tractor>
  <tractor id="{seq-uuid}">
    <track producer="producer0"/>
    <track producer="tractor0"/>
    <track producer="tractor1"/>
  </tractor>
  <playlist id="main_bin"/>
  <tractor id="tractor4">
    <property name="kdenlive:projectTractor">1</property>
    <track producer="{seq-uuid}"/>
  </tractor>
</mlt>`;
    const kp = parseKdenlive(nestedKdenlive, { fallbackName: '实测工程.kdenlive' });
    expect(kp.name).toBe('实测工程');
    expect(kp.fps).toBe(25);
    expect(kp.tracks).toHaveLength(2);
    expect(kp.tracks[0]!.kind).toBe('audio');
    expect(kp.tracks[0]!.clips[0]!.mediaName).toBe('shot.mkv');
    expect(kp.tracks[1]!.kind).toBe('visual');
    expect(kp.tracks[1]!.clips[0]!.mediaName).toBe('shot.mkv');

    const kdenOtio = JSON.stringify({
      OTIO_SCHEMA: 'Timeline.1',
      name: '',
      global_start_time: null,
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        children: [
          {
            OTIO_SCHEMA: 'Track.1',
            name: '',
            kind: 'Video',
            source_range: {
              OTIO_SCHEMA: 'TimeRange.1',
              duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 100 },
              start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 0 },
            },
            children: [
              {
                OTIO_SCHEMA: 'Clip.2',
                name: 'clip.mkv',
                source_range: {
                  OTIO_SCHEMA: 'TimeRange.1',
                  duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 50 },
                  start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 0 },
                },
                active_media_reference_key: 'DEFAULT_MEDIA',
                media_references: {
                  DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', name: '', target_url: '/tmp/clip.mkv' },
                },
              },
            ],
          },
          { OTIO_SCHEMA: 'Track.1', name: '', kind: 'Video', children: [] },
        ],
      },
    });
    const op = parseOtio(kdenOtio, { fallbackName: '实测.otio' });
    expect(op.name).toBe('实测');
    expect(op.fps).toBe(25);
    expect(op.tracks).toHaveLength(1);
    expect(op.tracks[0]!.clips[0]!.mediaName).toBe('clip.mkv');
  });

  it('Kdenlive 重连支持忽略转码后缀自动匹配与手动 overrides 指定', async () => {
    const api = makeFakeApi();
    api.state.set('pendingRelinks', [
      { kind: 'visual', trackId: 'tr_1', clipId: 'cl_1', start: 0, end: 5, mediaName: '8ecfb00cc9504bd20db6392dd138ab22-30fps.mkv', label: 'clip' },
      { kind: 'visual', trackId: 'tr_1', clipId: 'cl_2', start: 5, end: 10, mediaName: 'custom_shot.mov', label: 'shot' },
    ]);
    api.rawAssets.push(
      { id: 'orig_mp4', kind: 'video', name: '8ecfb00cc9504bd20db6392dd138ab22.mp4', hasAudio: true },
      { id: 'manual_v', kind: 'video', name: 'renamed_final.mp4', hasAudio: true },
    );

    // 自动匹配命中去掉 -30fps 后缀的唯一候选，未命中的保留在待重连列表
    const r1 = await kdenliveRelink(api as never);
    expect(r1).toEqual({ relinked: 1, remaining: 1 });
    expect(api.calls.some((c) => c.name === 'add_clip' && c.args.assetId === 'orig_mp4')).toBe(true);

    // 手动 overrides 指定替换素材
    const r2 = await kdenliveRelink(api as never, { 'custom_shot.mov': 'manual_v' });
    expect(r2).toEqual({ relinked: 1, remaining: 0 });
    expect(api.calls.some((c) => c.name === 'add_clip' && c.args.assetId === 'manual_v')).toBe(true);
  });

  it('Kdenlive 导出包含 MLT 7.28.0、doc version 1.1、black_track、projectTractor 与内部转场', () => {
    const xml = serializeKdenlive(makeSampleProject());
    expect(xml).toContain('version="7.28.0"');
    expect(xml).toContain('kdenlive:docproperties.version">1.1<');
    expect(xml).toContain('kdenlive:docproperties.kdenliveversion">24.08.0<');
    expect(xml).toContain('kdenlive:playlistid">black_track<');
    expect(xml).toContain('id="producer0"');
    expect(xml).toContain('kdenlive:projectTractor">1<');
    expect(xml).toContain('kdenlive:producer_type">17<');
    expect(xml).toContain('internal_added">237<');
    expect(xml).toContain('mlt_service">qtblend<');
    expect(xml).toContain('mlt_service">mix<');

    // 回导必须过滤 internal_added=237，不生成伪转场
    const parsed = parseKdenlive(xml);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]!.transitions.length).toBeGreaterThanOrEqual(1);
    expect(parsed.tracks[1]!.transitions).toHaveLength(0);
  });

  it('四个 NLE 导出器在 bakeProcedural="video" 时调用 renderVideo 写 MP4，返回 null 时回退 PNG', async () => {
    const p = makeSampleProject();
    p.tracks.unshift({
      id: 'tv_proc',
      kind: 'visual',
      name: 'Algo',
      enabled: true,
      clips: [
        {
          id: 'c_algo',
          kind: 'source',
          label: 'Noise',
          start: 2,
          end: 4,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'algo', generator: 'noise', params: {} },
        },
      ],
    });

    const api = makeFakeApi();
    api.project.snapshot = () => p as never;

    for (const [exp, ext, expectCheck] of [
      [kdenlivePlugin.exporters[0]!, '.kdenlive', (txt: string) => {
        expect(txt).toContain('baked/c_algo.mp4');
        expect(txt).toContain('<property name="mlt_service">avformat</property>');
      }],
      [otioPlugin.exporters[0]!, '.otio', (txt: string) => {
        expect(txt).toContain('baked/c_algo.mp4');
        expect(txt).toContain('"kind": "video"');
      }],
      [premierePlugin.exporters[0]!, '.xml', (txt: string) => {
        expect(txt).toContain('baked/c_algo.mp4');
      }],
      [aePlugin.exporters[0]!, '.jsx', (txt: string) => {
        expect(txt).toContain('baked/c_algo.mp4');
        expect(txt).toContain('"mediaKind": "video"');
      }],
    ] as const) {
      let videoCalls = 0;
      let frameCalls = 0;
      let zipBytes = new Uint8Array();
      const out = createExportOutput({
        mode: 'zip',
        signal: new AbortController().signal,
        onDownload: async (blob) => {
          zipBytes = new Uint8Array(await blob.arrayBuffer());
        },
      });
      await exp.run(api as never, { includeMedia: 0, bakeProcedural: 'video', bakeTypography: 'none' }, {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        typography: { rasterizeElement: async () => null },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        renderFrame: async () => {
          frameCalls++;
          return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        },
        renderVideo: async () => {
          videoCalls++;
          return new Blob([new Uint8Array([4, 5, 6])], { type: 'video/mp4' });
        },
        output: out.output,
      });
      expect(videoCalls).toBe(1);
      expect(frameCalls).toBe(0);
      const entries = unzipSync(zipBytes);
      expect(entries['baked/c_algo.mp4']).toBeDefined();
      const mainKey = Object.keys(entries).find((k) => k.endsWith(ext))!;
      expectCheck(new TextDecoder().decode(entries[mainKey]));

      // WebCodecs 不可用（renderVideo 返回 null）时回退静帧 PNG
      let fbBytes = new Uint8Array();
      let fbFrameCalls = 0;
      const outFb = createExportOutput({
        mode: 'zip',
        signal: new AbortController().signal,
        onDownload: async (blob) => {
          fbBytes = new Uint8Array(await blob.arrayBuffer());
        },
      });
      await exp.run(api as never, { includeMedia: 0, bakeProcedural: 'video', bakeTypography: 'none' }, {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        typography: { rasterizeElement: async () => null },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        renderFrame: async () => {
          fbFrameCalls++;
          return new Blob([new Uint8Array([7, 8, 9])], { type: 'image/png' });
        },
        renderVideo: async () => null,
        output: outFb.output,
      });
      expect(fbFrameCalls).toBe(1);
      expect(unzipSync(fbBytes)['baked/c_algo.png']).toBeDefined();
    }
  });

  it('After Effects 智能排版逐层导出：复用图片/纯色矩形、static:true 去重与关键帧翻译', async () => {
    const p = makeSampleProject();
    p.resolution = { w: 1280, h: 720 };
    p.assets.img1 = { id: 'img1', kind: 'image', name: 'logo.png', size: { w: 400, h: 200 } };
    p.tracks.push({
      id: 'tv_typo',
      kind: 'visual',
      name: 'Typo',
      enabled: true,
      clips: [
        {
          id: 'c_typo',
          kind: 'source',
          label: 'TitleCard',
          start: 1,
          end: 5,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: {
            type: 'text',
            doc: {
              size: { w: 640, h: 360 },
              elements: [
                {
                  id: 'el_img',
                  kind: 'image',
                  name: 'Logo',
                  visible: true,
                  opacity: 1,
                  assetId: 'img1',
                  fit: 'fill',
                  frame: { x: 10, y: 20, w: 200, h: 100, rot: 0 },
                  animations: [
                    {
                      id: 'a_x',
                      kind: 'tracks',
                      prop: 'x',
                      enabled: true,
                      keys: [
                        { t: 0, v: 0 },
                        { t: 2, v: 50 },
                      ],
                    },
                    {
                      id: 'a_y',
                      kind: 'tracks',
                      prop: 'y',
                      enabled: true,
                      keys: [
                        { t: 0, v: 0 },
                        { t: 2, v: -20 },
                      ],
                    },
                  ],
                },
                {
                  id: 'el_rect',
                  kind: 'shape',
                  shape: 'rect',
                  name: 'CardBg',
                  visible: true,
                  opacity: 0.8,
                  fill: { kind: 'solid', color: '#ff3366' },
                  stroke: null,
                  frame: { x: 100, y: 50, w: 200, h: 80, rot: Math.PI / 6 },
                  animations: [
                    {
                      id: 'a_sx',
                      kind: 'tracks',
                      prop: 'sx',
                      enabled: true,
                      keys: [
                        { t: 0, v: 1 },
                        { t: 1, v: 1.5 },
                      ],
                    },
                    {
                      id: 'a_rot',
                      kind: 'tracks',
                      prop: 'rot',
                      enabled: true,
                      keys: [
                        { t: 0, v: 0 },
                        { t: 1, v: 45 },
                      ],
                    },
                    {
                      id: 'a_op',
                      kind: 'tracks',
                      prop: 'opacity',
                      enabled: true,
                      keys: [
                        { t: 0, v: 0 },
                        { t: 1, v: 1 },
                      ],
                    },
                  ],
                },
                {
                  id: 'el_txt1',
                  kind: 'text',
                  name: 'TxtA',
                  visible: true,
                  opacity: 1,
                  text: 'Same',
                  frame: { x: 20, y: 20, w: 120, h: 40, rot: 0 },
                  animations: [],
                },
                {
                  id: 'el_txt2',
                  kind: 'text',
                  name: 'TxtB',
                  visible: true,
                  opacity: 1,
                  text: 'Same',
                  frame: { x: 180, y: 20, w: 120, h: 40, rot: 0 },
                  animations: [],
                },
              ],
            } as never,
          },
        },
      ],
    });

    const api = makeFakeApi();
    api.project.snapshot = () => p as never;
    const rasterOpts: Array<{ elId: string; opts: Record<string, unknown> }> = [];
    let zipBytes = new Uint8Array();
    const out = createExportOutput({
      mode: 'zip',
      signal: new AbortController().signal,
      onDownload: async (blob) => {
        zipBytes = new Uint8Array(await blob.arrayBuffer());
      },
    });
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 99, 100]);

    await aePlugin.exporters[0]!.run(api as never, { includeMedia: 1, bakeProcedural: 'none', bakeTypography: 'still' }, {
      signal: new AbortController().signal,
      reportProgress() {},
      assets: {
        meta: (id: string) => (id === 'img1' ? { id: 'img1', name: 'logo.png', kind: 'image' } : null),
        readBlob: async (id: string) => (id === 'img1' ? new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }) : null),
      },
      typography: {
        rasterizeElement: async (_clipId: string, elId: string, opts: Record<string, unknown>) => {
          rasterOpts.push({ elId, opts });
          return { blob: new Blob([fakePng], { type: 'image/png' }), box: { x: 20, y: 20, w: 120, h: 40 } };
        },
      },
      eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
      renderFrame: async () => new Blob([fakePng], { type: 'image/png' }),
      renderVideo: async () => null,
      output: out.output,
    });

    // 仅两个文本元素触发光栅化，且均携带 static: true
    expect(rasterOpts.map((r) => r.elId)).toEqual(['el_txt1', 'el_txt2']);
    expect(rasterOpts.every((r) => r.opts.static === true)).toBe(true);

    const entries = unzipSync(zipBytes);
    expect(entries['media/logo.png']).toBeDefined();
    const typoPngs = Object.keys(entries).filter((k) => k.startsWith('baked/typo_'));
    expect(typoPngs).toHaveLength(1);

    const aeJson = JSON.parse(new TextDecoder().decode(entries['project.aejson']));
    const imgLayer = aeJson.layers.find((l: { name: string }) => l.name === 'TitleCard - Logo');
    expect(imgLayer.type).toBe('footage');
    expect(imgLayer.mediaPath).toBe('media/logo.png');
    // doc 640x360 -> comp 1280x720 (2x)
    expect(imgLayer.keyframes.position).toEqual([
      { t: 1, v: [220, 140] },
      { t: 3, v: [320, 100] },
    ]);

    const solidLayer = aeJson.layers.find((l: { name: string }) => l.name === 'TitleCard - CardBg');
    expect(solidLayer.type).toBe('solid');
    expect(solidLayer.solidWidth).toBe(400);
    expect(solidLayer.solidHeight).toBe(160);
    expect(solidLayer.rotation).toBeCloseTo(30, 1);
    expect(solidLayer.keyframes.rotation).toEqual([
      { t: 1, v: 30 },
      { t: 2, v: 75 },
    ]);
    expect(solidLayer.keyframes.scale).toEqual([
      { t: 1, v: [100, 100] },
      { t: 2, v: [150, 100] },
    ]);
    expect(solidLayer.keyframes.opacity).toEqual([
      { t: 1, v: 0 },
      { t: 2, v: 0.8 },
    ]);

    const jsxText = new TextDecoder().decode(entries['Interchange Demo.jsx']);
    expect(jsxText).toContain("xf.property('ADBE Position')");
    expect(jsxText).toContain("xf.property('ADBE Scale')");
    expect(jsxText).toContain("xf.property('ADBE Rotate Z')");
    expect(jsxText).toContain("xf.property('ADBE Opacity')");
    expect(jsxText).toContain('def.solidWidth || DATA.comp.width');
  });

  it('四个 NLE 导出器 EffectClip 双路径：透明覆盖层分轨防重叠 + 非覆盖特效整帧烘焙不传 onlyTrackId', async () => {
    const p = makeSampleProject();
    p.tracks.push({
      id: 'tv_fx',
      kind: 'visual',
      name: 'FX',
      enabled: true,
      clips: [
        {
          id: 'fx_ov',
          kind: 'effect',
          label: 'GradeFX',
          start: 1,
          end: 4,
          fadeSec: 0,
          curves: {},
          chain: [
            { instanceId: 'i1', defId: 'vignette', enabled: true, values: { size: 0.5, amount: 0.4 } },
            { instanceId: 'i2', defId: 'scanlines', enabled: true, values: { intensity: 0.2, spacing: 3 } },
            { instanceId: 'i3', defId: 'grain', enabled: true, values: { amount: 0.3, rgb: 0, blendMode: 'additive' } },
          ],
        },
        {
          id: 'fx_glitch',
          kind: 'effect',
          label: 'GlitchBurst',
          start: 5,
          end: 6,
          fadeSec: 0,
          curves: {},
          chain: [
            { instanceId: 'i4', defId: 'rgb-split', enabled: true, values: { amount: 0.5 } },
          ],
        },
      ],
    });

    const api = makeFakeApi();
    api.project.snapshot = () => p as never;

    for (const [exp, ext, checkMain] of [
      [kdenlivePlugin.exporters[0]!, '.kdenlive', (txt: string) => {
        expect(txt).toContain('baked/fx_vignette_s50_a40.png');
        expect(txt).toContain('baked/fx_scanlines_i20_g3.png');
        expect(txt).toContain('baked/fx_grain_a30_rgb0.png');
        expect(txt).toContain('baked/fx_glitch.mp4');
        expect(txt).toContain('FX Overlay 2');
        expect(txt).toContain('FX Overlay 3');
        expect(txt).toContain('artmatic:blend">add<');
      }],
      [otioPlugin.exporters[0]!, '.otio', (txt: string) => {
        const doc = JSON.parse(txt);
        expect(txt).toContain('baked/fx_vignette_s50_a40.png');
        expect(txt).toContain('baked/fx_scanlines_i20_g3.png');
        expect(txt).toContain('baked/fx_grain_a30_rgb0.png');
        expect(txt).toContain('baked/fx_glitch.mp4');
        expect(doc.tracks.children.some((t: { name: string }) => t.name === 'FX Overlay 2')).toBe(true);
        expect(doc.tracks.children.some((t: { name: string }) => t.name === 'FX Overlay 3')).toBe(true);
      }],
      [premierePlugin.exporters[0]!, '.xml', (txt: string) => {
        expect(txt).toContain('baked/fx_vignette_s50_a40.png');
        expect(txt).toContain('baked/fx_scanlines_i20_g3.png');
        expect(txt).toContain('baked/fx_grain_a30_rgb0.png');
        expect(txt).toContain('baked/fx_glitch.mp4');
        expect(txt).toContain('<name>FX Overlay 2</name>');
        expect(txt).toContain('<name>FX Overlay 3</name>');
      }],
      [aePlugin.exporters[0]!, '.jsx', (txt: string) => {
        expect(txt).toContain('baked/fx_vignette_s50_a40.png');
        expect(txt).toContain('baked/fx_scanlines_i20_g3.png');
        expect(txt).toContain('baked/fx_grain_a30_rgb0.png');
        expect(txt).toContain('baked/fx_glitch.mp4');
        expect(txt).toContain('"blendMode": "ADD"');
        expect(txt).toContain('BlendingMode.ADD');
      }],
    ] as const) {
      const videoOpts: Array<Record<string, unknown> | undefined> = [];
      let zipBytes = new Uint8Array();
      const out = createExportOutput({
        mode: 'zip',
        signal: new AbortController().signal,
        onDownload: async (blob) => {
          zipBytes = new Uint8Array(await blob.arrayBuffer());
        },
      });
      await exp.run(api as never, { includeMedia: 0, bakeProcedural: 'video', bakeTypography: 'none' }, {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        typography: { rasterizeElement: async () => null },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        renderFrame: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
        renderVideo: async (_range: unknown, opts?: Record<string, unknown>) => {
          videoOpts.push(opts);
          return new Blob([new Uint8Array([4, 5, 6])], { type: 'video/mp4' });
        },
        output: out.output,
      });

      expect(videoOpts).toHaveLength(1);
      expect(videoOpts[0]?.onlyTrackId).toBeUndefined();
      const entries = unzipSync(zipBytes);
      expect(entries['baked/fx_vignette_s50_a40.png']).toBeDefined();
      expect(entries['baked/fx_scanlines_i20_g3.png']).toBeDefined();
      expect(entries['baked/fx_grain_a30_rgb0.png']).toBeDefined();
      expect(entries['baked/fx_glitch.mp4']).toBeDefined();
      const mainKey = Object.keys(entries).find((k) => k.endsWith(ext))!;
      checkMain(new TextDecoder().decode(entries[mainKey]));
    }

    // AE 未打包（file 模式）时保留 adjustment 图层
    const aePlain = serializeAeJson(p);
    expect(aePlain.layers.some((l: { type: string }) => l.type === 'adjustment')).toBe(true);
  });

  it('Kdenlive / OTIO / Premiere 排版动静自动分流与 FNV-1a 静帧去重', async () => {
    const p = makeSampleProject();
    p.tracks.push({
      id: 'tv_typo_mix',
      kind: 'visual',
      name: 'TypoMix',
      enabled: true,
      clips: [
        {
          id: 't_static1',
          kind: 'source',
          label: 'Static1',
          start: 0,
          end: 2,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'text', doc: { size: { w: 1280, h: 720 }, elements: [{ id: 'e1', kind: 'text', text: 'A', visible: true }] } as never },
        },
        {
          id: 't_static2',
          kind: 'source',
          label: 'Static2',
          start: 2,
          end: 4,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: { type: 'text', doc: { size: { w: 1280, h: 720 }, elements: [{ id: 'e2', kind: 'text', text: 'A', visible: true }] } as never },
        },
        {
          id: 't_anim',
          kind: 'source',
          label: 'Anim',
          start: 4,
          end: 7,
          fadeSec: 0,
          blend: 'normal',
          opacity: 1,
          fit: 'contain',
          transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
          curves: {},
          source: {
            type: 'text',
            doc: {
              size: { w: 1280, h: 720 },
              elements: [
                {
                  id: 'e3',
                  kind: 'text',
                  text: 'Move',
                  visible: true,
                  animations: [{ id: 'a1', kind: 'tracks', prop: 'opacity', enabled: true, keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }] }],
                },
              ],
            } as never,
          },
        },
      ],
    });

    const api = makeFakeApi();
    api.project.snapshot = () => p as never;
    const samePng = new Uint8Array([137, 80, 78, 71, 10, 20, 30, 40]);

    for (const exp of [
      kdenlivePlugin.exporters[0]!,
      otioPlugin.exporters[0]!,
      premierePlugin.exporters[0]!,
    ]) {
      let videoCalls = 0;
      let frameCalls = 0;
      let zipBytes = new Uint8Array();
      const out = createExportOutput({
        mode: 'zip',
        signal: new AbortController().signal,
        onDownload: async (blob) => {
          zipBytes = new Uint8Array(await blob.arrayBuffer());
        },
      });
      await exp.run(api as never, { includeMedia: 0, bakeProcedural: 'none', bakeTypography: 'video' }, {
        signal: new AbortController().signal,
        reportProgress() {},
        assets: { meta: () => null, readBlob: async () => null },
        typography: { rasterizeElement: async () => null },
        eval: { curveAt: () => null, clipAt: () => null, typographyAt: () => null },
        renderFrame: async () => {
          frameCalls++;
          return new Blob([samePng], { type: 'image/png' });
        },
        renderVideo: async () => {
          videoCalls++;
          return new Blob([new Uint8Array([5, 6, 7])], { type: 'video/mp4' });
        },
        output: out.output,
      });

      expect(videoCalls).toBe(1);
      expect(frameCalls).toBe(2);
      const entries = unzipSync(zipBytes);
      expect(entries['baked/t_anim.mp4']).toBeDefined();
      const pngKeys = Object.keys(entries).filter((k) => k.startsWith('baked/') && k.endsWith('.png'));
      expect(pngKeys).toHaveLength(1);
    }
  });
});
