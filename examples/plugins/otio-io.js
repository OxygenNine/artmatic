/**
 * example-otio-io — OpenTimelineIO (.otio) 导入 / 导出示例插件（API v5，零依赖单文件 ESM）。
 *
 * - 导入（targetProject: true）：支持标准 OTIO Timeline.1 / Stack.1 / Track.1 / Clip.2 / Gap.1 /
 *   Transition.1 / Marker.2 / ExternalReference.1 / MissingReference.1，并在 metadata.artmatic
 *   存在时无损还原 Artmatic 变换、混合模式、关键帧曲线、纯色/字幕与转场 ID。
 * - 缺失素材按 basename 自动匹配工程素材池；未匹配视觉片段生成 [缺失] 纯色占位片段，
 *   未匹配音频记录进插件私有状态，配合「重连缺失素材」动作/面板一键恢复。
 * - 导出支持 file / zip / directory，zip 与 directory 可打包 media/ 与烘焙 baked/ 静帧。
 */

const RELINK_STATE_KEY = 'pendingRelinks';
const MISSING_COLOR = '#2d3748';
const VALID_BLENDS = new Set([
  'normal', 'multiply', 'add', 'screen', 'overlay', 'difference', 'exclusion', 'subtract',
]);

function baseName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  try {
    if (/^file:\/\//i.test(s)) s = decodeURIComponent(s.replace(/^file:\/\//i, ''));
  } catch {
    /* keep raw */
  }
  const parts = s.split(/[\\/]/);
  return (parts[parts.length - 1] || '').trim();
}

function normKey(name) {
  return baseName(name).toLowerCase();
}

function normalizeBakeMode(val) {
  if (val === 'video' || val === 'still' || val === 'none') return val;
  if (val === true || val === 1 || val === '1' || val === 'true') return 'still';
  return 'none';
}

function isVideoPath(rel) {
  return /\.(mp4|mov|mkv|webm)$/i.test(String(rel || ''));
}

function safeFileStem(name) {
  const s = String(name || 'project').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return s || 'project';
}

function rationalTime(sec, fps) {
  const rate = fps > 0 ? fps : 30;
  return {
    OTIO_SCHEMA: 'RationalTime.1',
    rate,
    value: Math.round(sec * rate * 1000) / 1000,
  };
}

function timeRange(startSec, durationSec, fps) {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rationalTime(Math.max(0, startSec), fps),
    duration: rationalTime(Math.max(0, durationSec), fps),
  };
}

function rtToSec(rt, fallbackFps = 30) {
  if (!rt || typeof rt !== 'object') return 0;
  const val = Number(rt.value);
  const rate = Number(rt.rate);
  if (!Number.isFinite(val)) return 0;
  const r = Number.isFinite(rate) && rate > 0 ? rate : fallbackFps;
  return val / r;
}

function clipTextSummary(clip) {
  if (clip.source?.type === 'subtitle') return clip.source.text || clip.label || '';
  if (clip.source?.type === 'text') {
    const els = clip.source.doc?.elements;
    if (Array.isArray(els)) {
      const texts = els.filter((e) => e?.type === 'text' && e.text).map((e) => e.text);
      if (texts.length) return texts.join('\n');
    }
  }
  return clip.label || '';
}

function mediaPathForAsset(asset, mediaMap) {
  if (mediaMap && mediaMap.has(asset.id)) return mediaMap.get(asset.id);
  return asset.name || `${asset.id}.bin`;
}

function indexAssetsByBase(api) {
  const map = new Map();
  for (const asset of api.assets.list()) {
    const key = normKey(asset.name);
    if (key && !map.has(key)) map.set(key, asset);
  }
  return map;
}

function extractCurve(curve) {
  if (!curve || !Array.isArray(curve.keys) || curve.keys.length === 0) return null;
  return {
    keys: curve.keys.map((k) => ({
      t: Number(k.t),
      v: Number(k.v),
      ...(k.interp ? { interp: k.interp } : {}),
    })),
  };
}

function hasProceduralVisual(project) {
  let count = 0;
  for (const tr of project.tracks || []) {
    if (tr.kind !== 'visual') continue;
    for (const c of tr.clips || []) {
      if (c.kind === 'source' && (c.source.type === 'algo' || c.source.type === 'three' || c.source.type === 'layout')) {
        count++;
      }
    }
  }
  return count;
}

function countTypographyClips(project) {
  let count = 0;
  for (const tr of project.tracks || []) {
    if (tr.kind !== 'visual') continue;
    for (const c of tr.clips || []) {
      if (c.kind === 'source' && c.source.type === 'text') count++;
    }
  }
  return count;
}

function fnv1aHex(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function isTypographyAnimated(doc, clip) {
  if (Array.isArray(doc?.animations) && doc.animations.some((a) => a && a.enabled !== false)) {
    return true;
  }
  if (
    Array.isArray(doc?.elements) &&
    doc.elements.some(
      (el) =>
        el &&
        el.visible !== false &&
        Array.isArray(el.animations) &&
        el.animations.some((a) => a && a.enabled !== false),
    )
  ) {
    return true;
  }
  if (clip?.curves && Object.values(clip.curves).some((cv) => cv && Array.isArray(cv.keys) && cv.keys.length > 1)) {
    return true;
  }
  return false;
}

const ALPHA_OVERLAY_IDS = new Set(['vignette', 'scanlines', 'grain']);
let crcTableCache = null;

function crc32(bytes) {
  if (!crcTableCache) {
    crcTableCache = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTableCache[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crcTableCache[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(buf, offset, val) {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeU32BE(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodeRgbaPng(width, height, rgba) {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4 + 1;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const adler = adler32(raw);
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const idat = new Uint8Array(2 + blockCount * 5 + raw.length + 4);
  idat[0] = 0x78;
  idat[1] = 0x01;
  let pos = 2;
  for (let i = 0; i < raw.length; i += MAX_BLOCK) {
    const end = Math.min(raw.length, i + MAX_BLOCK);
    const len = end - i;
    idat[pos++] = end === raw.length ? 1 : 0;
    idat[pos++] = len & 0xff;
    idat[pos++] = (len >>> 8) & 0xff;
    idat[pos++] = (~len) & 0xff;
    idat[pos++] = ((~len) >>> 8) & 0xff;
    idat.set(raw.subarray(i, end), pos);
    pos += len;
  }
  writeU32BE(idat, pos, adler);
  const cIhdr = pngChunk('IHDR', ihdr);
  const cIdat = pngChunk('IDAT', idat);
  const cIend = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let outPos = 0;
  out.set(sig, outPos); outPos += sig.length;
  out.set(cIhdr, outPos); outPos += cIhdr.length;
  out.set(cIdat, outPos); outPos += cIdat.length;
  out.set(cIend, outPos);
  return out;
}

function fxOverlayParamsOf(kind, rawValues) {
  const v = rawValues && typeof rawValues === 'object' ? rawValues : {};
  const clamp01 = (x, fb) => {
    const n = Number(x);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fb;
  };
  if (kind === 'vignette') {
    const size = clamp01(v.size, 0.5);
    const amount = clamp01(v.amount, 0.5);
    return { size, amount, blend: 'normal', key: `vignette_s${Math.round(size * 100)}_a${Math.round(amount * 100)}` };
  }
  if (kind === 'scanlines') {
    const intensity = clamp01(v.intensity, 0.25);
    const rawGap = Number(v.spacing);
    const spacing = Number.isFinite(rawGap) ? Math.max(1, Math.min(8, Math.round(rawGap))) : 3;
    return { intensity, spacing, blend: 'normal', key: `scanlines_i${Math.round(intensity * 100)}_g${spacing}` };
  }
  if (kind === 'grain') {
    const amount = clamp01(v.amount, 0.3);
    const rgb = v.rgb === undefined ? 1 : v.rgb ? 1 : 0;
    const blendMode = v.blendMode === 'softlight' || v.blendMode === 'multiply' ? v.blendMode : 'additive';
    const blend = blendMode === 'multiply' ? 'multiply' : blendMode === 'softlight' ? 'overlay' : 'add';
    return { amount, rgb, blendMode, blend, key: `grain_a${Math.round(amount * 100)}_rgb${rgb}` };
  }
  return { blend: 'normal', key: kind };
}

function buildFxOverlayPng(kind, width = 427, height = 240, params = {}) {
  const w = Math.max(2, Math.min(854, Math.round(width)));
  const h = Math.max(2, Math.min(480, Math.round(height)));
  const rgba = new Uint8Array(w * h * 4);
  if (kind === 'vignette') {
    const size = Number.isFinite(Number(params.size)) ? Math.max(0, Math.min(1, Number(params.size))) : 0.5;
    const amount = Number.isFinite(Number(params.amount)) ? Math.max(0, Math.min(1, Number(params.amount))) : 0.5;
    const inner = 0.25 + (1 - size) * 0.55;
    const span = Math.max(0.15, 1.4 - inner);
    const maxAlpha = Math.round(amount * 255);
    for (let y = 0; y < h; y++) {
      const ny = (y / (h - 1)) * 2 - 1;
      for (let x = 0; x < w; x++) {
        const nx = (x / (w - 1)) * 2 - 1;
        const d = Math.sqrt(nx * nx * 0.9 + ny * ny * 1.1);
        const t = Math.max(0, Math.min(1, (d - inner) / span));
        rgba[(y * w + x) * 4 + 3] = Math.round(t * t * maxAlpha);
      }
    }
  } else if (kind === 'scanlines') {
    const intensity = Number.isFinite(Number(params.intensity)) ? Math.max(0, Math.min(1, Number(params.intensity))) : 0.25;
    const spacing = Number.isFinite(Number(params.spacing)) ? Math.max(1, Math.min(8, Math.round(Number(params.spacing)))) : 3;
    const period = Math.max(2, spacing);
    const alpha = Math.round(intensity * 200);
    for (let y = 0; y < h; y++) {
      const a = y % period === 0 ? alpha : 0;
      for (let x = 0; x < w; x++) {
        rgba[(y * w + x) * 4 + 3] = a;
      }
    }
  } else if (kind === 'grain') {
    const amount = Number.isFinite(Number(params.amount)) ? Math.max(0, Math.min(1, Number(params.amount))) : 0.3;
    const useRgb = params.rgb === undefined ? true : Boolean(params.rgb);
    const alpha = Math.round(amount * 90);
    let seed = 0x13579bdf;
    const nextByte = () => {
      seed = Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) >>> 0;
      seed = (seed + 0x9e3779b9) >>> 0;
      return seed & 255;
    };
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      if (useRgb) {
        rgba[idx] = nextByte();
        rgba[idx + 1] = nextByte();
        rgba[idx + 2] = nextByte();
      } else {
        const v = nextByte();
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = v;
      }
      rgba[idx + 3] = alpha;
    }
  }
  return encodeRgbaPng(w, h, rgba);
}

function overlaySizeForProject(project) {
  const pw = Math.max(2, Number(project.resolution?.w) || 1920);
  const ph = Math.max(2, Number(project.resolution?.h) || 1080);
  const w = Math.max(2, Math.min(pw, 640));
  const h = Math.max(2, Math.min(480, Math.round(w * (ph / pw))));
  return { w, h };
}

function analyzeEffectClip(clip) {
  const chain = Array.isArray(clip?.chain) ? clip.chain : [];
  const enabled = chain.filter((e) => e && e.enabled !== false);
  const overlays = [];
  let hasNonOverlay = false;
  for (const eff of enabled) {
    const id = String(eff.defId || '');
    if (ALPHA_OVERLAY_IDS.has(id)) {
      const params = fxOverlayParamsOf(id, eff.values);
      overlays.push({ kind: id, params, key: params.key, blend: params.blend });
    } else if (id) {
      hasNonOverlay = true;
    }
  }
  return { overlays, hasNonOverlay };
}

function countEffectClips(project) {
  let fxOverlay = 0;
  let fxBake = 0;
  for (const tr of project.tracks || []) {
    if (tr.kind !== 'visual') continue;
    for (const c of tr.clips || []) {
      if (c.kind !== 'effect') continue;
      const info = analyzeEffectClip(c);
      if (info.overlays.length > 0) fxOverlay += info.overlays.length;
      else if (info.hasNonOverlay) fxBake++;
    }
  }
  return { fxOverlay, fxBake };
}

function collectReferencedMedia(project) {
  const ids = new Set();
  for (const tr of project.tracks || []) {
    for (const c of tr.clips || []) {
      if (c.kind === 'audio' && c.assetId) ids.add(c.assetId);
      if (c.kind === 'source' && (c.source.type === 'video' || c.source.type === 'image') && c.source.assetId) {
        ids.add(c.source.assetId);
      }
    }
  }
  return [...ids];
}

export function serializeOtio(project, opts = {}) {
  const fps = project.fps > 0 ? project.fps : 30;
  const assets = project.assets || {};
  const mediaMap = opts.mediaMap || new Map();
  const bakedMap = opts.bakedMap || new Map();
  const effectOverlaysMap = opts.effectOverlaysMap || new Map();
  const markers = (project.sections || []).map((s) => ({
    OTIO_SCHEMA: 'Marker.2',
    name: s.name || '',
    color: s.color || 'GREEN',
    marked_range: timeRange(s.start || 0, 0, fps),
    metadata: s.color ? { artmatic: { color: s.color } } : {},
  }));

  const otioTracks = [];
  const extraOverlayTracks = [];
  for (const track of project.tracks || []) {
    const kind = track.kind === 'audio' ? 'Audio' : 'Video';
    const sorted = [...(track.clips || [])].sort((a, b) => a.start - b.start);
    const children = [];
    let cursor = 0;

    for (const clip of sorted) {
      if (clip.kind === 'effect') {
        let fxPath = '';
        let fxBlend = 'normal';
        let fxLabel = clip.label || 'Effect';
        if (effectOverlaysMap.has(clip.id)) {
          const ovs = effectOverlaysMap.get(clip.id);
          if (!ovs.length) continue;
          fxPath = ovs[0].path;
          fxBlend = ovs[0].blend || 'normal';
          fxLabel = `${clip.label || 'Effect'} - ${ovs[0].kind}`;
          for (let oi = 1; oi < ovs.length; oi++) {
            const ov = ovs[oi];
            const exIdx = oi - 1;
            if (!extraOverlayTracks[exIdx]) {
              extraOverlayTracks[exIdx] = {
                name: `FX Overlay ${exIdx + 2}`,
                clips: [],
              };
            }
            extraOverlayTracks[exIdx].clips.push({
              name: `${clip.label || 'Effect'} - ${ov.kind}`,
              start: clip.start,
              end: clip.end,
              path: ov.path,
              blend: ov.blend || 'normal',
            });
          }
        } else if (bakedMap.has(clip.id)) {
          fxPath = bakedMap.get(clip.id);
        } else {
          continue;
        }
        if (clip.start > cursor + 1e-4) {
          children.push({
            OTIO_SCHEMA: 'Gap.1',
            name: '',
            source_range: timeRange(0, clip.start - cursor, fps),
            effects: [],
            markers: [],
            metadata: {},
          });
        }
        const dur = Math.max(1 / fps, clip.end - clip.start);
        children.push({
          OTIO_SCHEMA: 'Clip.2',
          name: fxLabel,
          media_references: {
            DEFAULT_MEDIA: {
              OTIO_SCHEMA: 'ExternalReference.1',
              name: baseName(fxPath),
              target_url: fxPath,
              available_range: timeRange(0, dur, fps),
              metadata: { artmatic: { kind: isVideoPath(fxPath) ? 'video' : 'image', baked: true } },
            },
          },
          active_media_reference_key: 'DEFAULT_MEDIA',
          source_range: timeRange(0, dur, fps),
          effects: [],
          markers: [],
          metadata: {
            artmatic: {
              clipKind: 'source',
              sourceType: isVideoPath(fxPath) ? 'video' : 'image',
              blend: fxBlend,
              opacity: 1,
              fit: 'stretch',
            },
          },
        });
        cursor = Math.max(cursor, clip.end);
        continue;
      }
      if (clip.start > cursor + 1e-4) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: '',
          source_range: timeRange(0, clip.start - cursor, fps),
          effects: [],
          markers: [],
          metadata: {},
        });
      }

      const dur = Math.max(1 / fps, clip.end - clip.start);
      let mediaRef = {
        OTIO_SCHEMA: 'MissingReference.1',
        name: clip.label || '',
        available_range: timeRange(0, dur, fps),
        metadata: {},
      };
      const artMeta = {
        clipKind: clip.kind,
        fadeSec: clip.fadeSec || 0,
      };
      if (clip.curves && Object.keys(clip.curves).length > 0) {
        const clean = {};
        for (const [k, v] of Object.entries(clip.curves)) {
          const ex = extractCurve(v);
          if (ex) clean[k] = ex;
        }
        if (Object.keys(clean).length) artMeta.curves = clean;
      }

      if (clip.kind === 'audio') {
        const asset = assets[clip.assetId];
        artMeta.srcIn = clip.srcIn || 0;
        if (clip.gainDb) artMeta.gainDb = clip.gainDb;
        if (clip.fadeIn) artMeta.fadeIn = clip.fadeIn;
        if (clip.fadeOut) artMeta.fadeOut = clip.fadeOut;
        if (asset) {
          mediaRef = {
            OTIO_SCHEMA: 'ExternalReference.1',
            name: asset.name,
            target_url: mediaPathForAsset(asset, mediaMap),
            available_range: timeRange(0, asset.durationSec ?? dur, fps),
            metadata: { artmatic: { kind: asset.kind, assetId: asset.id } },
          };
        }
        children.push({
          OTIO_SCHEMA: 'Clip.2',
          name: clip.label || asset?.name || 'Audio',
          media_references: { DEFAULT_MEDIA: mediaRef },
          active_media_reference_key: 'DEFAULT_MEDIA',
          source_range: timeRange(clip.srcIn || 0, dur, fps),
          effects: [],
          markers: [],
          metadata: { artmatic: artMeta },
        });
      } else if (clip.kind === 'source') {
        if (clip.transitionIn && children.length > 0) {
          const tDur = Math.max(1 / fps, clip.transitionIn.duration || 0.5);
          children.push({
            OTIO_SCHEMA: 'Transition.1',
            name: clip.transitionIn.defId || 'SMPTE_Dissolve',
            transition_type: 'SMPTE_Dissolve',
            in_offset: rationalTime(tDur / 2, fps),
            out_offset: rationalTime(tDur / 2, fps),
            metadata: {
              artmatic: { defId: clip.transitionIn.defId, side: 'in', duration: tDur },
            },
          });
        }
        artMeta.sourceType = clip.source.type;
        artMeta.blend = clip.blend || 'normal';
        artMeta.opacity = clip.opacity ?? 1;
        artMeta.fit = clip.fit || 'contain';
        artMeta.transform = clip.transform || { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 };

        let srcIn = 0;
        let speed = 1;
        if (clip.source.type === 'video' || clip.source.type === 'image') {
          const asset = assets[clip.source.assetId];
          srcIn = clip.source.type === 'video' ? clip.source.srcIn || 0 : 0;
          speed = clip.source.type === 'video' ? clip.source.speed || 1 : 1;
          artMeta.speed = speed;
          if (asset) {
            mediaRef = {
              OTIO_SCHEMA: 'ExternalReference.1',
              name: asset.name,
              target_url: mediaPathForAsset(asset, mediaMap),
              available_range: timeRange(0, asset.durationSec ?? dur, fps),
              metadata: { artmatic: { kind: asset.kind, assetId: asset.id } },
            };
          }
        } else if (clip.source.type === 'solid') {
          artMeta.color = clip.source.color || '#000000';
        } else if (clip.source.type === 'subtitle' || clip.source.type === 'text') {
          artMeta.text = clipTextSummary(clip);
          if (bakedMap.has(clip.id)) {
            const bakedRel = bakedMap.get(clip.id);
            mediaRef = {
              OTIO_SCHEMA: 'ExternalReference.1',
              name: baseName(bakedRel),
              target_url: bakedRel,
              available_range: timeRange(0, dur, fps),
              metadata: { artmatic: { kind: isVideoPath(bakedRel) ? 'video' : 'image', baked: true } },
            };
          }
        } else if (bakedMap.has(clip.id)) {
          const bakedRel = bakedMap.get(clip.id);
          mediaRef = {
            OTIO_SCHEMA: 'ExternalReference.1',
            name: baseName(bakedRel),
            target_url: bakedRel,
            available_range: timeRange(0, dur, fps),
            metadata: { artmatic: { kind: isVideoPath(bakedRel) ? 'video' : 'image', baked: true } },
          };
        }

        const effects = [];
        if (Math.abs(speed - 1) > 1e-4) {
          effects.push({
            OTIO_SCHEMA: 'LinearTimeWarp.1',
            name: 'TimeWarp',
            effect_name: 'TimeWarp',
            time_scalar: speed,
            metadata: {},
          });
        }

        children.push({
          OTIO_SCHEMA: 'Clip.2',
          name: clip.label || clip.source.type,
          media_references: { DEFAULT_MEDIA: mediaRef },
          active_media_reference_key: 'DEFAULT_MEDIA',
          source_range: timeRange(srcIn, dur * speed, fps),
          effects,
          markers: [],
          metadata: { artmatic: artMeta },
        });

        if (clip.transitionOut) {
          const tDur = Math.max(1 / fps, clip.transitionOut.duration || 0.5);
          children.push({
            OTIO_SCHEMA: 'Transition.1',
            name: clip.transitionOut.defId || 'SMPTE_Dissolve',
            transition_type: 'SMPTE_Dissolve',
            in_offset: rationalTime(tDur / 2, fps),
            out_offset: rationalTime(tDur / 2, fps),
            metadata: {
              artmatic: { defId: clip.transitionOut.defId, side: 'out', duration: tDur },
            },
          });
        }
      }

      cursor = Math.max(cursor, clip.end);
    }

    otioTracks.push({
      OTIO_SCHEMA: 'Track.1',
      name: track.name || kind,
      kind,
      source_range: null,
      effects: [],
      markers: [],
      children,
      metadata: { artmatic: { enabled: track.enabled !== false } },
    });
  }

  for (const et of extraOverlayTracks) {
    const sorted = [...et.clips].sort((a, b) => a.start - b.start);
    const children = [];
    let cursor = 0;
    for (const oc of sorted) {
      if (oc.start > cursor + 1e-4) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: '',
          source_range: timeRange(0, oc.start - cursor, fps),
          effects: [],
          markers: [],
          metadata: {},
        });
      }
      const dur = Math.max(1 / fps, oc.end - oc.start);
      children.push({
        OTIO_SCHEMA: 'Clip.2',
        name: oc.name,
        media_references: {
          DEFAULT_MEDIA: {
            OTIO_SCHEMA: 'ExternalReference.1',
            name: baseName(oc.path),
            target_url: oc.path,
            available_range: timeRange(0, dur, fps),
            metadata: { artmatic: { kind: 'image', baked: true } },
          },
        },
        active_media_reference_key: 'DEFAULT_MEDIA',
        source_range: timeRange(0, dur, fps),
        effects: [],
        markers: [],
        metadata: {
          artmatic: {
            clipKind: 'source',
            sourceType: 'image',
            blend: oc.blend || 'normal',
            opacity: 1,
            fit: 'stretch',
          },
        },
      });
      cursor = Math.max(cursor, oc.end);
    }
    otioTracks.push({
      OTIO_SCHEMA: 'Track.1',
      name: et.name,
      kind: 'Video',
      source_range: null,
      effects: [],
      markers: [],
      children,
      metadata: { artmatic: { enabled: true } },
    });
  }

  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: project.name || 'Artmatic Timeline',
    global_start_time: rationalTime(0, fps),
    metadata: {
      artmatic: {
        fps,
        resolution: project.resolution || { w: 1920, h: 1080 },
        duration: project.duration || 0,
      },
    },
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      source_range: null,
      effects: [],
      markers,
      children: otioTracks,
      metadata: {},
    },
  };
}

export function parseOtio(text, opts = {}) {
  const doc = typeof text === 'string' ? JSON.parse(text) : text;
  if (!doc || typeof doc !== 'object' || !String(doc.OTIO_SCHEMA || '').startsWith('Timeline.')) {
    throw new Error('Not a valid OpenTimelineIO Timeline document');
  }
  const artRoot = doc.metadata?.artmatic || {};
  const stack = doc.tracks || {};

  // 当 global_start_time 缺失（如 Kdenlive 导出为 null）时，从轨道或首个片段的 source_range.rate 推断帧率
  let inferredRate = 0;
  if (!(Number(artRoot.fps) > 0) && !(Number(doc.global_start_time?.rate) > 0)) {
    for (const t of stack.children || []) {
      const trRate = Number(t?.source_range?.duration?.rate || t?.source_range?.start_time?.rate || 0);
      if (trRate > 0) {
        inferredRate = trRate;
        break;
      }
      for (const item of t?.children || []) {
        const cr = Number(item?.source_range?.duration?.rate || item?.source_range?.start_time?.rate || 0);
        if (cr > 0) {
          inferredRate = cr;
          break;
        }
      }
      if (inferredRate > 0) break;
    }
  }

  const fps =
    Number(artRoot.fps) > 0
      ? Number(artRoot.fps)
      : Number(doc.global_start_time?.rate) > 0
        ? Number(doc.global_start_time.rate)
        : inferredRate > 0
          ? inferredRate
          : 30;
  const resolution =
    artRoot.resolution?.w > 0 && artRoot.resolution?.h > 0
      ? { w: Math.round(artRoot.resolution.w), h: Math.round(artRoot.resolution.h) }
      : { w: 1920, h: 1080 };

  const markers = (stack.markers || [])
    .filter((m) => m && m.marked_range?.start_time)
    .map((m) => ({
      name: String(m.name || 'Marker'),
      start: Math.max(0, rtToSec(m.marked_range.start_time, fps)),
    }));

  const tracks = [];
  let maxEnd = Number(artRoot.duration) > 0 ? Number(artRoot.duration) : 0;

  for (const t of stack.children || []) {
    if (!t || !String(t.OTIO_SCHEMA || '').startsWith('Track.')) continue;
    const isAudio = String(t.kind || '').toLowerCase() === 'audio';
    const clips = [];
    const transitions = [];
    let cursor = 0;

    for (const item of t.children || []) {
      const schema = String(item?.OTIO_SCHEMA || '');
      if (schema.startsWith('Gap.')) {
        const dur = item.source_range?.duration ? rtToSec(item.source_range.duration, fps) : 0;
        cursor += Math.max(0, dur);
        continue;
      }
      if (schema.startsWith('Transition.')) {
        const tMeta = item.metadata?.artmatic || {};
        const dur =
          Number(tMeta.duration) > 0
            ? Number(tMeta.duration)
            : rtToSec(item.in_offset, fps) + rtToSec(item.out_offset, fps);
        transitions.push({
          afterIndex: clips.length - 1,
          defId: String(tMeta.defId || 'fade'),
          side: tMeta.side === 'in' ? 'in' : 'out',
          duration: Math.max(0.05, dur || 0.5),
        });
        continue;
      }
      if (!schema.startsWith('Clip.')) continue;

      const meta = item.metadata?.artmatic || {};
      const sr = item.source_range || {};
      const srcIn = sr.start_time ? Math.max(0, rtToSec(sr.start_time, fps)) : 0;
      let speed = Number(meta.speed) > 0 ? Number(meta.speed) : 1;
      for (const ef of item.effects || []) {
        if (String(ef?.OTIO_SCHEMA || '').startsWith('LinearTimeWarp.') && Number(ef.time_scalar) > 0) {
          speed = Number(ef.time_scalar);
        }
      }
      const rawDur = sr.duration ? rtToSec(sr.duration, fps) : 1;
      const dur = Math.max(1 / fps, rawDur / speed);
      const start = cursor;
      const end = start + dur;
      cursor = end;
      if (end > maxEnd) maxEnd = end;

      const activeKey = item.active_media_reference_key || 'DEFAULT_MEDIA';
      const ref = item.media_references?.[activeKey] || item.media_reference || null;
      const targetUrl =
        ref && String(ref.OTIO_SCHEMA || '').startsWith('ExternalReference.')
          ? String(ref.target_url || '')
          : '';
      const refName =
        ref && String(ref.OTIO_SCHEMA || '').startsWith('ExternalReference.')
          ? baseName(targetUrl || ref.name || '')
          : '';

      clips.push({
        label: String(item.name || refName || 'Clip'),
        start,
        end,
        srcIn,
        speed,
        sourceType: meta.sourceType || (isAudio ? 'audio' : targetUrl ? 'video' : 'solid'),
        targetUrl,
        mediaName: refName,
        mediaKind: ref?.metadata?.artmatic?.kind || (isAudio ? 'audio' : 'video'),
        color: meta.color || '#000000',
        text: typeof meta.text === 'string' ? meta.text : '',
        blend: VALID_BLENDS.has(meta.blend) ? meta.blend : 'normal',
        opacity: Number.isFinite(Number(meta.opacity)) ? Math.max(0, Math.min(1, Number(meta.opacity))) : 1,
        fit: meta.fit === 'cover' || meta.fit === 'stretch' ? meta.fit : 'contain',
        transform: meta.transform || null,
        fadeSec: Number(meta.fadeSec) > 0 ? Number(meta.fadeSec) : 0,
        gainDb: Number(meta.gainDb) || 0,
        fadeIn: Number(meta.fadeIn) || 0,
        fadeOut: Number(meta.fadeOut) || 0,
        curves: meta.curves || null,
      });
    }

    tracks.push({
      name: String(t.name || (isAudio ? 'Audio' : 'Video')),
      kind: isAudio ? 'audio' : 'visual',
      clips,
      transitions,
    });
  }

  const nonEmptyTracks = tracks.filter((t) => t.clips.length > 0);
  const finalTracks = nonEmptyTracks.length > 0 ? nonEmptyTracks : tracks;
  const fallbackName = typeof opts.fallbackName === 'string' ? opts.fallbackName.replace(/\.otio$/i, '').trim() : '';

  return {
    name: String(doc.name || '').trim() || fallbackName || 'OTIO Timeline',
    fps,
    resolution,
    duration: Math.max(1, maxEnd),
    markers,
    tracks: finalTracks,
  };
}

async function applyClipCurves(api, clipId, curves) {
  if (!curves || typeof curves !== 'object') return;
  for (const [param, curve] of Object.entries(curves)) {
    if (!curve || !Array.isArray(curve.keys) || curve.keys.length === 0) continue;
    await api.timeline.command('set_curve', { clipId, param, curve });
  }
}

async function importParsedTimeline(api, parsed) {
  const assetByBase = indexAssetsByBase(api);
  const pending = [];
  let importedCount = 0;

  await api.timeline.command('set_project', {
    name: parsed.name,
    fps: parsed.fps,
    resolution: parsed.resolution,
    duration: parsed.duration,
  });

  for (const trackSpec of parsed.tracks) {
    const addedTrack = await api.timeline.command('add_track', {
      kind: trackSpec.kind,
      name: trackSpec.name,
    });
    const trackId = addedTrack.trackId;
    const clipIds = [];

    for (const c of trackSpec.clips) {
      if (trackSpec.kind === 'audio') {
        const asset = c.mediaName ? assetByBase.get(normKey(c.mediaName)) : null;
        if (asset && (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false))) {
          const added = await api.timeline.command('add_clip', {
            trackId,
            kind: 'audio',
            start: c.start,
            end: c.end,
            label: c.label,
            assetId: asset.id,
            srcIn: c.srcIn,
            fadeSec: c.fadeSec,
          });
          const clipId = added.clipId;
          clipIds.push(clipId);
          const patch = {};
          if (c.gainDb) patch.gainDb = c.gainDb;
          if (c.fadeIn) patch.fadeIn = c.fadeIn;
          if (c.fadeOut) patch.fadeOut = c.fadeOut;
          if (Object.keys(patch).length) {
            await api.timeline.command('set_clip_props', { clipId, patch });
          }
          await applyClipCurves(api, clipId, c.curves);
          importedCount++;
        } else {
          clipIds.push(null);
          if (c.mediaName) {
            pending.push({
              kind: 'audio',
              trackId,
              trackName: trackSpec.name,
              clipId: null,
              mediaName: c.mediaName,
              targetUrl: c.targetUrl,
              label: c.label,
              start: c.start,
              end: c.end,
              srcIn: c.srcIn,
              speed: c.speed,
              fadeSec: c.fadeSec,
              gainDb: c.gainDb,
              fadeIn: c.fadeIn,
              fadeOut: c.fadeOut,
              curves: c.curves,
            });
          }
        }
        continue;
      }

      let added;
      if (c.sourceType === 'solid' && !c.mediaName) {
        added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'solid',
          start: c.start,
          end: c.end,
          label: c.label,
          color: c.color || '#000000',
          blend: c.blend,
          opacity: c.opacity,
          fit: 'stretch',
          fadeSec: c.fadeSec,
        });
      } else if ((c.sourceType === 'subtitle' || c.sourceType === 'text') && c.text && !c.mediaName) {
        added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'subtitle',
          start: c.start,
          end: c.end,
          label: c.label,
          text: c.text,
          blend: c.blend,
          opacity: c.opacity,
          fadeSec: c.fadeSec,
        });
      } else {
        const asset = c.mediaName ? assetByBase.get(normKey(c.mediaName)) : null;
        if (asset && (asset.kind === 'video' || asset.kind === 'image')) {
          added = await api.timeline.command('add_clip', {
            trackId,
            kind: asset.kind,
            start: c.start,
            end: c.end,
            label: c.label,
            assetId: asset.id,
            ...(asset.kind === 'video' ? { srcIn: c.srcIn, speed: c.speed } : {}),
            blend: c.blend,
            opacity: c.opacity,
            fit: c.fit,
            fadeSec: c.fadeSec,
          });
        } else {
          const phLabel = c.mediaName ? `[缺失] ${c.mediaName}` : c.label;
          added = await api.timeline.command('add_clip', {
            trackId,
            kind: 'solid',
            start: c.start,
            end: c.end,
            label: phLabel,
            color: MISSING_COLOR,
            blend: c.blend,
            opacity: c.opacity,
            fit: 'stretch',
            fadeSec: c.fadeSec,
          });
          if (c.mediaName) {
            pending.push({
              kind: 'visual',
              trackId,
              trackName: trackSpec.name,
              clipId: added.clipId,
              mediaName: c.mediaName,
              targetUrl: c.targetUrl,
              label: c.label,
              start: c.start,
              end: c.end,
              srcIn: c.srcIn,
              speed: c.speed,
              fadeSec: c.fadeSec,
              blend: c.blend,
              opacity: c.opacity,
              fit: c.fit,
              transform: c.transform,
              curves: c.curves,
            });
          }
        }
      }

      const clipId = added.clipId;
      clipIds.push(clipId);
      if (c.transform) {
        await api.timeline.command('set_clip_props', {
          clipId,
          patch: { transform: c.transform },
        });
      }
      await applyClipCurves(api, clipId, c.curves);
      importedCount++;
    }

    for (const tr of trackSpec.transitions || []) {
      const targetIdx = tr.side === 'in' ? tr.afterIndex + 1 : tr.afterIndex;
      const clipId = clipIds[targetIdx];
      if (!clipId) continue;
      try {
        await api.timeline.command('set_transition', {
          clipId,
          defId: tr.defId,
          duration: tr.duration,
          side: tr.side,
        });
      } catch (err) {
        api.log('skip transition', tr.defId, String(err));
      }
    }
  }

  for (const m of parsed.markers || []) {
    await api.timeline.command('edit_sections', {
      op: 'add',
      start: m.start,
      name: m.name,
    });
  }

  const prev = api.state.get(RELINK_STATE_KEY);
  const next = Array.isArray(prev) ? [...prev, ...pending] : pending;
  api.state.set(RELINK_STATE_KEY, next);

  const missingCount = pending.length;
  api.ui.notify(
    missingCount > 0
      ? `OTIO 已导入 ${importedCount} 个片段，${missingCount} 处素材待重连`
      : `OTIO 已导入 ${importedCount} 个片段`,
    missingCount > 0 ? 'info' : 'success',
  );
  return { imported: importedCount, missing: missingCount };
}

function isAssetCompatible(asset, entryKind) {
  if (!asset) return false;
  if (entryKind === 'audio') return asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false);
  return asset.kind === 'video' || asset.kind === 'image';
}

function normStem(name) {
  const b = normKey(name);
  const dot = b.lastIndexOf('.');
  return dot > 0 ? b.slice(0, dot) : b;
}

function cleanMediaStem(name) {
  return normStem(name)
    .replace(/(?:[-_](?:\d+(?:\.\d+)?fps|proxy|transcode|edit))+$/i, '')
    .replace(/0{2,}\d+$/, '');
}

function matchRelinkAsset(mediaName, entryKind, assets, overrides) {
  const compatible = assets.filter((a) => isAssetCompatible(a, entryKind));
  if (overrides && typeof overrides === 'object') {
    const forcedId = overrides[mediaName] || overrides[normKey(mediaName)];
    if (forcedId) return compatible.find((a) => a.id === forcedId) || null;
  }
  const key = normKey(mediaName);
  const exact = compatible.find((a) => normKey(a.name) === key);
  if (exact) return exact;
  const stem = normStem(mediaName);
  const byStem = compatible.filter((a) => normStem(a.name) === stem);
  if (byStem.length === 1) return byStem[0];
  const clean = cleanMediaStem(mediaName);
  if (clean) {
    const byClean = compatible.filter((a) => cleanMediaStem(a.name) === clean);
    if (byClean.length === 1) return byClean[0];
  }
  return null;
}

export async function relinkPending(api, overrides = null) {
  const raw = api.state.get(RELINK_STATE_KEY);
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length) return { relinked: 0, remaining: 0 };

  const assets = api.assets.list();
  const remaining = [];
  let relinked = 0;

  await api.transaction('重连缺失素材', async () => {
    for (const entry of list) {
      const asset = matchRelinkAsset(entry.mediaName, entry.kind, assets, overrides);
      if (!asset) {
        remaining.push(entry);
        continue;
      }
      if (entry.kind === 'audio' && (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false))) {
        const added = await api.timeline.command('add_clip', {
          trackId: entry.trackId,
          kind: 'audio',
          start: entry.start,
          end: entry.end,
          label: entry.label || asset.name,
          assetId: asset.id,
          srcIn: entry.srcIn || 0,
          fadeSec: entry.fadeSec || 0,
        });
        const patch = {};
        if (entry.gainDb) patch.gainDb = entry.gainDb;
        if (entry.fadeIn) patch.fadeIn = entry.fadeIn;
        if (entry.fadeOut) patch.fadeOut = entry.fadeOut;
        if (Object.keys(patch).length) {
          await api.timeline.command('set_clip_props', { clipId: added.clipId, patch });
        }
        await applyClipCurves(api, added.clipId, entry.curves);
        relinked++;
        continue;
      }
      if (entry.kind === 'visual' && (asset.kind === 'video' || asset.kind === 'image')) {
        if (entry.clipId) {
          try {
            await api.timeline.command('remove_clip', { clipId: entry.clipId });
          } catch {
            /* placeholder may already have been deleted */
          }
        }
        const added = await api.timeline.command('add_clip', {
          trackId: entry.trackId,
          kind: asset.kind,
          start: entry.start,
          end: entry.end,
          label: entry.label || asset.name,
          assetId: asset.id,
          ...(asset.kind === 'video' ? { srcIn: entry.srcIn || 0, speed: entry.speed || 1 } : {}),
          blend: entry.blend || 'normal',
          opacity: entry.opacity ?? 1,
          fit: entry.fit || 'contain',
          fadeSec: entry.fadeSec || 0,
        });
        if (entry.transform) {
          await api.timeline.command('set_clip_props', {
            clipId: added.clipId,
            patch: { transform: entry.transform },
          });
        }
        await applyClipCurves(api, added.clipId, entry.curves);
        relinked++;
        continue;
      }
      remaining.push(entry);
    }
  });

  api.state.set(RELINK_STATE_KEY, remaining);
  api.ui.notify(`已重连 ${relinked} 处素材，剩余 ${remaining.length} 处`, relinked > 0 ? 'success' : 'info');
  return { relinked, remaining: remaining.length };
}

function mountRelinkPanel(el, api, title) {
  const style = document.createElement('style');
  style.textContent = `
    .rl-wrap { font-family: var(--font-ui, system-ui, sans-serif); font-size: var(--fs-sm, 11px); line-height: 1.4; color: var(--text-primary); padding: var(--sp-4, 8px); display: flex; flex-direction: column; gap: var(--sp-3, 6px); height: 100%; box-sizing: border-box; }
    .rl-head { display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: var(--sp-2, 4px); }
    .rl-title { font-weight: 600; font-size: var(--fs-sm, 11px); }
    .rl-muted { color: var(--text-muted); font-size: var(--fs-xs, 10px); }
    .rl-list { flex: 1; overflow: auto; display: flex; flex-direction: column; gap: var(--sp-2, 4px); }
    .rl-item { padding: var(--sp-3, 6px); border: 1px solid var(--border); border-radius: var(--radius-sm, 4px); background: var(--surface-2); display: flex; flex-direction: column; gap: var(--sp-2, 4px); }
    .rl-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2, 4px); }
    .rl-name { font-family: var(--font-mono, monospace); font-size: var(--fs-xs, 10px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rl-ctrl { display: flex; align-items: center; gap: var(--sp-2, 4px); }
    .rl-wrap select, .rl-wrap button { font-family: inherit; font-size: var(--fs-sm, 11px); height: var(--control-h, 22px); box-sizing: border-box; border-radius: var(--radius-sm, 4px); }
    .rl-wrap select { flex: 1; min-width: 0; border: 1px solid var(--border-control, var(--border)); background: var(--surface-1); color: var(--text-primary); padding: 0 var(--sp-2, 4px); }
    .rl-wrap button { border: 1px solid var(--border-control, var(--border)); background: var(--surface-1); color: var(--text-secondary); padding: 0 var(--sp-4, 8px); cursor: pointer; flex-shrink: 0; }
    .rl-wrap button:hover:not(:disabled) { background: var(--surface-hover); color: var(--text-primary); }
    .rl-wrap button:disabled { opacity: .45; cursor: default; }
    .rl-wrap button.primary { background: var(--accent); border-color: var(--accent-border, var(--accent)); color: var(--accent-on); }
    .rl-wrap button.primary:hover:not(:disabled) { filter: brightness(1.06); color: var(--accent-on); }
    .rl-foot { display: flex; gap: var(--sp-2, 4px); padding-top: var(--sp-2, 4px); border-top: 1px solid var(--border); }
    .rl-foot .primary { flex: 1; }
  `;
  const wrap = document.createElement('div');
  wrap.className = 'rl-wrap';
  el.innerHTML = '';
  el.append(style, wrap);

  const render = () => {
    const raw = api.state.get(RELINK_STATE_KEY);
    const list = Array.isArray(raw) ? raw : [];
    const assets = api.assets.list();
    wrap.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'rl-head';
    head.innerHTML = `<span class="rl-title">${title}</span><span class="rl-muted">${list.length} 项</span>`;
    wrap.append(head);

    const listEl = document.createElement('div');
    listEl.className = 'rl-list';
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rl-muted';
      empty.textContent = '当前没有待重连的缺失素材。';
      listEl.append(empty);
    } else {
      const groups = new Map();
      for (const it of list) {
        const key = it.mediaName || '';
        if (!groups.has(key)) groups.set(key, { mediaName: key, visual: 0, audio: 0 });
        const g = groups.get(key);
        if (it.kind === 'audio') g.audio++;
        else g.visual++;
      }
      for (const g of groups.values()) {
        const itemEl = document.createElement('div');
        itemEl.className = 'rl-item';
        const kindLabel = [g.visual ? `画面 ×${g.visual}` : '', g.audio ? `音频 ×${g.audio}` : ''].filter(Boolean).join(' · ');
        const row = document.createElement('div');
        row.className = 'rl-row';
        row.innerHTML = `<span class="rl-name" title="${g.mediaName.replace(/"/g, '&quot;')}">${g.mediaName.replace(/[<>&]/g, '')}</span><span class="rl-muted" style="flex-shrink:0;">${kindLabel}</span>`;

        const ctrl = document.createElement('div');
        ctrl.className = 'rl-ctrl';
        const sel = document.createElement('select');
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '选择素材池条目…';
        sel.append(emptyOpt);
        const primaryKind = g.visual > 0 ? 'visual' : 'audio';
        const autoHit = matchRelinkAsset(g.mediaName, primaryKind, assets, null);
        for (const a of assets) {
          if (!isAssetCompatible(a, primaryKind)) continue;
          const opt = document.createElement('option');
          opt.value = a.id;
          opt.textContent = a.name;
          if (autoHit && autoHit.id === a.id) opt.selected = true;
          sel.append(opt);
        }
        const oneBtn = document.createElement('button');
        oneBtn.textContent = '重连';
        oneBtn.onclick = () => {
          if (!sel.value) return;
          void relinkPending(api, { [g.mediaName]: sel.value }).then(render);
        };
        ctrl.append(sel, oneBtn);
        itemEl.append(row, ctrl);
        listEl.append(itemEl);
      }
    }
    wrap.append(listEl);

    const foot = document.createElement('div');
    foot.className = 'rl-foot';
    const btnRelink = document.createElement('button');
    btnRelink.className = 'primary';
    btnRelink.textContent = '全部重连';
    btnRelink.disabled = list.length === 0;
    btnRelink.onclick = () => void relinkPending(api).then(render);
    const btnClear = document.createElement('button');
    btnClear.textContent = '清空';
    btnClear.disabled = list.length === 0;
    btnClear.onclick = () => {
      api.state.set(RELINK_STATE_KEY, []);
      render();
    };
    foot.append(btnRelink, btnClear);
    wrap.append(foot);
  };
  render();
  const offProj = api.on('project', render);
  const offTheme = api.on('theme', render);
  return () => {
    offProj();
    offTheme();
  };
}

export const plugin = {
  format: 'artmatic-plugin',
  apiVersion: 5,
  id: 'example-otio-io',
  name: 'OpenTimelineIO 导入/导出',
  version: '1.0.0',
  license: 'Apache-2.0',
  permissions: ['timeline:write', 'typography:write', 'export:fs', 'import:file'],

  panels: [
    {
      id: 'relink-panel',
      name: 'OTIO 素材重连',
      icon: 'link',
      kind: 'float',
      width: 340,
      height: 360,
      render: (el, api) => mountRelinkPanel(el, api, 'OTIO 缺失素材'),
    },
  ],

  actions: [
    {
      id: 'relink',
      name: '重连缺失素材',
      desc: '按文件名将待重连的 OTIO 占位片段或音频恢复为当前素材池中的媒体。',
      params: [],
      run: (api) => relinkPending(api),
    },
  ],

  exporters: [
    {
      id: 'export-otio',
      name: 'OpenTimelineIO (.otio)',
      desc: '导出标准 OTIO 时间轴；ZIP/目录模式可打包工程素材并烘焙生成式与排版静帧。',
      extensions: ['.otio'],
      outputModes: ['file', 'zip', 'directory'],
      params: [
        { key: 'includeMedia', labelKey: '打包工程素材', type: 'checkbox', defaultValue: 1 },
        {
          key: 'bakeProcedural',
          labelKey: '烘焙生成式/3D 片段',
          type: 'select',
          defaultValue: 'none',
          options: [
            { value: 'none', labelKey: '不烘焙' },
            { value: 'video', labelKey: '视频 (MP4)' },
            { value: 'still', labelKey: '静帧 (PNG)' },
          ],
        },
        {
          key: 'bakeTypography',
          labelKey: '烘焙排版片段',
          type: 'select',
          defaultValue: 'none',
          options: [
            { value: 'none', labelKey: '不烘焙' },
            { value: 'video', labelKey: '视频 (MP4)' },
            { value: 'still', labelKey: '静帧 (PNG)' },
          ],
        },
      ],
      preflight(api, args) {
        const snap = api.project.snapshot();
        if (!snap) return { warnings: [] };
        const warnings = [];
        const proc = hasProceduralVisual(snap);
        const { fxOverlay, fxBake } = countEffectClips(snap);
        const procMode = normalizeBakeMode(args.bakeProcedural);
        const typoMode = normalizeBakeMode(args.bakeTypography);
        if (proc > 0) {
          warnings.push({
            code: 'procedural-clips',
            message: procMode === 'video'
              ? `${proc} 个生成式/3D 片段将烘焙为 MP4 视频`
              : procMode === 'still'
                ? `${proc} 个生成式/3D 片段将烘焙为静帧`
                : `${proc} 个生成式/3D 片段无法在 OTIO 中直译（仅保留引用占位）`,
          });
        }
        if (fxOverlay > 0) {
          warnings.push({
            code: 'effect-overlays',
            message: `${fxOverlay} 项特效叠加层将生成透明 PNG`,
          });
        }
        if (fxBake > 0 && procMode !== 'none') {
          warnings.push({
            code: 'effect-baked',
            message: `${fxBake} 个特效片段将按合成画面烘焙`,
          });
        }
        const mediaIds = args.includeMedia ? collectReferencedMedia(snap) : [];
        const typo = typoMode !== 'none' ? countTypographyClips(snap) : 0;
        return {
          warnings,
          estimatedFiles: 1 + mediaIds.length + (procMode !== 'none' ? proc + fxBake : 0) + typo + fxOverlay,
        };
      },
      async run(api, args, ctx) {
        const snap = api.project.snapshot();
        if (!snap) throw new Error('No active project');
        const bundle = ctx.output.mode !== 'file';
        const procMode = normalizeBakeMode(args.bakeProcedural);
        const typoMode = normalizeBakeMode(args.bakeTypography);
        const mediaMap = new Map();
        const bakedMap = new Map();
        const effectOverlaysMap = new Map();
        const pngHashToPath = new Map();
        const fxOverlayCache = new Map();
        const stem = safeFileStem(snap.name);
        const mediaIds = bundle && args.includeMedia ? collectReferencedMedia(snap) : [];
        const bakeItems = [];
        const entries = [];
        let fxFiles = 0;

        if (bundle) {
          const ovSize = overlaySizeForProject(snap);
          for (const tr of snap.tracks || []) {
            if (tr.kind !== 'visual') continue;
            for (const c of tr.clips || []) {
              if (c.kind === 'effect') {
                const { overlays, hasNonOverlay } = analyzeEffectClip(c);
                if (overlays.length > 0) {
                  const list = [];
                  for (const ov of overlays) {
                    let rel = fxOverlayCache.get(ov.key);
                    if (!rel) {
                      rel = `baked/fx_${ov.key}.png`;
                      const pngBytes = buildFxOverlayPng(ov.kind, ovSize.w, ovSize.h, ov.params);
                      fxOverlayCache.set(ov.key, rel);
                      entries.push({ path: rel, data: new Blob([pngBytes], { type: 'image/png' }) });
                      fxFiles++;
                    }
                    list.push({ path: rel, kind: ov.kind, blend: ov.blend });
                  }
                  effectOverlaysMap.set(c.id, list);
                } else if (hasNonOverlay && procMode !== 'none') {
                  bakeItems.push({ clip: c, trackId: undefined, mode: procMode });
                }
                continue;
              }
              if (c.kind !== 'source') continue;
              const isProc = c.source.type === 'algo' || c.source.type === 'three' || c.source.type === 'layout';
              const isTypo = c.source.type === 'text';
              if (isProc && procMode !== 'none') {
                bakeItems.push({ clip: c, trackId: tr.id, mode: procMode });
              } else if (isTypo && typoMode !== 'none') {
                const effectiveMode =
                  typoMode === 'video' && !isTypographyAnimated(c.source.doc, c) ? 'still' : typoMode;
                bakeItems.push({ clip: c, trackId: tr.id, mode: effectiveMode });
              }
            }
          }
        }

        const totalSteps = 1 + mediaIds.length + bakeItems.length;
        let step = 0;

        for (const assetId of mediaIds) {
          if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const meta = ctx.assets.meta(assetId);
          const blob = await ctx.assets.readBlob(assetId);
          if (meta && blob) {
            const rel = `media/${safeFileStem(meta.name)}`;
            mediaMap.set(assetId, rel);
            entries.push({ path: rel, data: blob });
          }
          ctx.reportProgress(++step / totalSteps);
        }

        let uniqueBakedFiles = 0;
        for (const item of bakeItems) {
          if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          let blob = null;
          let ext = 'png';
          const renderOpts = item.trackId ? { onlyTrackId: item.trackId } : {};
          if (item.mode === 'video' && typeof ctx.renderVideo === 'function') {
            blob = await ctx.renderVideo(
              { fromSec: item.clip.start, toSec: item.clip.end },
              renderOpts,
            );
            if (blob) ext = 'mp4';
          }
          if (!blob) {
            const tMid = item.clip.start + (item.clip.end - item.clip.start) * 0.5;
            blob = await ctx.renderFrame(tMid, { ...renderOpts, format: 'png' });
            ext = 'png';
          }
          let rel;
          if (ext === 'png') {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const hash = fnv1aHex(bytes);
            if (pngHashToPath.has(hash)) {
              rel = pngHashToPath.get(hash);
            } else {
              rel = `baked/${safeFileStem(item.clip.id)}.png`;
              pngHashToPath.set(hash, rel);
              entries.push({ path: rel, data: blob });
              uniqueBakedFiles++;
            }
          } else {
            rel = `baked/${safeFileStem(item.clip.id)}.${ext}`;
            entries.push({ path: rel, data: blob });
            uniqueBakedFiles++;
          }
          bakedMap.set(item.clip.id, rel);
          ctx.reportProgress(++step / totalSteps);
        }

        const json = JSON.stringify(serializeOtio(snap, { mediaMap, bakedMap, effectOverlaysMap }), null, 2);
        const bytes = new TextEncoder().encode(json);
        const mainPath = `${stem}.otio`;
        if (ctx.output.mode === 'file') {
          await ctx.output.writeFile(mainPath, bytes);
        } else {
          entries.push({ path: mainPath, data: bytes });
          if (ctx.output.mode === 'zip') await ctx.output.writeZip(`${stem}.zip`, entries);
          else await ctx.output.writeDirectory(entries);
        }
        ctx.reportProgress(1);
        return { files: 1 + mediaMap.size + uniqueBakedFiles + fxFiles, bytes: bytes.byteLength };
      },
    },
  ],

  importers: [
    {
      id: 'import-otio',
      name: 'OpenTimelineIO (.otio)',
      desc: '导入标准 OTIO 时间轴，保留片段、曲线、转场与标记，并记录缺失素材供一键重连。',
      extensions: ['.otio'],
      targetProject: true,
      params: [],
      async run(api, file) {
        const text = await file.text();
        const parsed = parseOtio(text, { fallbackName: file?.name || '' });
        return importParsedTimeline(api, parsed);
      },
    },
  ],
};
