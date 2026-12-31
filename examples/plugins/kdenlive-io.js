/**
 * example-kdenlive-io — Kdenlive (.kdenlive / MLT XML) 导入 / 导出示例插件（API v5，零依赖单文件 ESM）。
 *
 * 内置轻量级纯 JS XML 解析/序列化器，不依赖 DOMParser（Node 单测与浏览器同路径）。
 * - 导入（targetProject: true）：解析 profile、producer/chain（含 color / kdenlivetitle）、
 *   playlist（blank / entry）、tractor/multitrack、mix/dissolve 转场与 guides 标记。
 * - 导出支持 file / zip / directory，zip 与 directory 可打包 media/ 与烘焙 baked/ 静帧。
 */

const RELINK_STATE_KEY = 'pendingRelinks';
const MISSING_COLOR = '#2d3748';
const VALID_BLENDS = new Set([
  'normal', 'multiply', 'add', 'screen', 'overlay', 'difference', 'exclusion', 'subtract',
]);

/* ---------------------------------------------------------- 轻量 XML 工具 */

function xmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function xmlUnescape(s) {
  return String(s ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseAttrs(str) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(str))) {
    attrs[m[1]] = xmlUnescape(m[2] !== undefined ? m[2] : m[3] || '');
  }
  return attrs;
}

export function parseXml(xml) {
  const src = String(xml || '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<\/?([A-Za-z_:][\w:.-]*)([^<>]*?)(\/?)>/g;
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    const rawText = src.slice(last, m.index);
    if (rawText) stack[stack.length - 1].text += xmlUnescape(rawText);
    last = m.index + m[0].length;

    const isClose = m[0].startsWith('</');
    const tag = m[1];
    const attrStr = m[2] || '';
    const selfClose = m[3] === '/';

    if (isClose) {
      while (stack.length > 1) {
        const popped = stack.pop();
        if (popped.tag === tag) break;
      }
      continue;
    }

    const node = { tag, attrs: parseAttrs(attrStr), children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root.children[0] || root;
}

function findChildren(node, tag) {
  return (node?.children || []).filter((c) => c.tag === tag);
}

function getProps(node) {
  const out = {};
  for (const p of findChildren(node, 'property')) {
    if (p.attrs?.name) out[p.attrs.name] = p.text;
  }
  return out;
}

/* ---------------------------------------------------------- 时间与路径 */

function baseName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  try {
    if (/^file:\/\//i.test(s)) s = decodeURIComponent(s.replace(/^file:\/\//i, ''));
  } catch {
    /* ignore */
  }
  const parts = s.split(/[\\/]/);
  return (parts[parts.length - 1] || '').trim();
}

function normKey(name) {
  return baseName(name).toLowerCase();
}

function safeFileStem(name) {
  const s = String(name || 'project').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return s || 'project';
}

function secToFrames(sec, fps) {
  return Math.max(0, Math.round(sec * fps));
}

function mltTimeToSec(v, fps) {
  if (v === undefined || v === null || v === '') return 0;
  const s = String(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Math.max(0, Number(s) / fps);
  const m = /^(\d+):(\d+):(\d+(?:[.,]\d+)?)$/.exec(s);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3].replace(',', '.'));
  return 0;
}

function mltColorToHex(c) {
  const s = String(c || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^0x[0-9a-f]{8}$/i.test(s)) return `#${s.slice(2, 8).toLowerCase()}`;
  return '#000000';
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

function normalizeBakeMode(val) {
  if (val === 'video' || val === 'still' || val === 'none') return val;
  if (val === true || val === 1 || val === '1' || val === 'true') return 'still';
  return 'none';
}

function isVideoPath(rel) {
  return /\.(mp4|mov|mkv|webm)$/i.test(String(rel || ''));
}

function framesToTimecode(frames, fps) {
  const safeFps = Math.max(1, fps || 30);
  const totalMs = Math.max(0, Math.round((frames / safeFps) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const p2 = (n) => String(n).padStart(2, '0');
  const p3 = (n) => String(n).padStart(3, '0');
  return `${p2(hr)}:${p2(min)}:${p2(sec)}.${p3(ms)}`;
}

function hashSeedHex(str, len) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let out = '';
  const src = String(str || 'artmatic');
  while (out.length < len) {
    for (let i = 0; i < src.length; i++) {
      const c = src.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + out.length), 0x85ebca6b) >>> 0;
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 0x7feb352d) >>> 0;
    h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35) >>> 0;
    out += (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, len);
}

function deterministicUuid(seed) {
  const h = hashSeedHex(seed, 32);
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}}`;
}

/* ---------------------------------------------------------- 导出序列化 */

export function serializeKdenlive(project, opts = {}) {
  const fps = Math.max(1, Math.round(project.fps || 30));
  const w = Math.max(1, Math.round(project.resolution?.w || 1920));
  const h = Math.max(1, Math.round(project.resolution?.h || 1080));
  const assets = project.assets || {};
  const mediaMap = opts.mediaMap || new Map();
  const bakedMap = opts.bakedMap || new Map();
  const effectOverlaysMap = opts.effectOverlaysMap || new Map();
  const totalFrames = Math.max(fps, secToFrames(project.duration || 1, fps));
  const endTc = framesToTimecode(Math.max(0, totalFrames - 1), fps);
  const durTc = framesToTimecode(totalFrames, fps);
  const seqUuid = deterministicUuid(`${project.name || 'kdenlive'}:${w}x${h}@${fps}:${totalFrames}`);
  const docId = String(totalFrames * 100000 + w * 100 + h);
  const profileDesc = `${w}x${h} ${fps}FPS`;

  const producers = [];
  const mainBinProducerEntries = [];
  const trackBlocks = [];
  const seqTrackRefs = ['  <track producer="producer0"/>'];
  const seqTransitions = [];
  let prodIdx = 1;
  let filterIdx = 0;
  let internalTransIdx = 0;
  let hasAudio = false;
  let hasVideo = false;
  let kdenliveIdCounter = 4;

  // 必需的黑色底轨 producer0（Kdenlive 24+/26+ 缺少它会在打开序列时崩溃）。
  producers.push(
    ` <producer id="producer0" in="00:00:00.000" out="${endTc}">\n` +
      `  <property name="length">2147483647</property>\n` +
      `  <property name="eof">continue</property>\n` +
      `  <property name="resource">black</property>\n` +
      `  <property name="aspect_ratio">1</property>\n` +
      `  <property name="mlt_service">color</property>\n` +
      `  <property name="kdenlive:playlistid">black_track</property>\n` +
      `  <property name="mlt_image_format">rgba</property>\n` +
      `  <property name="set.test_audio">0</property>\n` +
      ` </producer>`,
  );

  const guides = (project.sections || []).map((s) => ({
    pos: secToFrames(s.start || 0, fps),
    comment: s.name || 'Guide',
    type: 0,
  }));

  let trackNum = 0;
  const extraOverlayTracks = [];
  const allTracks = [...(project.tracks || [])];
  for (let ti = 0; ti < allTracks.length; ti++) {
    const track = allTracks[ti];
    const idx = trackNum++;
    const pidA = `playlist${idx * 2}`;
    const pidB = `playlist${idx * 2 + 1}`;
    const tractorId = `tractor${idx}`;
    const isAudio = track.kind === 'audio';
    if (isAudio) hasAudio = true;
    else hasVideo = true;

    const entries = [];
    let cursor = 0;
    const sorted = [...(track.clips || [])].sort((a, b) => a.start - b.start);

    for (const clip of sorted) {
      let effectDirectPath = '';
      let effectDirectBlend = 'normal';
      let effectDirectLabel = '';
      if (clip.kind === 'effect') {
        if (effectOverlaysMap.has(clip.id)) {
          const ovs = effectOverlaysMap.get(clip.id);
          if (!ovs.length) continue;
          effectDirectPath = ovs[0].path;
          effectDirectBlend = ovs[0].blend || 'normal';
          effectDirectLabel = `${clip.label || 'Effect'} - ${ovs[0].kind}`;
          for (let oi = 1; oi < ovs.length; oi++) {
            const ov = ovs[oi];
            const exIdx = oi - 1;
            if (!extraOverlayTracks[exIdx]) {
              extraOverlayTracks[exIdx] = {
                id: `fx_overlay_track_${exIdx + 1}`,
                kind: 'visual',
                name: `FX Overlay ${exIdx + 2}`,
                clips: [],
              };
            }
            extraOverlayTracks[exIdx].clips.push({
              id: `${clip.id}_ov_${oi}`,
              kind: 'effect_overlay',
              label: `${clip.label || 'Effect'} - ${ov.kind}`,
              start: clip.start,
              end: clip.end,
              path: ov.path,
              blend: ov.blend || 'normal',
            });
          }
        } else if (bakedMap.has(clip.id)) {
          effectDirectPath = bakedMap.get(clip.id);
          effectDirectBlend = 'normal';
          effectDirectLabel = clip.label || 'Effect';
        } else {
          continue;
        }
      }
      const startF = secToFrames(clip.start, fps);
      const endF = Math.max(startF + 1, secToFrames(clip.end, fps));
      const durF = endF - startF;
      if (startF > cursor) {
        entries.push(`  <blank length="${framesToTimecode(startF - cursor, fps)}"/>`);
      }

      const id = `producer${prodIdx++}`;
      const kId = kdenliveIdCounter++;
      const props = [];
      let resource = '';

      if (clip.kind === 'effect_overlay') {
        resource = clip.path;
        props.push(`<property name="resource">${xmlEscape(resource)}</property>`);
        props.push(`<property name="mlt_service">${isVideoPath(resource) ? 'avformat' : 'qimage'}</property>`);
        props.push(`<property name="kdenlive:clip_type">2</property>`);
        props.push(`<property name="artmatic:label">${xmlEscape(clip.label || 'Effect')}</property>`);
        props.push(`<property name="artmatic:blend">${xmlEscape(clip.blend || 'normal')}</property>`);
        props.push(`<property name="artmatic:opacity">1</property>`);
      } else if (clip.kind === 'effect') {
        resource = effectDirectPath;
        props.push(`<property name="resource">${xmlEscape(resource)}</property>`);
        props.push(`<property name="mlt_service">${isVideoPath(resource) ? 'avformat' : 'qimage'}</property>`);
        props.push(`<property name="kdenlive:clip_type">2</property>`);
        props.push(`<property name="artmatic:label">${xmlEscape(effectDirectLabel)}</property>`);
        props.push(`<property name="artmatic:blend">${xmlEscape(effectDirectBlend)}</property>`);
        props.push(`<property name="artmatic:opacity">1</property>`);
      } else if (clip.kind === 'audio') {
        const asset = assets[clip.assetId];
        resource = asset ? mediaMap.get(asset.id) || asset.name : clip.label || 'audio';
        props.push(`<property name="resource">${xmlEscape(resource)}</property>`);
        props.push(`<property name="mlt_service">avformat</property>`);
        props.push(`<property name="kdenlive:clip_type">1</property>`);
        props.push(`<property name="artmatic:label">${xmlEscape(clip.label || '')}</property>`);
        if (clip.gainDb) props.push(`<property name="artmatic:gainDb">${clip.gainDb}</property>`);
      } else if (clip.kind === 'source') {
        if (clip.source.type === 'video' || clip.source.type === 'image') {
          const asset = assets[clip.source.assetId];
          resource = asset ? mediaMap.get(asset.id) || asset.name : clip.label || 'media';
          props.push(`<property name="resource">${xmlEscape(resource)}</property>`);
          props.push(`<property name="mlt_service">${clip.source.type === 'image' ? 'qimage' : 'avformat'}</property>`);
          props.push(`<property name="kdenlive:clip_type">2</property>`);
          if (clip.source.type === 'video' && clip.source.speed && Math.abs(clip.source.speed - 1) > 1e-4) {
            props.push(`<property name="artmatic:speed">${clip.source.speed}</property>`);
          }
        } else if (clip.source.type === 'solid') {
          resource = clip.source.color || '#000000';
          props.push(`<property name="resource">${xmlEscape(resource)}</property>`);
          props.push(`<property name="mlt_service">color</property>`);
          props.push(`<property name="kdenlive:clip_type">2</property>`);
        } else if (clip.source.type === 'subtitle' || clip.source.type === 'text') {
          const baked = bakedMap.get(clip.id);
          if (baked) {
            props.push(`<property name="resource">${xmlEscape(baked)}</property>`);
            props.push(`<property name="mlt_service">${isVideoPath(baked) ? 'avformat' : 'qimage'}</property>`);
            props.push(`<property name="kdenlive:clip_type">2</property>`);
          } else {
            const text =
              clip.source.type === 'subtitle'
                ? clip.source.text || ''
                : (clip.source.doc?.elements || []).filter((e) => e?.type === 'text').map((e) => e.text).join('\n');
            props.push(`<property name="mlt_service">kdenlivetitle</property>`);
            props.push(`<property name="xmldata">${xmlEscape(text)}</property>`);
            props.push(`<property name="kdenlive:clip_type">2</property>`);
          }
        } else {
          const baked = bakedMap.get(clip.id);
          if (baked) {
            props.push(`<property name="resource">${xmlEscape(baked)}</property>`);
            props.push(`<property name="mlt_service">${isVideoPath(baked) ? 'avformat' : 'qimage'}</property>`);
            props.push(`<property name="kdenlive:clip_type">2</property>`);
          } else {
            props.push(`<property name="resource">#1f2937</property>`);
            props.push(`<property name="mlt_service">color</property>`);
            props.push(`<property name="kdenlive:clip_type">2</property>`);
          }
        }
        props.push(`<property name="artmatic:label">${xmlEscape(clip.label || '')}</property>`);
        props.push(`<property name="artmatic:blend">${xmlEscape(clip.blend || 'normal')}</property>`);
        props.push(`<property name="artmatic:opacity">${clip.opacity ?? 1}</property>`);
        if (clip.transform) {
          props.push(`<property name="artmatic:transform">${xmlEscape(JSON.stringify(clip.transform))}</property>`);
        }
      }

      if (clip.curves && Object.keys(clip.curves).length > 0) {
        props.push(`<property name="artmatic:curves">${xmlEscape(JSON.stringify(clip.curves))}</property>`);
      }

      const bakedRel =
        clip.kind === 'source'
          ? bakedMap.get(clip.id)
          : clip.kind === 'effect'
            ? effectDirectPath
            : '';
      const isBakedVideo = Boolean(bakedRel && isVideoPath(bakedRel));
      const inF = isBakedVideo
        ? 0
        : clip.kind === 'audio'
          ? secToFrames(clip.srcIn || 0, fps)
          : clip.source?.type === 'video'
            ? secToFrames(clip.source.srcIn || 0, fps)
            : 0;
      const outF = inF + durF - 1;
      const prodOutF = Math.max(outF, durF - 1);
      const inTc = framesToTimecode(inF, fps);
      const outTc = framesToTimecode(outF, fps);
      const prodOutTc = framesToTimecode(prodOutF, fps);
      props.push(`<property name="length">${prodOutF + 1}</property>`);
      props.push(`<property name="eof">pause</property>`);
      props.push(`<property name="kdenlive:folderid">-1</property>`);
      props.push(`<property name="kdenlive:id">${kId}</property>`);
      props.push(`<property name="kdenlive:control_uuid">${deterministicUuid(`prod:${id}:${clip.id}`)}</property>`);

      producers.push(
        ` <producer id="${id}" in="00:00:00.000" out="${prodOutTc}">\n  ${props.join('\n  ')}\n </producer>`,
      );
      mainBinProducerEntries.push(
        `  <entry in="00:00:00.000" out="${prodOutTc}" producer="${id}"/>`,
      );
      entries.push(
        `  <entry producer="${id}" in="${inTc}" out="${outTc}">\n   <property name="kdenlive:id">${kId}</property>\n  </entry>`,
      );

      if (clip.kind === 'source' && clip.transitionOut) {
        const tDurF = Math.max(1, secToFrames(clip.transitionOut.duration || 0.5, fps));
        const tStart = Math.max(0, endF - Math.floor(tDurF / 2));
        seqTransitions.push(
          `  <transition id="trans_${xmlEscape(clip.id)}" in="${framesToTimecode(tStart, fps)}" out="${framesToTimecode(tStart + tDurF, fps)}">\n` +
            `   <property name="mlt_service">luma</property>\n` +
            `   <property name="a_track">${idx + 1}</property>\n` +
            `   <property name="b_track">${idx + 1}</property>\n` +
            `   <property name="artmatic:defId">${xmlEscape(clip.transitionOut.defId || 'fade')}</property>\n` +
            `  </transition>`,
        );
      }

      cursor = Math.max(cursor, endF);
    }

    const trackNameProp = `<property name="kdenlive:track_name">${xmlEscape(track.name || (isAudio ? 'Audio' : 'Video'))}</property>`;
    if (entries.length > 0) {
      trackBlocks.push(
        ` <playlist id="${pidA}">\n${isAudio ? '  <property name="kdenlive:audio_track">1</property>\n' : ''}${entries.join('\n')}\n </playlist>`,
      );
    } else {
      trackBlocks.push(
        isAudio
          ? ` <playlist id="${pidA}">\n  <property name="kdenlive:audio_track">1</property>\n </playlist>`
          : ` <playlist id="${pidA}"/>`,
      );
    }
    trackBlocks.push(
      isAudio
        ? ` <playlist id="${pidB}">\n  <property name="kdenlive:audio_track">1</property>\n </playlist>`
        : ` <playlist id="${pidB}"/>`,
    );

    if (isAudio) {
      const fVol = `filter${filterIdx++}`;
      const fPan = `filter${filterIdx++}`;
      const fLvl = `filter${filterIdx++}`;
      trackBlocks.push(
        ` <tractor id="${tractorId}" in="00:00:00.000" out="${endTc}">\n` +
          `  <property name="kdenlive:audio_track">1</property>\n` +
          `  ${trackNameProp}\n` +
          `  <property name="kdenlive:trackheight">62</property>\n` +
          `  <property name="kdenlive:timeline_active">1</property>\n` +
          `  <track hide="video" producer="${pidA}"/>\n` +
          `  <track hide="video" producer="${pidB}"/>\n` +
          `  <filter id="${fVol}">\n   <property name="window">75</property>\n   <property name="max_gain">20dB</property>\n   <property name="channel_mask">-1</property>\n   <property name="mlt_service">volume</property>\n   <property name="internal_added">237</property>\n   <property name="disable">1</property>\n  </filter>\n` +
          `  <filter id="${fPan}">\n   <property name="channel">-1</property>\n   <property name="mlt_service">panner</property>\n   <property name="internal_added">237</property>\n   <property name="start">0.5</property>\n   <property name="disable">1</property>\n  </filter>\n` +
          `  <filter id="${fLvl}">\n   <property name="iec_scale">0</property>\n   <property name="mlt_service">audiolevel</property>\n   <property name="internal_added">237</property>\n   <property name="dbpeak">1</property>\n   <property name="disable">1</property>\n  </filter>\n` +
          ` </tractor>`,
      );
      seqTransitions.push(
        `  <transition id="transition${internalTransIdx++}">\n` +
          `   <property name="a_track">0</property>\n` +
          `   <property name="b_track">${idx + 1}</property>\n` +
          `   <property name="mlt_service">mix</property>\n` +
          `   <property name="kdenlive_id">mix</property>\n` +
          `   <property name="internal_added">237</property>\n` +
          `   <property name="always_active">1</property>\n` +
          `   <property name="accepts_blanks">1</property>\n` +
          `   <property name="sum">1</property>\n` +
          `  </transition>`,
      );
    } else {
      trackBlocks.push(
        ` <tractor id="${tractorId}" in="00:00:00.000" out="${endTc}">\n` +
          `  ${trackNameProp}\n` +
          `  <property name="kdenlive:trackheight">62</property>\n` +
          `  <property name="kdenlive:timeline_active">1</property>\n` +
          `  <track hide="audio" producer="${pidA}"/>\n` +
          `  <track hide="audio" producer="${pidB}"/>\n` +
          ` </tractor>`,
      );
      seqTransitions.push(
        `  <transition id="transition${internalTransIdx++}">\n` +
          `   <property name="a_track">0</property>\n` +
          `   <property name="b_track">${idx + 1}</property>\n` +
          `   <property name="compositing">0</property>\n` +
          `   <property name="distort">0</property>\n` +
          `   <property name="rotate_center">0</property>\n` +
          `   <property name="mlt_service">qtblend</property>\n` +
          `   <property name="kdenlive_id">qtblend</property>\n` +
          `   <property name="internal_added">237</property>\n` +
          `   <property name="always_active">1</property>\n` +
          `  </transition>`,
      );
    }

    seqTrackRefs.push(`  <track producer="${tractorId}"/>`);
    if (ti === (project.tracks || []).length - 1 && extraOverlayTracks.length > 0) {
      for (const et of extraOverlayTracks) allTracks.push(et);
      extraOverlayTracks.length = 0;
    }
  }

  const seqTractor =
    ` <tractor id="${seqUuid}" in="00:00:00.000" out="${endTc}">\n` +
    `  <property name="kdenlive:uuid">${seqUuid}</property>\n` +
    `  <property name="kdenlive:clipname">${xmlEscape(project.name || '序列 1')}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.hasAudio">${hasAudio ? 1 : 0}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.hasVideo">${hasVideo ? 1 : 0}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.activeTrack">${Math.max(0, trackNum - 1)}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.tracksCount">${trackNum}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.documentuuid">${seqUuid}</property>\n` +
    `  <property name="kdenlive:control_uuid">${seqUuid}</property>\n` +
    `  <property name="kdenlive:duration">${durTc}</property>\n` +
    `  <property name="kdenlive:maxduration">${totalFrames}</property>\n` +
    `  <property name="kdenlive:producer_type">17</property>\n` +
    `  <property name="kdenlive:id">3</property>\n` +
    `  <property name="kdenlive:clip_type">0</property>\n` +
    `  <property name="kdenlive:file_size">0</property>\n` +
    `  <property name="kdenlive:folderid">2</property>\n` +
    `  <property name="kdenlive:sequenceproperties.audioTarget">${hasAudio ? 0 : -1}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.videoTarget">${hasVideo ? trackNum - 1 : -1}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.disablepreview">0</property>\n` +
    `  <property name="kdenlive:sequenceproperties.position">0</property>\n` +
    `  <property name="kdenlive:sequenceproperties.scrollPos">0</property>\n` +
    `  <property name="kdenlive:sequenceproperties.tracks">${trackNum}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.verticalzoom">1</property>\n` +
    `  <property name="kdenlive:sequenceproperties.zonein">0</property>\n` +
    `  <property name="kdenlive:sequenceproperties.zoneout">${Math.min(75, totalFrames)}</property>\n` +
    `  <property name="kdenlive:sequenceproperties.zoom">8</property>\n` +
    `  <property name="kdenlive:sequenceproperties.groups">[]</property>\n` +
    `  <property name="kdenlive:sequenceproperties.guides">${xmlEscape(JSON.stringify(guides))}</property>\n` +
    seqTrackRefs.join('\n') + '\n' +
    seqTransitions.join('\n') + '\n' +
    ` </tractor>`;

  const mainBin =
    ` <playlist id="main_bin">\n` +
    `  <property name="kdenlive:folder.-1.2">Sequences</property>\n` +
    `  <property name="kdenlive:sequenceFolder">2</property>\n` +
    `  <property name="kdenlive:docproperties.audioChannels">2</property>\n` +
    `  <property name="kdenlive:docproperties.version">1.1</property>\n` +
    `  <property name="kdenlive:docproperties.kdenliveversion">24.08.0</property>\n` +
    `  <property name="kdenlive:docproperties.documentid">${docId}</property>\n` +
    `  <property name="kdenlive:docproperties.uuid">${seqUuid}</property>\n` +
    `  <property name="kdenlive:docproperties.activetimeline">${seqUuid}</property>\n` +
    `  <property name="kdenlive:docproperties.openTimelines">${seqUuid}</property>\n` +
    `  <property name="kdenlive:docproperties.name">${xmlEscape(project.name || 'Kdenlive Project')}</property>\n` +
    `  <property name="kdenlive:docproperties.guides">${xmlEscape(JSON.stringify(guides))}</property>\n` +
    `  <property name="kdenlive:docproperties.profile">${xmlEscape(profileDesc)}</property>\n` +
    `  <property name="xml_retain">1</property>\n` +
    `  <entry in="00:00:00.000" out="00:00:00.000" producer="${seqUuid}"/>\n` +
    mainBinProducerEntries.join('\n') + (mainBinProducerEntries.length ? '\n' : '') +
    ` </playlist>`;

  const projectTractor =
    ` <tractor id="tractor_project" in="00:00:00.000" out="${endTc}">\n` +
    `  <property name="kdenlive:projectTractor">1</property>\n` +
    `  <track in="00:00:00.000" out="${endTc}" producer="${seqUuid}"/>\n` +
    ` </tractor>`;

  return (
    `<?xml version='1.0' encoding='utf-8'?>\n` +
    `<mlt LC_NUMERIC="C" producer="main_bin" version="7.28.0">\n` +
    ` <profile colorspace="709" description="${xmlEscape(profileDesc)}" display_aspect_den="${h}" display_aspect_num="${w}" frame_rate_den="1" frame_rate_num="${fps}" height="${h}" progressive="1" sample_aspect_den="1" sample_aspect_num="1" width="${w}"/>\n` +
    producers.join('\n') + '\n' +
    trackBlocks.join('\n') + '\n' +
    seqTractor + '\n' +
    mainBin + '\n' +
    projectTractor + '\n' +
    `</mlt>\n`
  );
}

/* ---------------------------------------------------------- 导入解析 */

export function parseKdenlive(xmlText, opts = {}) {
  const root = parseXml(xmlText);
  if (root.tag !== 'mlt') throw new Error('Not a valid Kdenlive / MLT XML file');

  const profile = findChildren(root, 'profile')[0];
  const fpsNum = Number(profile?.attrs?.frame_rate_num || 30);
  const fpsDen = Number(profile?.attrs?.frame_rate_den || 1);
  const fps = fpsNum > 0 && fpsDen > 0 ? fpsNum / fpsDen : 30;
  const w = Number(profile?.attrs?.width) || 1920;
  const h = Number(profile?.attrs?.height) || 1080;

  const producers = new Map();
  for (const tag of ['producer', 'chain']) {
    for (const node of findChildren(root, tag)) {
      if (node.attrs?.id) producers.set(node.attrs.id, getProps(node));
    }
  }

  const playlists = new Map();
  for (const pl of findChildren(root, 'playlist')) {
    if (pl.attrs?.id) playlists.set(pl.attrs.id, pl);
  }

  const mainBinProps = getProps(playlists.get('main_bin'));
  let markers = [];
  if (mainBinProps['kdenlive:docproperties.guides']) {
    try {
      const guides = JSON.parse(mainBinProps['kdenlive:docproperties.guides']);
      if (Array.isArray(guides)) {
        markers = guides
          .filter((g) => Number.isFinite(Number(g?.pos)))
          .map((g) => ({
            name: String(g.comment || 'Guide'),
            start: Math.max(0, Number(g.pos) / fps),
          }));
      }
    } catch {
      /* ignore bad guides JSON */
    }
  }

  const tractors = findChildren(root, 'tractor');
  const tractorsById = new Map();
  for (const tr of tractors) {
    if (tr.attrs?.id) tractorsById.set(tr.attrs.id, tr);
  }
  const projectTractor =
    tractors.find((tr) => getProps(tr)['kdenlive:projectTractor'] === '1') ||
    tractors[tractors.length - 1] ||
    null;

  function isBlackProducer(pid) {
    if (!pid || pid === 'black_track' || pid === 'main_bin') return true;
    const prod = producers.get(pid);
    return prod?.['kdenlive:playlistid'] === 'black_track';
  }

  function parsePlaylistClips(pl, isAudio) {
    const clips = [];
    let cursorSec = 0;
    for (const child of pl.children || []) {
      if (child.tag === 'blank') {
        cursorSec += mltTimeToSec(child.attrs?.length, fps);
        continue;
      }
      if (child.tag !== 'entry') continue;
      const prod = producers.get(child.attrs?.producer) || {};
      const inSec = mltTimeToSec(child.attrs?.in, fps);
      const outSec = mltTimeToSec(child.attrs?.out, fps);
      const dur = Math.max(1 / fps, outSec > inSec ? outSec - inSec + 1 / fps : 1);
      const start = cursorSec;
      const end = start + dur;
      cursorSec = end;
      if (end > maxEnd) maxEnd = end;

      const service = String(prod.mlt_service || '');
      const resource = String(prod.resource || '');
      const speed = Number(prod['artmatic:speed']) > 0 ? Number(prod['artmatic:speed']) : 1;
      const blendRaw = prod['artmatic:blend'] || 'normal';
      let transform = null;
      let curves = null;
      try {
        if (prod['artmatic:transform']) transform = JSON.parse(prod['artmatic:transform']);
        if (prod['artmatic:curves']) curves = JSON.parse(prod['artmatic:curves']);
      } catch {
        /* ignore */
      }

      if (service === 'color') {
        clips.push({
          sourceType: 'solid',
          label: prod['artmatic:label'] || resource || 'Color',
          start,
          end,
          color: mltColorToHex(resource),
          blend: VALID_BLENDS.has(blendRaw) ? blendRaw : 'normal',
          opacity: prod['artmatic:opacity'] !== undefined ? Number(prod['artmatic:opacity']) : 1,
          transform,
          curves,
          srcIn: 0,
          speed: 1,
          mediaName: '',
        });
      } else if (service === 'kdenlivetitle') {
        clips.push({
          sourceType: 'subtitle',
          label: prod['artmatic:label'] || 'Title',
          start,
          end,
          text: String(prod.xmldata || prod.text || 'Title').replace(/<[^>]+>/g, '').trim() || 'Title',
          blend: VALID_BLENDS.has(blendRaw) ? blendRaw : 'normal',
          opacity: prod['artmatic:opacity'] !== undefined ? Number(prod['artmatic:opacity']) : 1,
          transform,
          curves,
          srcIn: 0,
          speed: 1,
          mediaName: '',
        });
      } else {
        const mediaName = baseName(resource);
        clips.push({
          sourceType: isAudio ? 'audio' : service === 'qimage' ? 'image' : 'video',
          label: prod['artmatic:label'] || mediaName || 'Clip',
          start,
          end,
          srcIn: inSec,
          speed,
          mediaName,
          targetUrl: resource,
          blend: VALID_BLENDS.has(blendRaw) ? blendRaw : 'normal',
          opacity: prod['artmatic:opacity'] !== undefined ? Number(prod['artmatic:opacity']) : 1,
          transform,
          curves,
          gainDb: Number(prod['artmatic:gainDb']) || 0,
        });
      }
    }
    return clips;
  }

  // 递归展开 Kdenlive 24+/26.08 三层嵌套 tractor（projectTractor -> 序列 tractor -> 单轨 tractor -> A/B playlist）
  const tracks = [];
  let maxEnd = 0;
  let mainTractor = projectTractor;
  const visited = new Set();

  function collectTracksFromTractor(trNode) {
    if (!trNode) return;
    const tid = trNode.attrs?.id || '';
    if (tid && visited.has(tid)) return;
    if (tid) visited.add(tid);

    const multitrack = findChildren(trNode, 'multitrack')[0] || trNode;
    const tNodes = findChildren(multitrack, 'track');
    for (const tn of tNodes) {
      const pid = tn.attrs?.producer;
      if (isBlackProducer(pid)) continue;

      const subTractor = tractorsById.get(pid);
      if (subTractor) {
        const subMt = findChildren(subTractor, 'multitrack')[0] || subTractor;
        const subTrackNodes = findChildren(subMt, 'track');
        const refsSubTractors = subTrackNodes.some((st) => tractorsById.has(st.attrs?.producer));
        if (refsSubTractors) {
          mainTractor = subTractor;
          collectTracksFromTractor(subTractor);
          continue;
        }
        // 单轨 tractor：合并其 A/B playlist
        const subProps = getProps(subTractor);
        const isAudio =
          tn.attrs?.hide === 'video' ||
          subProps['kdenlive:audio_track'] === '1' ||
          subTrackNodes.some((st) => st.attrs?.hide === 'video');
        const trackName = subProps['kdenlive:track_name'] || (isAudio ? 'Audio' : 'Video');
        const mergedClips = [];
        for (const st of subTrackNodes) {
          const pl = playlists.get(st.attrs?.producer);
          if (!pl) continue;
          const plProps = getProps(pl);
          const plIsAudio = isAudio || st.attrs?.hide === 'video' || plProps['kdenlive:audio_track'] === '1';
          mergedClips.push(...parsePlaylistClips(pl, plIsAudio));
        }
        mergedClips.sort((a, b) => a.start - b.start);
        tracks.push({
          name: trackName,
          kind: isAudio ? 'audio' : 'visual',
          clips: mergedClips,
          transitions: [],
        });
        continue;
      }

      const pl = playlists.get(pid);
      if (!pl) continue;
      const plProps = getProps(pl);
      const isAudio = tn.attrs?.hide === 'video' || plProps['kdenlive:audio_track'] === '1';
      const trackName = plProps['kdenlive:track_name'] || (isAudio ? 'Audio' : 'Video');
      tracks.push({
        name: trackName,
        kind: isAudio ? 'audio' : 'visual',
        clips: parsePlaylistClips(pl, isAudio),
        transitions: [],
      });
    }
  }

  collectTracksFromTractor(projectTractor);

  // 若存在非空轨，剔除源工程中的纯空轨，减少冗余轨道
  const nonEmptyTracks = tracks.filter((t) => t.clips.length > 0);
  const finalTracks = nonEmptyTracks.length > 0 ? nonEmptyTracks : tracks;

  if (mainTractor) {
    for (const tr of findChildren(mainTractor, 'transition')) {
      const props = getProps(tr);
      if (props.internal_added === '237') continue;
      const service = String(props.mlt_service || '');
      if (service !== 'luma' && service !== 'dissolve' && !props['artmatic:defId']) continue;
      const aIdx = Number(props.a_track);
      const track = tracks[Math.max(0, Math.min(tracks.length - 1, Number.isFinite(aIdx) ? aIdx - 1 : 0))];
      if (!track || track.kind !== 'visual') continue;
      const tIn = mltTimeToSec(tr.attrs?.in, fps);
      const tOut = mltTimeToSec(tr.attrs?.out, fps);
      const dur = Math.max(0.1, tOut > tIn ? tOut - tIn : 0.5);
      const matchIdx = track.clips.findIndex((c) => Math.abs(c.end - (tIn + dur / 2)) < dur + 0.5);
      if (matchIdx >= 0) {
        track.transitions.push({
          clipIndex: matchIdx,
          defId: props['artmatic:defId'] || 'fade',
          duration: dur,
          side: 'out',
        });
      }
    }
  }

  const fallbackName = typeof opts.fallbackName === 'string' ? opts.fallbackName.replace(/\.kdenlive$/i, '').trim() : '';
  return {
    name: mainBinProps['kdenlive:docproperties.name'] || fallbackName || 'Kdenlive Project',
    fps,
    resolution: { w, h },
    duration: Math.max(1, maxEnd),
    markers,
    tracks: finalTracks,
  };
}

async function applyCurves(api, clipId, curves) {
  if (!curves || typeof curves !== 'object') return;
  for (const [param, curve] of Object.entries(curves)) {
    if (curve && Array.isArray(curve.keys) && curve.keys.length > 0) {
      await api.timeline.command('set_curve', { clipId, param, curve });
    }
  }
}

async function importParsed(api, parsed) {
  const assetByBase = indexAssetsByBase(api);
  const pending = [];
  let imported = 0;

  await api.timeline.command('set_project', {
    name: parsed.name,
    fps: parsed.fps,
    resolution: parsed.resolution,
    duration: parsed.duration,
  });

  for (const trSpec of parsed.tracks) {
    const addedTrack = await api.timeline.command('add_track', {
      kind: trSpec.kind,
      name: trSpec.name,
    });
    const trackId = addedTrack.trackId;
    const clipIds = [];

    for (const c of trSpec.clips) {
      if (trSpec.kind === 'audio') {
        const asset = c.mediaName ? assetByBase.get(normKey(c.mediaName)) : null;
        if (asset && (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false))) {
          const added = await api.timeline.command('add_clip', {
            trackId,
            kind: 'audio',
            start: c.start,
            end: c.end,
            label: c.label,
            assetId: asset.id,
            srcIn: c.srcIn || 0,
          });
          if (c.gainDb) await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { gainDb: c.gainDb } });
          await applyCurves(api, added.clipId, c.curves);
          clipIds.push(added.clipId);
          imported++;
        } else {
          clipIds.push(null);
          if (c.mediaName) pending.push({ ...c, kind: 'audio', trackId, clipId: null });
        }
        continue;
      }

      let added;
      if (c.sourceType === 'solid') {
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
        });
      } else if (c.sourceType === 'subtitle') {
        added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'subtitle',
          start: c.start,
          end: c.end,
          label: c.label,
          text: c.text || 'Title',
          blend: c.blend,
          opacity: c.opacity,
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
            ...(asset.kind === 'video' ? { srcIn: c.srcIn || 0, speed: c.speed || 1 } : {}),
            blend: c.blend,
            opacity: c.opacity,
          });
        } else {
          added = await api.timeline.command('add_clip', {
            trackId,
            kind: 'solid',
            start: c.start,
            end: c.end,
            label: c.mediaName ? `[缺失] ${c.mediaName}` : c.label,
            color: MISSING_COLOR,
            blend: c.blend,
            opacity: c.opacity,
            fit: 'stretch',
          });
          if (c.mediaName) pending.push({ ...c, kind: 'visual', trackId, clipId: added.clipId });
        }
      }

      if (c.transform) {
        await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { transform: c.transform } });
      }
      await applyCurves(api, added.clipId, c.curves);
      clipIds.push(added.clipId);
      imported++;
    }

    for (const tr of trSpec.transitions || []) {
      const clipId = clipIds[tr.clipIndex];
      if (!clipId) continue;
      try {
        await api.timeline.command('set_transition', {
          clipId,
          defId: tr.defId,
          duration: tr.duration,
          side: tr.side,
        });
      } catch (err) {
        api.log('skip transition', String(err));
      }
    }
  }

  for (const m of parsed.markers || []) {
    await api.timeline.command('edit_sections', { op: 'add', start: m.start, name: m.name });
  }

  const prev = api.state.get(RELINK_STATE_KEY);
  api.state.set(RELINK_STATE_KEY, Array.isArray(prev) ? [...prev, ...pending] : pending);
  api.ui.notify(
    pending.length > 0 ? `Kdenlive 已导入 ${imported} 个片段，${pending.length} 处素材待重连` : `Kdenlive 已导入 ${imported} 个片段`,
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

  await api.transaction('重连 Kdenlive 缺失素材', async () => {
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
        });
        if (entry.gainDb) await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { gainDb: entry.gainDb } });
        await applyCurves(api, added.clipId, entry.curves);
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
          label: entry.label || asset.name,
          assetId: asset.id,
          ...(asset.kind === 'video' ? { srcIn: entry.srcIn || 0, speed: entry.speed || 1 } : {}),
          blend: entry.blend || 'normal',
          opacity: entry.opacity ?? 1,
        });
        if (entry.transform) {
          await api.timeline.command('set_clip_props', { clipId: added.clipId, patch: { transform: entry.transform } });
        }
        await applyCurves(api, added.clipId, entry.curves);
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
    head.innerHTML = `<span class="rl-title">Kdenlive 缺失素材</span><span class="rl-muted">${list.length} 项</span>`;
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
  id: 'example-kdenlive-io',
  name: 'Kdenlive 项目导入/导出',
  version: '1.0.0',
  license: 'Apache-2.0',
  permissions: ['timeline:write', 'typography:write', 'export:fs', 'import:file'],

  panels: [
    {
      id: 'relink-panel',
      name: 'Kdenlive 素材重连',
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
      desc: '按文件名将 Kdenlive 占位片段与音频恢复为素材池中的媒体。',
      params: [],
      run: (api) => relinkPending(api),
    },
  ],

  exporters: [
    {
      id: 'export-kdenlive',
      name: 'Kdenlive (.kdenlive)',
      desc: '导出 MLT XML 工程文件；ZIP/目录模式可打包素材并烘焙生成式与排版静帧。',
      extensions: ['.kdenlive'],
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
        const { proc, typo, fxOverlay, fxBake } = countProceduralAndTypo(snap);
        const procMode = normalizeBakeMode(args.bakeProcedural);
        const typoMode = normalizeBakeMode(args.bakeTypography);
        const warnings = [];
        if (proc > 0) {
          warnings.push({
            code: 'procedural-clips',
            message: procMode === 'video'
              ? `${proc} 个生成式/3D 片段将烘焙为 MP4 视频`
              : procMode === 'still'
                ? `${proc} 个生成式/3D 片段将烘焙为静帧`
                : `${proc} 个生成式/3D 片段将降级为纯色占位`,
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
        return {
          warnings,
          estimatedFiles:
            1 +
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
        const effectOverlaysMap = new Map();
        const pngHashToPath = new Map();
        const fxOverlayCache = new Map();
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
              if (isProc && procMode !== 'none') {
                bakeItems.push({ clip: c, trackId: tr.id, mode: procMode });
              } else if (c.source.type === 'text' && typoMode !== 'none') {
                const effectiveMode =
                  typoMode === 'video' && !isTypographyAnimated(c.source.doc, c) ? 'still' : typoMode;
                bakeItems.push({ clip: c, trackId: tr.id, mode: effectiveMode });
              }
            }
          }
        }
        const total = 1 + mediaIds.length + bakeItems.length;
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
          ctx.reportProgress(++step / total);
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
          ctx.reportProgress(++step / total);
        }

        const stem = safeFileStem(snap.name);
        const bytes = new TextEncoder().encode(serializeKdenlive(snap, { mediaMap, bakedMap, effectOverlaysMap }));
        const mainPath = `${stem}.kdenlive`;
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
      id: 'import-kdenlive',
      name: 'Kdenlive (.kdenlive)',
      desc: '导入 Kdenlive MLT XML 工程并记录缺失素材供一键重连。',
      extensions: ['.kdenlive'],
      targetProject: true,
      params: [],
      async run(api, file) {
        return importParsed(api, parseKdenlive(await file.text(), { fallbackName: file?.name || '' }));
      },
    },
  ],
};
