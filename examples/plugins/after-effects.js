/**
 * example-after-effects — Adobe After Effects (.jsx 导出 / .aejson 双向回导) 示例插件（API v5）。
 *
 * - 导出（.jsx，支持 file / zip / directory）：生成可直接用 AE「文件 → 脚本 → 运行脚本文件」
 *   打开的 ExtendScript；在 zip/directory 模式下同时打包 media/、baked/（排版元素支持逐层
 *   `ctx.typography.rasterizeElement` 光栅化）、`project.aejson` 往返快照与 `export-from-ae.jsx`
 *   辅助回导脚本。
 * - 导入（.aejson，targetProject: true）：避免与内置 `.json` 冲突，解析 `artmatic-ae-comp`
 *   映射合成尺寸/帧率/时长、标记、视频/图片/纯色/文字/音频层、变换与不透明度关键帧及混合模式，
 *   缺失素材生成 [缺失] 占位并支持一键重连。
 */

const RELINK_STATE_KEY = 'pendingRelinks';
const MISSING_COLOR = '#2d3748';
const AE_FORMAT = 'artmatic-ae-comp';

const BLEND_TO_AE = {
  normal: 'BlendingMode.NORMAL',
  multiply: 'BlendingMode.MULTIPLY',
  add: 'BlendingMode.ADD',
  screen: 'BlendingMode.SCREEN',
  overlay: 'BlendingMode.OVERLAY',
  difference: 'BlendingMode.DIFFERENCE',
  exclusion: 'BlendingMode.EXCLUSION',
  subtract: 'BlendingMode.SUBTRACT',
};

const AE_TO_BLEND = {
  NORMAL: 'normal',
  MULTIPLY: 'multiply',
  ADD: 'add',
  SCREEN: 'screen',
  OVERLAY: 'overlay',
  DIFFERENCE: 'difference',
  EXCLUSION: 'exclusion',
  SUBTRACT: 'subtract',
};

function baseName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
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
  const s = String(name || 'composition').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return s || 'composition';
}

function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map(
    (v) => Math.round(v * 1000) / 1000,
  );
}

function rgb01ToHex(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return '#000000';
  const ch = (v) =>
    Math.max(0, Math.min(255, Math.round(Number(v) * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function indexAssetsByBase(api) {
  const map = new Map();
  for (const asset of api.assets.list()) {
    const key = normKey(asset.name);
    if (key && !map.has(key)) map.set(key, asset);
  }
  return map;
}

function collectReferencedMedia(project) {
  const ids = new Set();
  for (const tr of project.tracks || []) {
    for (const c of tr.clips || []) {
      if (c.kind === 'audio' && c.assetId) ids.add(c.assetId);
      if (c.kind === 'source' && (c.source.type === 'video' || c.source.type === 'image') && c.source.assetId) {
        ids.add(c.source.assetId);
      }
      if (c.kind === 'source' && c.source.type === 'text') {
        for (const el of c.source.doc?.elements || []) {
          if (el && el.visible !== false && isReusableImageElement(el, project)) {
            ids.add(el.assetId);
          }
        }
      }
    }
  }
  return [...ids];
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
        const idx = (y * w + x) * 4;
        rgba[idx + 3] = Math.round(t * t * maxAlpha);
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

function isReusableImageElement(el, project) {
  if (!el || el.kind !== 'image') return false;
  if (!el.assetId || !project.assets || !project.assets[el.assetId]) return false;
  if (el.crop || el.key || el.quad || el.adjust || el.recolor || el.border || el.filter) return false;
  if (Number(el.radius) > 0) return false;
  if (Array.isArray(el.shadows) && el.shadows.length > 0) return false;
  return true;
}

function isPureSolidRect(el) {
  if (!el || el.kind !== 'shape' || el.shape !== 'rect') return false;
  if (!el.fill || el.fill.kind !== 'solid' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(el.fill.color || ''))) {
    return false;
  }
  if (el.stroke || el.corners || el.imageFill) return false;
  if (Number(el.radius) > 0) return false;
  if (Array.isArray(el.shadows) && el.shadows.length > 0) return false;
  return true;
}

function sampleTrackKeysAt(keys, t, fallback) {
  if (!keys || keys.length === 0) return fallback;
  if (keys.length === 1 || t <= keys[0].t) return Number(keys[0].v);
  const last = keys[keys.length - 1];
  if (t >= last.t) return Number(last.v);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      if (!(span > 1e-6)) return Number(b.v);
      const u = (t - a.t) / span;
      return Number(a.v) + (Number(b.v) - Number(a.v)) * u;
    }
  }
  return fallback;
}

function extractElementKeyframes(el, clipStart, basePos, baseScale, baseRotDeg, clipOpacity, sxComp, syComp) {
  const anims = Array.isArray(el?.animations) ? el.animations : [];
  const byProp = new Map();
  for (const a of anims) {
    if (!a || a.enabled === false || a.kind !== 'tracks') continue;
    const prop = String(a.prop || '');
    if (!['x', 'y', 'sx', 'sy', 'rot', 'opacity'].includes(prop)) continue;
    const keys = (Array.isArray(a.keys) ? a.keys : [])
      .filter((k) => Number.isFinite(Number(k?.t)) && Number.isFinite(Number(k?.v)))
      .map((k) => ({ t: Number(k.t), v: Number(k.v) }))
      .sort((p, q) => p.t - q.t);
    if (keys.length > 0) byProp.set(prop, keys);
  }

  const keyframes = {};
  const round2 = (v) => Math.round(v * 100) / 100;

  if (byProp.has('x') || byProp.has('y')) {
    const kx = byProp.get('x') || [];
    const ky = byProp.get('y') || [];
    const times = [...new Set([...kx.map((k) => k.t), ...ky.map((k) => k.t)])].sort((a, b) => a - b);
    keyframes.position = times.map((t) => ({
      t: Math.round((clipStart + t) * 10000) / 10000,
      v: [
        round2(basePos[0] + sampleTrackKeysAt(kx, t, 0) * sxComp),
        round2(basePos[1] + sampleTrackKeysAt(ky, t, 0) * syComp),
      ],
    }));
  }

  if (byProp.has('sx') || byProp.has('sy')) {
    const ksx = byProp.get('sx') || [];
    const ksy = byProp.get('sy') || [];
    const times = [...new Set([...ksx.map((k) => k.t), ...ksy.map((k) => k.t)])].sort((a, b) => a - b);
    keyframes.scale = times.map((t) => ({
      t: Math.round((clipStart + t) * 10000) / 10000,
      v: [
        round2(baseScale[0] * sampleTrackKeysAt(ksx, t, 1)),
        round2(baseScale[1] * sampleTrackKeysAt(ksy, t, 1)),
      ],
    }));
  }

  if (byProp.has('rot')) {
    keyframes.rotation = byProp.get('rot').map((k) => ({
      t: Math.round((clipStart + k.t) * 10000) / 10000,
      v: round2(baseRotDeg + k.v),
    }));
  }

  if (byProp.has('opacity')) {
    keyframes.opacity = byProp.get('opacity').map((k) => ({
      t: Math.round((clipStart + k.t) * 10000) / 10000,
      v: Math.max(0, Math.min(1, Math.round(k.v * clipOpacity * 10000) / 10000)),
    }));
  }

  return keyframes;
}

function countProceduralAndTypo(project) {
  let proc = 0;
  let typo = 0;
  let fxOverlay = 0;
  let fxBake = 0;
  for (const tr of project.tracks || []) {
    if (tr.kind !== 'visual') continue;
    for (const c of tr.clips || []) {
      if (c.kind === 'effect') {
        const info = analyzeEffectClip(c);
        if (info.overlays.length > 0) fxOverlay += info.overlays.length;
        else if (info.hasNonOverlay) fxBake++;
        continue;
      }
      if (c.kind !== 'source') continue;
      if (c.source.type === 'algo' || c.source.type === 'three' || c.source.type === 'layout') proc++;
      if (c.source.type === 'text') typo++;
    }
  }
  return { proc, typo, fxOverlay, fxBake };
}

/* ---------------------------------------------------------- AEJSON 序列化 */

export function serializeAeJson(project, opts = {}) {
  const fps = Math.max(1, Number(project.fps) || 30);
  const w = project.resolution?.w || 1920;
  const h = project.resolution?.h || 1080;
  const duration = Math.max(1, Number(project.duration) || 1);
  const assets = project.assets || {};
  const mediaMap = opts.mediaMap || new Map();
  const bakedMap = opts.bakedMap || new Map();
  const typoLayers = opts.typoLayers || new Map();
  const effectOverlaysMap = opts.effectOverlaysMap || new Map();

  const layers = [];
  for (const tr of project.tracks || []) {
    for (const c of tr.clips || []) {
      const common = {
        name: c.label || 'Layer',
        trackName: tr.name || (tr.kind === 'audio' ? 'Audio' : 'Video'),
        inPoint: c.start,
        outPoint: c.end,
        startTime: c.start,
        fadeSec: c.fadeSec || 0,
      };
      if (c.kind === 'audio') {
        const asset = assets[c.assetId];
        layers.push({
          ...common,
          type: 'audio',
          mediaPath: asset ? mediaMap.get(asset.id) || asset.name : '',
          srcIn: c.srcIn || 0,
          gainDb: c.gainDb || 0,
        });
      } else if (c.kind === 'effect') {
        if (effectOverlaysMap.has(c.id)) {
          for (const ov of effectOverlaysMap.get(c.id)) {
            const ovW = ov.w || w;
            const ovH = ov.h || h;
            layers.push({
              ...common,
              name: `${c.label || 'Effect'} - ${ov.kind}`,
              type: 'footage',
              mediaKind: 'image',
              mediaPath: ov.path,
              blendMode: String(ov.blend || 'normal').toUpperCase(),
              opacity: 100,
              position: [w / 2, h / 2],
              scale: [Math.round((w / ovW) * 10000) / 100, Math.round((h / ovH) * 10000) / 100],
              rotation: 0,
              keyframes: {},
            });
          }
        } else if (bakedMap.has(c.id)) {
          const bakedRel = bakedMap.get(c.id);
          layers.push({
            ...common,
            type: 'footage',
            mediaKind: isVideoPath(bakedRel) ? 'video' : 'image',
            mediaPath: bakedRel,
            blendMode: 'NORMAL',
            opacity: 100,
            position: [w / 2, h / 2],
            scale: [100, 100],
            rotation: 0,
            keyframes: {},
          });
        } else {
          layers.push({ ...common, type: 'adjustment' });
        }
      } else if (c.kind === 'source') {
        const tf = c.transform || { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 };
        const baseLayer = {
          ...common,
          blendMode: String(c.blend || 'normal').toUpperCase(),
          opacity: Math.round((c.opacity ?? 1) * 1000) / 10,
          position: [Math.round(tf.x * w * 100) / 100, Math.round(tf.y * h * 100) / 100],
          scale: [Math.round((tf.sx ?? 1) * 10000) / 100, Math.round((tf.sy ?? 1) * 10000) / 100],
          rotation: Math.round(((tf.rot ?? 0) * 180) / Math.PI * 100) / 100,
          keyframes: {},
        };
        for (const [k, curve] of Object.entries(c.curves || {})) {
          if (curve && Array.isArray(curve.keys) && curve.keys.length) {
            baseLayer.keyframes[k] = curve.keys.map((pt) => ({ t: pt.t, v: pt.v }));
          }
        }
        if (c.source.type === 'video' || c.source.type === 'image') {
          const asset = assets[c.source.assetId];
          layers.push({
            ...baseLayer,
            type: 'footage',
            mediaKind: c.source.type,
            mediaPath: asset ? mediaMap.get(asset.id) || asset.name : '',
            srcIn: c.source.type === 'video' ? c.source.srcIn || 0 : 0,
            stretch: c.source.type === 'video' && c.source.speed > 0 ? Math.round((100 / c.source.speed) * 100) / 100 : 100,
          });
        } else if (c.source.type === 'solid') {
          layers.push({ ...baseLayer, type: 'solid', color: hexToRgb01(c.source.color || '#000000') });
        } else if (c.source.type === 'subtitle') {
          layers.push({ ...baseLayer, type: 'text', text: c.source.text || '' });
        } else if (c.source.type === 'text' && typoLayers.has(c.id)) {
          for (const elLayer of typoLayers.get(c.id)) {
            if (elLayer.type === 'solid') {
              layers.push({
                ...baseLayer,
                name: `${c.label || 'Text'} - ${elLayer.name || elLayer.id}`,
                type: 'solid',
                color: elLayer.color || [1, 1, 1],
                ...(elLayer.solidWidth ? { solidWidth: elLayer.solidWidth } : {}),
                ...(elLayer.solidHeight ? { solidHeight: elLayer.solidHeight } : {}),
                position: elLayer.position || baseLayer.position,
                scale: elLayer.scale || [100, 100],
                rotation: elLayer.rotation ?? baseLayer.rotation,
                opacity: elLayer.opacity ?? baseLayer.opacity,
                blendMode: elLayer.blendMode || baseLayer.blendMode,
                keyframes: elLayer.keyframes || {},
              });
            } else {
              layers.push({
                ...baseLayer,
                name: `${c.label || 'Text'} - ${elLayer.name || elLayer.id}`,
                type: 'footage',
                mediaKind: elLayer.mediaKind || 'image',
                mediaPath: elLayer.mediaPath || elLayer.path,
                position: elLayer.position || (elLayer.box ? [elLayer.box.x + elLayer.box.w / 2, elLayer.box.y + elLayer.box.h / 2] : baseLayer.position),
                scale: elLayer.scale || [100, 100],
                rotation: elLayer.rotation ?? baseLayer.rotation,
                opacity: elLayer.opacity ?? baseLayer.opacity,
                blendMode: elLayer.blendMode || baseLayer.blendMode,
                keyframes: elLayer.keyframes || {},
              });
            }
          }
        } else if (bakedMap.has(c.id)) {
          const bakedRel = bakedMap.get(c.id);
          layers.push({
            ...baseLayer,
            type: 'footage',
            mediaKind: isVideoPath(bakedRel) ? 'video' : 'image',
            mediaPath: bakedRel,
            scale: [100, 100],
          });
        } else if (c.source.type === 'text') {
          const text = (c.source.doc?.elements || []).filter((e) => e?.kind === 'text' || e?.type === 'text').map((e) => e.text).join('\n');
          layers.push({ ...baseLayer, type: 'text', text });
        } else {
          layers.push({ ...baseLayer, type: 'solid', color: [0.15, 0.19, 0.25] });
        }
      }
    }
  }

  return {
    format: AE_FORMAT,
    version: 1,
    comp: {
      name: project.name || 'Artmatic Comp',
      width: w,
      height: h,
      frameRate: fps,
      duration,
    },
    markers: (project.sections || []).map((s) => ({ time: s.start || 0, comment: s.name || 'Marker' })),
    layers,
  };
}

export function serializeAeJsx(aeJson) {
  const payload = JSON.stringify(aeJson, null, 2);
  return `// Generated by Artmatic example-after-effects plugin
// Run in After Effects via: File -> Scripts -> Run Script File...
(function () {
  var DATA = ${payload};
  var scriptDir = File($.fileName).parent;

  function resolveFile(rel) {
    if (!rel) return null;
    var f = new File(scriptDir.fsName + '/' + rel);
    return f.exists ? f : null;
  }

  function importFootage(rel) {
    var f = resolveFile(rel);
    if (!f) return null;
    try {
      return app.project.importFile(new ImportOptions(f));
    } catch (e) {
      return null;
    }
  }

  app.beginUndoGroup('Import ' + DATA.comp.name);
  try {
    var comp = app.project.items.addComp(
      DATA.comp.name,
      DATA.comp.width,
      DATA.comp.height,
      1,
      DATA.comp.duration,
      DATA.comp.frameRate
    );

    for (var m = 0; m < DATA.markers.length; m++) {
      var mk = DATA.markers[m];
      comp.markerProperty.setValueAtTime(mk.time, new MarkerValue(mk.comment));
    }

    for (var i = 0; i < DATA.layers.length; i++) {
      var def = DATA.layers[i];
      var layer = null;

      if (def.type === 'solid') {
        layer = comp.layers.addSolid(def.color || [0, 0, 0], def.name, def.solidWidth || DATA.comp.width, def.solidHeight || DATA.comp.height, 1, DATA.comp.duration);
      } else if (def.type === 'text') {
        layer = comp.layers.addText(def.text || '');
        layer.name = def.name;
      } else if (def.type === 'adjustment') {
        layer = comp.layers.addSolid([1, 1, 1], def.name, DATA.comp.width, DATA.comp.height, 1, DATA.comp.duration);
        layer.adjustmentLayer = true;
      } else if (def.type === 'footage' || def.type === 'audio') {
        var ft = importFootage(def.mediaPath);
        if (ft) {
          layer = comp.layers.add(ft);
          layer.name = def.name;
          if (def.srcIn) layer.startTime = def.inPoint - def.srcIn;
          if (def.stretch && def.stretch !== 100) layer.stretch = def.stretch;
        } else if (def.type === 'footage') {
          layer = comp.layers.addSolid([0.18, 0.22, 0.28], '[Missing] ' + def.name, DATA.comp.width, DATA.comp.height, 1, DATA.comp.duration);
        }
      }

      if (!layer) continue;
      layer.inPoint = def.inPoint;
      layer.outPoint = def.outPoint;

      if (def.type !== 'audio') {
        var xf = layer.property('ADBE Transform Group');
        if (xf) {
          if (def.position) xf.property('ADBE Position').setValue(def.position);
          if (def.scale) xf.property('ADBE Scale').setValue(def.scale);
          if (typeof def.rotation === 'number') xf.property('ADBE Rotate Z').setValue(def.rotation);
          if (typeof def.opacity === 'number') xf.property('ADBE Opacity').setValue(def.opacity);
          if (def.keyframes) {
            var posKeys = def.keyframes.position;
            if (posKeys && posKeys.length) {
              var posProp = xf.property('ADBE Position');
              for (var pk = 0; pk < posKeys.length; pk++) {
                posProp.setValueAtTime(posKeys[pk].t, posKeys[pk].v);
              }
            }
            var sclKeys = def.keyframes.scale;
            if (sclKeys && sclKeys.length) {
              var sclProp = xf.property('ADBE Scale');
              for (var sk = 0; sk < sclKeys.length; sk++) {
                sclProp.setValueAtTime(sclKeys[sk].t, sclKeys[sk].v);
              }
            }
            var rotKeys = def.keyframes.rotation;
            if (rotKeys && rotKeys.length) {
              var rotProp = xf.property('ADBE Rotate Z');
              for (var rk = 0; rk < rotKeys.length; rk++) {
                rotProp.setValueAtTime(rotKeys[rk].t, rotKeys[rk].v);
              }
            }
            var opKeys = def.keyframes.opacity;
            if (opKeys && opKeys.length) {
              var opProp = xf.property('ADBE Opacity');
              for (var k = 0; k < opKeys.length; k++) {
                opProp.setValueAtTime(opKeys[k].t, opKeys[k].v * 100);
              }
            }
          }
        }
        var blendMap = ${JSON.stringify(BLEND_TO_AE)};
        var bm = blendMap[String(def.blendMode || 'NORMAL').toLowerCase()];
        if (bm) { try { layer.blendingMode = eval(bm); } catch (e) {} }
      }
    }
    comp.openInViewer();
  } finally {
    app.endUndoGroup();
  }
})();
`;
}

export const AE_EXPORT_HELPER_JSX = `// Run inside After Effects to export the active composition as .aejson for Artmatic
(function () {
  var comp = app.project.activeItem;
  if (!(comp instanceof CompItem)) { alert('Please select a composition.'); return; }
  var out = {
    format: '${AE_FORMAT}',
    version: 1,
    comp: { name: comp.name, width: comp.width, height: comp.height, frameRate: comp.frameRate, duration: comp.duration },
    markers: [],
    layers: []
  };
  var mp = comp.markerProperty;
  for (var m = 1; m <= mp.numKeys; m++) {
    out.markers.push({ time: mp.keyTime(m), comment: mp.keyValue(m).comment });
  }
  for (var i = 1; i <= comp.numLayers; i++) {
    var l = comp.layer(i);
    var rec = {
      name: l.name,
      inPoint: l.inPoint,
      outPoint: l.outPoint,
      startTime: l.startTime,
      stretch: l.stretch,
      type: l instanceof TextLayer ? 'text' : (l.hasAudio && !l.hasVideo ? 'audio' : 'footage')
    };
    if (l.source && l.source.file) rec.mediaPath = l.source.file.fsName;
    if (l instanceof TextLayer) rec.text = l.property('ADBE Text Properties').property('ADBE Text Document').value.text;
    var xf = l.property('ADBE Transform Group');
    if (xf) {
      rec.position = xf.property('ADBE Position').value;
      rec.scale = xf.property('ADBE Scale').value;
      rec.rotation = xf.property('ADBE Rotate Z').value;
      rec.opacity = xf.property('ADBE Opacity').value;
    }
    out.layers.push(rec);
  }
  var f = File.saveDialog('Export .aejson for Artmatic', '*.aejson');
  if (!f) return;
  f.encoding = 'UTF-8';
  f.open('w');
  f.write(JSON.stringify(out, null, 2));
  f.close();
})();
`;

/* ---------------------------------------------------------- AEJSON 解析 */

export function parseAeJson(text) {
  const doc = typeof text === 'string' ? JSON.parse(text) : text;
  if (!doc || typeof doc !== 'object' || doc.format !== AE_FORMAT || !doc.comp) {
    throw new Error('Not a valid Artmatic After Effects (.aejson) file');
  }
  const w = Math.max(16, Math.round(Number(doc.comp.width) || 1920));
  const h = Math.max(16, Math.round(Number(doc.comp.height) || 1080));
  const fps = Math.max(1, Number(doc.comp.frameRate) || 30);
  const duration = Math.max(1, Number(doc.comp.duration) || 1);

  const markers = (doc.markers || [])
    .filter((m) => Number.isFinite(Number(m?.time)))
    .map((m) => ({ time: Math.max(0, Number(m.time)), comment: String(m.comment || 'Marker') }));

  const layers = (doc.layers || []).map((l) => {
    const start = Math.max(0, Number(l.inPoint) || 0);
    const end = Math.max(start + 1 / fps, Number(l.outPoint) || start + 1);
    const srcIn = l.srcIn !== undefined ? Math.max(0, Number(l.srcIn)) : Math.max(0, start - (Number(l.startTime) || start));
    const stretch = Number(l.stretch);
    const speed = Number.isFinite(stretch) && stretch > 0 ? Math.max(0.05, Math.min(100, 100 / stretch)) : 1;
    const pos = Array.isArray(l.position) ? l.position : [w / 2, h / 2];
    const scl = Array.isArray(l.scale) ? l.scale : [100, 100];
    const rotDeg = Number(l.rotation) || 0;
    const blendKey = String(l.blendMode || 'NORMAL').toUpperCase();
    return {
      name: String(l.name || 'Layer'),
      trackName: String(l.trackName || l.name || 'Layer'),
      type: l.type || 'solid',
      start,
      end,
      srcIn,
      speed,
      mediaPath: String(l.mediaPath || ''),
      mediaName: baseName(l.mediaPath || ''),
      color: Array.isArray(l.color) ? rgb01ToHex(l.color) : typeof l.color === 'string' ? l.color : '#000000',
      text: String(l.text || ''),
      blend: AE_TO_BLEND[blendKey] || 'normal',
      opacity: l.opacity !== undefined ? Math.max(0, Math.min(1, Number(l.opacity) / 100)) : 1,
      transform: {
        x: Number(pos[0]) / w,
        y: Number(pos[1]) / h,
        sx: (Number(scl[0]) || 100) / 100,
        sy: (Number(scl[1]) || 100) / 100,
        rot: (rotDeg * Math.PI) / 180,
      },
      gainDb: Number(l.gainDb) || 0,
      keyframes: l.keyframes || {},
    };
  });

  return {
    name: String(doc.comp.name || 'AE Comp'),
    fps,
    resolution: { w, h },
    duration,
    markers,
    layers,
  };
}

async function applyCurves(api, clipId, keyframes) {
  if (!keyframes || typeof keyframes !== 'object') return;
  for (const [param, keys] of Object.entries(keyframes)) {
    if (!Array.isArray(keys) || keys.length === 0) continue;
    await api.timeline.command('set_curve', {
      clipId,
      param,
      curve: { keys: keys.map((k) => ({ t: Number(k.t), v: Number(k.v) })) },
    });
  }
}

async function importAeJson(api, parsed) {
  const assetByBase = indexAssetsByBase(api);
  const pending = [];
  let imported = 0;

  await api.timeline.command('set_project', {
    name: parsed.name,
    fps: parsed.fps,
    resolution: parsed.resolution,
    duration: parsed.duration,
  });

  for (const layer of parsed.layers) {
    if (layer.type === 'adjustment') continue;
    const isAudio = layer.type === 'audio';
    const trAdded = await api.timeline.command('add_track', {
      kind: isAudio ? 'audio' : 'visual',
      name: layer.trackName,
    });
    const trackId = trAdded.trackId;

    if (isAudio) {
      const asset = layer.mediaName ? assetByBase.get(normKey(layer.mediaName)) : null;
      if (asset && (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false))) {
        const added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'audio',
          start: layer.start,
          end: layer.end,
          label: layer.name,
          assetId: asset.id,
          srcIn: layer.srcIn,
        });
        if (layer.gainDb) await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { gainDb: layer.gainDb } });
        imported++;
      } else if (layer.mediaName) {
        pending.push({ ...layer, kind: 'audio', trackId, clipId: null });
      }
      continue;
    }

    let added;
    if (layer.type === 'solid') {
      added = await api.timeline.command('add_clip', {
        trackId,
        kind: 'solid',
        start: layer.start,
        end: layer.end,
        label: layer.name,
        color: layer.color,
        blend: layer.blend,
        opacity: layer.opacity,
        fit: 'stretch',
      });
    } else if (layer.type === 'text') {
      added = await api.timeline.command('add_clip', {
        trackId,
        kind: 'subtitle',
        start: layer.start,
        end: layer.end,
        label: layer.name,
        text: layer.text || 'Text',
        blend: layer.blend,
        opacity: layer.opacity,
      });
    } else {
      const asset = layer.mediaName ? assetByBase.get(normKey(layer.mediaName)) : null;
      if (asset && (asset.kind === 'video' || asset.kind === 'image')) {
        added = await api.timeline.command('add_clip', {
          trackId,
          kind: asset.kind,
          start: layer.start,
          end: layer.end,
          label: layer.name,
          assetId: asset.id,
          ...(asset.kind === 'video' ? { srcIn: layer.srcIn, speed: layer.speed } : {}),
          blend: layer.blend,
          opacity: layer.opacity,
        });
      } else {
        added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'solid',
          start: layer.start,
          end: layer.end,
          label: layer.mediaName ? `[缺失] ${layer.mediaName}` : layer.name,
          color: MISSING_COLOR,
          blend: layer.blend,
          opacity: layer.opacity,
          fit: 'stretch',
        });
        if (layer.mediaName) pending.push({ ...layer, kind: 'visual', trackId, clipId: added.clipId });
      }
    }

    await api.timeline.command('set_clip_props', {
      clipId: added.clipId,
      patch: { transform: layer.transform },
    });
    await applyCurves(api, added.clipId, layer.keyframes);
    imported++;
  }

  for (const m of parsed.markers || []) {
    await api.timeline.command('edit_sections', { op: 'add', start: m.time, name: m.comment });
  }

  const prev = api.state.get(RELINK_STATE_KEY);
  api.state.set(RELINK_STATE_KEY, Array.isArray(prev) ? [...prev, ...pending] : pending);
  api.ui.notify(
    pending.length > 0 ? `AE 已导入 ${imported} 个图层，${pending.length} 处素材待重连` : `AE 已导入 ${imported} 个图层`,
    pending.length > 0 ? 'info' : 'success',
  );
  return { imported, missing: pending.length };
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
  const list = Array.isArray(api.state.get(RELINK_STATE_KEY)) ? api.state.get(RELINK_STATE_KEY) : [];
  if (!list.length) return { relinked: 0, remaining: 0 };
  const assets = api.assets.list();
  const remaining = [];
  let relinked = 0;

  await api.transaction('重连 AE 缺失素材', async () => {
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
          label: entry.name || asset.name,
          assetId: asset.id,
          srcIn: entry.srcIn || 0,
        });
        if (entry.gainDb) await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { gainDb: entry.gainDb } });
        relinked++;
        continue;
      }
      if (entry.kind === 'visual' && (asset.kind === 'video' || asset.kind === 'image')) {
        if (entry.clipId) await api.timeline.command('remove_clip', { clipId: entry.clipId }).catch(() => {});
        const added = await api.timeline.command('add_clip', {
          trackId: entry.trackId,
          kind: asset.kind,
          start: entry.start,
          end: entry.end,
          label: entry.name || asset.name,
          assetId: asset.id,
          ...(asset.kind === 'video' ? { srcIn: entry.srcIn || 0, speed: entry.speed || 1 } : {}),
          blend: entry.blend || 'normal',
          opacity: entry.opacity ?? 1,
        });
        if (entry.transform) {
          await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { transform: entry.transform } });
        }
        await applyCurves(api, added.clipId, entry.keyframes);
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

function mountRelinkPanel(el, api) {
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
    const list = Array.isArray(api.state.get(RELINK_STATE_KEY)) ? api.state.get(RELINK_STATE_KEY) : [];
    const assets = api.assets.list();
    wrap.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'rl-head';
    head.innerHTML = `<span class="rl-title">AE 缺失素材</span><span class="rl-muted">${list.length} 项</span>`;
    wrap.append(head);

    const listEl = document.createElement('div');
    listEl.className = 'rl-list';
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rl-muted';
      empty.textContent = '当前没有待重连素材。';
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
    const btnAll = document.createElement('button');
    btnAll.className = 'primary';
    btnAll.textContent = '全部重连';
    btnAll.disabled = list.length === 0;
    btnAll.onclick = () => void relinkPending(api).then(render);
    const btnClr = document.createElement('button');
    btnClr.textContent = '清空';
    btnClr.disabled = list.length === 0;
    btnClr.onclick = () => { api.state.set(RELINK_STATE_KEY, []); render(); };
    foot.append(btnAll, btnClr);
    wrap.append(foot);
  };
  render();
  const offP = api.on('project', render);
  const offT = api.on('theme', render);
  return () => { offP(); offT(); };
}

export const plugin = {
  format: 'artmatic-plugin',
  apiVersion: 5,
  id: 'example-after-effects',
  name: 'After Effects (.jsx / .aejson)',
  version: '1.0.0',
  license: 'Apache-2.0',
  permissions: ['timeline:write', 'typography:write', 'export:fs', 'import:file'],

  panels: [
    {
      id: 'relink-panel',
      name: 'AE 素材重连',
      icon: 'link',
      kind: 'float',
      width: 340,
      height: 360,
      render: mountRelinkPanel,
    },
  ],

  actions: [
    {
      id: 'relink',
      name: '重连缺失素材',
      desc: '按文件名将 AE 占位图层与音频恢复为当前素材池中的媒体。',
      params: [],
      run: (api) => relinkPending(api),
    },
  ],

  exporters: [
    {
      id: 'export-ae-jsx',
      name: 'After Effects (.jsx)',
      desc: '导出 ExtendScript 建层脚本；ZIP/目录模式同步输出素材、逐层排版 PNG、project.aejson 与回导脚本。',
      extensions: ['.jsx'],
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
          defaultValue: 'still',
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
        const { proc, typo, fxOverlay, fxBake } = countProceduralAndTypo(snap);
        const procMode = normalizeBakeMode(args.bakeProcedural);
        const typoMode = normalizeBakeMode(args.bakeTypography);
        const warnings = [];
        if (proc > 0) {
          warnings.push({
            code: 'procedural-clips',
            message: procMode === 'video'
              ? `${proc} 个生成式/3D 片段将烘焙为 MP4 视频图层`
              : procMode === 'still'
                ? `${proc} 个生成式/3D 片段将烘焙为静帧图层`
                : `${proc} 个生成式/3D 片段将降级为纯色图层`,
          });
        }
        if (fxOverlay > 0) {
          warnings.push({
            code: 'effect-overlays',
            message: `${fxOverlay} 项特效叠加层将生成透明 PNG 图层`,
          });
        }
        if (fxBake > 0 && procMode !== 'none') {
          warnings.push({
            code: 'effect-baked',
            message: `${fxBake} 个特效片段将按合成画面烘焙`,
          });
        }
        const mediaIds = args.includeMedia ? collectReferencedMedia(snap) : [];
        return {
          warnings,
          estimatedFiles:
            3 +
            mediaIds.length +
            (procMode !== 'none' ? proc + fxBake : 0) +
            (typoMode !== 'none' ? typo : 0) +
            fxOverlay,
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
        const typoLayers = new Map();
        const effectOverlaysMap = new Map();
        const pngHashToPath = new Map();
        const fxOverlayCache = new Map();
        const mediaIds = bundle && args.includeMedia ? collectReferencedMedia(snap) : [];
        const stem = safeFileStem(snap.name);
        const compW = Math.max(1, Number(snap.resolution?.w) || 1920);
        const compH = Math.max(1, Number(snap.resolution?.h) || 1080);

        const entries = [];
        let extraFiles = 0;

        async function writeDedupPng(blob, preferredStem) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const hash = fnv1aHex(bytes);
          if (pngHashToPath.has(hash)) return pngHashToPath.get(hash);
          const rel = `baked/${preferredStem}.png`;
          pngHashToPath.set(hash, rel);
          entries.push({ path: rel, data: blob });
          extraFiles++;
          return rel;
        }

        for (const assetId of mediaIds) {
          if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const meta = ctx.assets.meta(assetId);
          const blob = await ctx.assets.readBlob(assetId);
          if (meta && blob) {
            const rel = `media/${safeFileStem(meta.name)}`;
            mediaMap.set(assetId, rel);
            entries.push({ path: rel, data: blob });
            extraFiles++;
          }
        }

        if (bundle) {
          const ovSize = overlaySizeForProject(snap);
          for (const tr of snap.tracks || []) {
            if (tr.kind !== 'visual') continue;
            for (const c of tr.clips || []) {
              if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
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
                      extraFiles++;
                    }
                    list.push({ path: rel, kind: ov.kind, blend: ov.blend, w: ovSize.w, h: ovSize.h });
                  }
                  effectOverlaysMap.set(c.id, list);
                } else if (hasNonOverlay && procMode !== 'none') {
                  let blob = null;
                  let ext = 'png';
                  if (procMode === 'video' && typeof ctx.renderVideo === 'function') {
                    blob = await ctx.renderVideo({ fromSec: c.start, toSec: c.end }, {});
                    if (blob) ext = 'mp4';
                  }
                  if (!blob) {
                    const tMid = c.start + (c.end - c.start) * 0.5;
                    blob = await ctx.renderFrame(tMid, { format: 'png' });
                    ext = 'png';
                  }
                  const rel =
                    ext === 'png'
                      ? await writeDedupPng(blob, safeFileStem(c.id))
                      : `baked/${safeFileStem(c.id)}.${ext}`;
                  if (ext !== 'png') {
                    entries.push({ path: rel, data: blob });
                    extraFiles++;
                  }
                  bakedMap.set(c.id, rel);
                }
                continue;
              }
              if (c.kind !== 'source') continue;
              const isProc = c.source.type === 'algo' || c.source.type === 'three' || c.source.type === 'layout';
              if (isProc && procMode !== 'none') {
                let blob = null;
                let ext = 'png';
                if (procMode === 'video' && typeof ctx.renderVideo === 'function') {
                  blob = await ctx.renderVideo({ fromSec: c.start, toSec: c.end }, { onlyTrackId: tr.id });
                  if (blob) ext = 'mp4';
                }
                if (!blob) {
                  const tMid = c.start + (c.end - c.start) * 0.5;
                  blob = await ctx.renderFrame(tMid, { onlyTrackId: tr.id, format: 'png' });
                  ext = 'png';
                }
                const rel =
                  ext === 'png'
                    ? await writeDedupPng(blob, safeFileStem(c.id))
                    : `baked/${safeFileStem(c.id)}.${ext}`;
                if (ext !== 'png') {
                  entries.push({ path: rel, data: blob });
                  extraFiles++;
                }
                bakedMap.set(c.id, rel);
              } else if (c.source.type === 'text' && typoMode === 'video') {
                const animated = isTypographyAnimated(c.source.doc, c);
                let blob = null;
                let ext = 'png';
                if (animated && typeof ctx.renderVideo === 'function') {
                  blob = await ctx.renderVideo({ fromSec: c.start, toSec: c.end }, { onlyTrackId: tr.id });
                  if (blob) ext = 'mp4';
                }
                if (!blob) {
                  const tMid = c.start + (c.end - c.start) * 0.5;
                  blob = await ctx.renderFrame(tMid, { onlyTrackId: tr.id, format: 'png' });
                  ext = 'png';
                }
                const rel =
                  ext === 'png'
                    ? await writeDedupPng(blob, safeFileStem(c.id))
                    : `baked/${safeFileStem(c.id)}.${ext}`;
                if (ext !== 'png') {
                  entries.push({ path: rel, data: blob });
                  extraFiles++;
                }
                bakedMap.set(c.id, rel);
              } else if (c.source.type === 'text' && typoMode === 'still') {
                const doc = c.source.doc;
                const dw = Number(doc?.size?.w) > 0 ? Number(doc.size.w) : compW;
                const dh = Number(doc?.size?.h) > 0 ? Number(doc.size.h) : compH;
                const sxComp = compW / dw;
                const syComp = compH / dh;
                const clipOp = c.opacity ?? 1;
                const els = (doc?.elements || []).filter((e) => e && e.visible !== false);
                const rendered = [];
                for (const el of els) {
                  if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
                  const frame = el.frame || { x: 0, y: 0, w: dw, h: dh, rot: 0 };
                  const flipX = el.flipX ? -1 : 1;
                  const flipY = el.flipY ? -1 : 1;
                  const elRotDeg = ((Number(frame.rot) || 0) * 180) / Math.PI;
                  const elOpacity = Math.max(0, Math.min(1, (el.opacity ?? 1) * clipOp));
                  const blendMode = el.blend && el.blend !== 'normal' ? String(el.blend).toUpperCase() : undefined;

                  if (isReusableImageElement(el, snap)) {
                    const asset = snap.assets[el.assetId];
                    const mediaPath = mediaMap.get(el.assetId) || asset.name;
                    const basePos = [
                      Math.round(((frame.x || 0) + (frame.w || 0) / 2) * sxComp * 100) / 100,
                      Math.round(((frame.y || 0) + (frame.h || 0) / 2) * syComp * 100) / 100,
                    ];
                    const aw = Number(asset.size?.w) || 0;
                    const ah = Number(asset.size?.h) || 0;
                    const baseScale = aw > 0 && ah > 0
                      ? [
                          Math.round((((frame.w || aw) * sxComp) / aw) * 10000 * flipX) / 100,
                          Math.round((((frame.h || ah) * syComp) / ah) * 10000 * flipY) / 100,
                        ]
                      : [Math.round(10000 * sxComp * flipX) / 100, Math.round(10000 * syComp * flipY) / 100];
                    const keyframes = extractElementKeyframes(el, c.start, basePos, baseScale, elRotDeg, elOpacity, sxComp, syComp);
                    rendered.push({
                      id: el.id,
                      name: el.name || el.id,
                      type: 'footage',
                      mediaKind: 'image',
                      mediaPath,
                      position: basePos,
                      scale: baseScale,
                      rotation: Math.round(elRotDeg * 100) / 100,
                      opacity: Math.round(elOpacity * 1000) / 10,
                      ...(blendMode ? { blendMode } : {}),
                      keyframes,
                    });
                  } else if (isPureSolidRect(el)) {
                    const sw = Math.max(1, Math.round((frame.w || 1) * sxComp));
                    const sh = Math.max(1, Math.round((frame.h || 1) * syComp));
                    const basePos = [
                      Math.round(((frame.x || 0) + (frame.w || 0) / 2) * sxComp * 100) / 100,
                      Math.round(((frame.y || 0) + (frame.h || 0) / 2) * syComp * 100) / 100,
                    ];
                    const baseScale = [100 * flipX, 100 * flipY];
                    const keyframes = extractElementKeyframes(el, c.start, basePos, baseScale, elRotDeg, elOpacity, sxComp, syComp);
                    rendered.push({
                      id: el.id,
                      name: el.name || el.id,
                      type: 'solid',
                      color: hexToRgb01(el.fill.color),
                      solidWidth: sw,
                      solidHeight: sh,
                      position: basePos,
                      scale: baseScale,
                      rotation: Math.round(elRotDeg * 100) / 100,
                      opacity: Math.round(elOpacity * 1000) / 10,
                      ...(blendMode ? { blendMode } : {}),
                      keyframes,
                    });
                  } else {
                    const res = await ctx.typography.rasterizeElement(c.id, el.id, { t: 0, scale: 1, static: true });
                    if (!res) continue;
                    const rel = await writeDedupPng(res.blob, `typo_${fnv1aHex(new Uint8Array(await res.blob.arrayBuffer()))}`);
                    const basePos = [
                      Math.round((res.box.x + res.box.w / 2) * sxComp * 100) / 100,
                      Math.round((res.box.y + res.box.h / 2) * syComp * 100) / 100,
                    ];
                    const baseScale = [
                      Math.round(10000 * sxComp * flipX) / 100,
                      Math.round(10000 * syComp * flipY) / 100,
                    ];
                    const keyframes = extractElementKeyframes(el, c.start, basePos, baseScale, elRotDeg, elOpacity, sxComp, syComp);
                    rendered.push({
                      id: el.id,
                      name: el.name || el.id,
                      type: 'footage',
                      mediaKind: 'image',
                      mediaPath: rel,
                      position: basePos,
                      scale: baseScale,
                      rotation: Math.round(elRotDeg * 100) / 100,
                      opacity: Math.round(elOpacity * 1000) / 10,
                      ...(blendMode ? { blendMode } : {}),
                      keyframes,
                    });
                  }
                }
                if (rendered.length) typoLayers.set(c.id, rendered);
              }
            }
          }
        }

        const aeJson = serializeAeJson(snap, { mediaMap, bakedMap, typoLayers, effectOverlaysMap });
        const jsxBytes = new TextEncoder().encode(serializeAeJsx(aeJson));
        const mainPath = `${stem}.jsx`;

        if (ctx.output.mode === 'file') {
          await ctx.output.writeFile(mainPath, jsxBytes);
        } else {
          const aeJsonBytes = new TextEncoder().encode(JSON.stringify(aeJson, null, 2));
          const helperBytes = new TextEncoder().encode(AE_EXPORT_HELPER_JSX);
          entries.push(
            { path: mainPath, data: jsxBytes },
            { path: 'project.aejson', data: aeJsonBytes },
            { path: 'export-from-ae.jsx', data: helperBytes },
          );
          if (ctx.output.mode === 'zip') await ctx.output.writeZip(`${stem}.zip`, entries);
          else await ctx.output.writeDirectory(entries);
          extraFiles += 2;
        }
        ctx.reportProgress(1);
        return { files: 1 + extraFiles, bytes: jsxBytes.byteLength };
      },
    },
  ],

  importers: [
    {
      id: 'import-aejson',
      name: 'After Effects (.aejson)',
      desc: '导入 AE 合成快照（.aejson），映射图层、变换、不透明度关键帧与标记。',
      extensions: ['.aejson'],
      targetProject: true,
      params: [],
      async run(api, file) {
        return importAeJson(api, parseAeJson(await file.text()));
      },
    },
  ],
};
