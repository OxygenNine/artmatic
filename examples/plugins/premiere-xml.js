/**
 * example-premiere-xml — Adobe Premiere Pro FCP7 XML (.xml) / .prproj 导入导出示例插件（API v5）。
 *
 * 零依赖单文件 ESM（内置纯 JS XML 解析/序列化，不依赖 DOMParser）。
 * - 导出（.xml）：标准 FCP7 XML `<xmeml version="4">`，支持 file / zip / directory，
 *   可打包 media/ 与烘焙 baked/ 静帧，并写入基础运动 / 不透明度 / 音量关键帧与标记。
 * - 导入（targetProject: true）：
 *   1. FCP7 XML (`.xml`)：解析 sequence/rate/media/video/audio/clipitem/transitionitem/filter/marker。
 *   2. Premiere 工程 (`.prproj`)：检测 gzip 文件头并经 `DecompressionStream('gzip')` 解压，
 *      尽力提取 Media/VideoClip/AudioClip/Sequence 时间与文件名信息（完整私有对象图不保证）。
 * - 缺失素材按 basename 自动匹配素材池；未匹配视觉片段生成 [缺失] 纯色占位，支持一键重连。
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
    const selfClose = m[3] === '/';
    if (isClose) {
      while (stack.length > 1) {
        if (stack.pop().tag === tag) break;
      }
      continue;
    }
    const node = { tag, attrs: parseAttrs(m[2] || ''), children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root.children[0] || root;
}

function child(node, tag) {
  return (node?.children || []).find((c) => c.tag === tag) || null;
}

function children(node, tag) {
  return (node?.children || []).filter((c) => c.tag === tag);
}

function childText(node, tag, fallback = '') {
  const n = child(node, tag);
  return n ? String(n.text || '').trim() : fallback;
}

function walkNodes(node, cb) {
  if (!node) return;
  cb(node);
  for (const c of node.children || []) walkNodes(c, cb);
}

/* ---------------------------------------------------------- 工具函数 */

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

function normalizeBakeMode(val) {
  if (val === 'video' || val === 'still' || val === 'none') return val;
  if (val === true || val === 1 || val === '1' || val === 'true') return 'still';
  return 'none';
}

function safeFileStem(name) {
  const s = String(name || 'sequence').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return s || 'sequence';
}

function frames(sec, fps) {
  return Math.max(0, Math.round(sec * fps));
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

function toPathUrl(rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  return clean.startsWith('file://') ? clean : `file://localhost/${clean.split('/').map(encodeURIComponent).join('/')}`;
}

/* ---------------------------------------------------------- FCP7 XML 序列化 */

export function serializeFcp7Xml(project, opts = {}) {
  const fps = Math.max(1, Math.round(project.fps || 30));
  const w = project.resolution?.w || 1920;
  const h = project.resolution?.h || 1080;
  const durationF = Math.max(fps, frames(project.duration || 1, fps));
  const assets = project.assets || {};
  const mediaMap = opts.mediaMap || new Map();
  const bakedMap = opts.bakedMap || new Map();
  const effectOverlaysMap = opts.effectOverlaysMap || new Map();

  const videoTracksXml = [];
  const audioTracksXml = [];
  const extraOverlayTracks = [];
  let itemIdx = 1;
  const seenFiles = new Set();

  for (const track of project.tracks || []) {
    const isAudio = track.kind === 'audio';
    const items = [];
    const sorted = [...(track.clips || [])].sort((a, b) => a.start - b.start);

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
              extraOverlayTracks[exIdx] = { name: `FX Overlay ${exIdx + 2}`, clips: [] };
            }
            extraOverlayTracks[exIdx].clips.push({
              id: `${clip.id}_ov_${oi}`,
              label: `${clip.label || 'Effect'} - ${ov.kind}`,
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
        const cid = `clipitem-${itemIdx++}`;
        const startF = frames(clip.start, fps);
        const endF = Math.max(startF + 1, frames(clip.end, fps));
        const durF = endF - startF;
        const blendFilter =
          fxBlend !== 'normal'
            ? `\n              <filter><effect><name>BlendMode</name><effectid>artmatic-blend</effectid><parameter><parameterid>mode</parameterid><value>${xmlEscape(fxBlend)}</value></parameter></effect></filter>`
            : '';
        items.push(
          `            <clipitem id="${cid}">\n` +
            `              <name>${xmlEscape(fxLabel)}</name>\n` +
            `              <duration>${durF}</duration>\n` +
            `              <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n` +
            `              <start>${startF}</start><end>${endF}</end>\n` +
            `              <in>0</in><out>${durF}</out>\n` +
            `              <file id="file-fx-${xmlEscape(clip.id)}">\n                <name>${xmlEscape(baseName(fxPath))}</name>\n                <pathurl>${xmlEscape(toPathUrl(fxPath))}</pathurl>\n              </file>` +
            `${blendFilter}\n` +
            `            </clipitem>`,
        );
        continue;
      }
      const cid = `clipitem-${itemIdx++}`;
      const startF = frames(clip.start, fps);
      const endF = Math.max(startF + 1, frames(clip.end, fps));
      const durF = endF - startF;
      const speed = clip.kind === 'source' && clip.source.type === 'video' ? clip.source.speed || 1 : 1;
      const srcInF =
        clip.kind === 'audio'
          ? frames(clip.srcIn || 0, fps)
          : clip.source?.type === 'video'
            ? frames(clip.source.srcIn || 0, fps)
            : 0;
      const srcOutF = srcInF + Math.max(1, Math.round(durF * speed));

      let fileXml = '';
      if (clip.kind === 'audio' && assets[clip.assetId]) {
        const asset = assets[clip.assetId];
        const path = mediaMap.get(asset.id) || asset.name;
        fileXml = seenFiles.has(asset.id)
          ? `              <file id="file-${xmlEscape(asset.id)}"/>`
          : `              <file id="file-${xmlEscape(asset.id)}">\n                <name>${xmlEscape(asset.name)}</name>\n                <pathurl>${xmlEscape(toPathUrl(path))}</pathurl>\n                <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n                <duration>${Math.max(srcOutF, frames(asset.durationSec || 0, fps))}</duration>\n              </file>`;
        seenFiles.add(asset.id);
      } else if (clip.kind === 'source' && (clip.source.type === 'video' || clip.source.type === 'image') && assets[clip.source.assetId]) {
        const asset = assets[clip.source.assetId];
        const path = mediaMap.get(asset.id) || asset.name;
        fileXml = seenFiles.has(asset.id)
          ? `              <file id="file-${xmlEscape(asset.id)}"/>`
          : `              <file id="file-${xmlEscape(asset.id)}">\n                <name>${xmlEscape(asset.name)}</name>\n                <pathurl>${xmlEscape(toPathUrl(path))}</pathurl>\n                <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n                <duration>${Math.max(srcOutF, frames(asset.durationSec || 0, fps))}</duration>\n              </file>`;
        seenFiles.add(asset.id);
      } else if (clip.kind === 'source' && bakedMap.has(clip.id)) {
        const path = bakedMap.get(clip.id);
        fileXml = `              <file id="file-baked-${xmlEscape(clip.id)}">\n                <name>${xmlEscape(baseName(path))}</name>\n                <pathurl>${xmlEscape(toPathUrl(path))}</pathurl>\n              </file>`;
      }

      const filters = [];
      if (clip.kind === 'source') {
        const opCurve = clip.curves?.opacity;
        const opKeys = (opCurve?.keys || [])
          .map((k) => `                  <keyframe><when>${frames(k.t, fps)}</when><value>${Math.round(k.v * 10000) / 100}</value></keyframe>`)
          .join('\n');
        filters.push(
          `              <filter>\n                <effect>\n                  <name>Opacity</name><effectid>opacity</effectid>\n                  <parameter><parameterid>opacity</parameterid><name>opacity</name><value>${Math.round((clip.opacity ?? 1) * 100)}</value>${opKeys ? `\n${opKeys}` : ''}</parameter>\n                </effect>\n              </filter>`,
        );
        if (clip.source.type === 'solid') {
          filters.push(
            `              <filter><effect><name>SolidColor</name><effectid>artmatic-solid</effectid><parameter><parameterid>color</parameterid><value>${xmlEscape(clip.source.color || '#000000')}</value></parameter></effect></filter>`,
          );
        }
        if (clip.source.type === 'subtitle' || clip.source.type === 'text') {
          const text =
            clip.source.type === 'subtitle'
              ? clip.source.text || ''
              : (clip.source.doc?.elements || []).filter((e) => e?.type === 'text').map((e) => e.text).join('\n');
          filters.push(
            `              <filter><effect><name>Text</name><effectid>artmatic-text</effectid><parameter><parameterid>text</parameterid><value>${xmlEscape(text)}</value></parameter></effect></filter>`,
          );
        }
        if (clip.transform) {
          const sx = Math.round((clip.transform.sx ?? 1) * 10000) / 100;
          const rot = Math.round((clip.transform.rot ?? 0) * (180 / Math.PI) * 100) / 100;
          filters.push(
            `              <filter><effect><name>Basic Motion</name><effectid>basic</effectid><parameter><parameterid>scale</parameterid><value>${sx}</value></parameter><parameter><parameterid>rotation</parameterid><value>${rot}</value></parameter><parameter><parameterid>center</parameterid><value><horiz>${clip.transform.x - 0.5}</horiz><vert>${clip.transform.y - 0.5}</vert></value></parameter></effect></filter>`,
          );
        }
        if (clip.blend && clip.blend !== 'normal') {
          filters.push(
            `              <filter><effect><name>BlendMode</name><effectid>artmatic-blend</effectid><parameter><parameterid>mode</parameterid><value>${xmlEscape(clip.blend)}</value></parameter></effect></filter>`,
          );
        }
      } else if (clip.kind === 'audio' && clip.gainDb) {
        filters.push(
          `              <filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid><parameter><parameterid>level</parameterid><value>${Math.pow(10, clip.gainDb / 20).toFixed(4)}</value></parameter></effect></filter>`,
        );
      }

      if (clip.kind === 'source' && clip.transitionIn) {
        const tDurF = Math.max(1, frames(clip.transitionIn.duration || 0.5, fps));
        items.push(
          `            <transitionitem><start>${Math.max(0, startF - Math.floor(tDurF / 2))}</start><end>${startF + Math.ceil(tDurF / 2)}</end><alignment>center</alignment><effect><name>${xmlEscape(clip.transitionIn.defId || 'Cross Dissolve')}</name><effectid>${xmlEscape(clip.transitionIn.defId || 'fade')}</effectid></effect></transitionitem>`,
        );
      }

      items.push(
        `            <clipitem id="${cid}">\n` +
          `              <name>${xmlEscape(clip.label || 'Clip')}</name>\n` +
          `              <duration>${srcOutF}</duration>\n` +
          `              <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n` +
          `              <start>${startF}</start><end>${endF}</end>\n` +
          `              <in>${srcInF}</in><out>${srcOutF}</out>\n` +
          (fileXml ? `${fileXml}\n` : '') +
          (filters.length ? `${filters.join('\n')}\n` : '') +
          `            </clipitem>`,
      );

      if (clip.kind === 'source' && clip.transitionOut) {
        const tDurF = Math.max(1, frames(clip.transitionOut.duration || 0.5, fps));
        items.push(
          `            <transitionitem><start>${Math.max(0, endF - Math.floor(tDurF / 2))}</start><end>${endF + Math.ceil(tDurF / 2)}</end><alignment>center</alignment><effect><name>${xmlEscape(clip.transitionOut.defId || 'Cross Dissolve')}</name><effectid>${xmlEscape(clip.transitionOut.defId || 'fade')}</effectid></effect></transitionitem>`,
        );
      }
    }

    const block = `          <track>\n            <name>${xmlEscape(track.name || (isAudio ? 'Audio' : 'Video'))}</name>\n${items.join('\n')}\n          </track>`;
    if (isAudio) audioTracksXml.push(block);
    else videoTracksXml.push(block);
  }

  for (const et of extraOverlayTracks) {
    const items = [];
    const sorted = [...et.clips].sort((a, b) => a.start - b.start);
    for (const oc of sorted) {
      const cid = `clipitem-${itemIdx++}`;
      const startF = frames(oc.start, fps);
      const endF = Math.max(startF + 1, frames(oc.end, fps));
      const durF = endF - startF;
      const blendFilter =
        oc.blend && oc.blend !== 'normal'
          ? `\n              <filter><effect><name>BlendMode</name><effectid>artmatic-blend</effectid><parameter><parameterid>mode</parameterid><value>${xmlEscape(oc.blend)}</value></parameter></effect></filter>`
          : '';
      items.push(
        `            <clipitem id="${cid}">\n` +
          `              <name>${xmlEscape(oc.label)}</name>\n` +
          `              <duration>${durF}</duration>\n` +
          `              <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n` +
          `              <start>${startF}</start><end>${endF}</end>\n` +
          `              <in>0</in><out>${durF}</out>\n` +
          `              <file id="file-fx-${xmlEscape(oc.id)}">\n                <name>${xmlEscape(baseName(oc.path))}</name>\n                <pathurl>${xmlEscape(toPathUrl(oc.path))}</pathurl>\n              </file>` +
          `${blendFilter}\n` +
          `            </clipitem>`,
      );
    }
    videoTracksXml.push(`          <track>\n            <name>${xmlEscape(et.name)}</name>\n${items.join('\n')}\n          </track>`);
  }

  const markersXml = (project.sections || [])
    .map((s) => {
      const f = frames(s.start || 0, fps);
      return `      <marker><name>${xmlEscape(s.name || 'Marker')}</name><in>${f}</in><out>${f}</out></marker>`;
    })
    .join('\n');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<xmeml version="4">\n` +
    `  <sequence id="seq-1">\n` +
    `    <name>${xmlEscape(project.name || 'Premiere Sequence')}</name>\n` +
    `    <duration>${durationF}</duration>\n` +
    `    <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>\n` +
    (markersXml ? `${markersXml}\n` : '') +
    `    <media>\n` +
    `      <video>\n` +
    `        <format><samplecharacteristics><width>${w}</width><height>${h}</height><rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate></samplecharacteristics></format>\n` +
    `${videoTracksXml.join('\n')}\n` +
    `      </video>\n` +
    `      <audio>\n` +
    `${audioTracksXml.join('\n')}\n` +
    `      </audio>\n` +
    `    </media>\n` +
    `  </sequence>\n` +
    `</xmeml>\n`
  );
}

/* ---------------------------------------------------------- FCP7 XML 解析 */

export function parseFcp7Xml(xmlText) {
  const root = parseXml(xmlText);
  const seq = root.tag === 'sequence' ? root : child(root, 'sequence');
  if (!seq) throw new Error('No <sequence> found in FCP7 XML');

  const rateNode = child(seq, 'rate');
  const fps = Number(childText(rateNode, 'timebase', '30')) || 30;
  const media = child(seq, 'media');
  const video = child(media, 'video');
  const audio = child(media, 'audio');
  const sc = child(child(video, 'format'), 'samplecharacteristics');
  const w = Number(childText(sc, 'width', '1920')) || 1920;
  const h = Number(childText(sc, 'height', '1080')) || 1080;

  const fileIndex = new Map();
  walkNodes(seq, (node) => {
    if (node.tag === 'file' && node.attrs?.id) {
      const name = childText(node, 'name');
      const pathurl = childText(node, 'pathurl');
      if (name || pathurl) fileIndex.set(node.attrs.id, { name, pathurl });
    }
  });

  const markers = children(seq, 'marker').map((m) => ({
    name: childText(m, 'name', 'Marker'),
    start: Math.max(0, (Number(childText(m, 'in', '0')) || 0) / fps),
  }));

  const tracks = [];
  let maxEnd = (Number(childText(seq, 'duration', '0')) || 0) / fps;

  function parseTrackGroup(group, kind) {
    for (const tr of children(group, 'track')) {
      const clips = [];
      const transitions = [];
      const trName = childText(tr, 'name', kind === 'audio' ? 'Audio' : 'Video');

      for (const node of tr.children || []) {
        if (node.tag === 'transitionitem') {
          const tStart = (Number(childText(node, 'start', '0')) || 0) / fps;
          const tEnd = (Number(childText(node, 'end', '0')) || 0) / fps;
          const defId = childText(child(node, 'effect'), 'effectid', 'fade') || 'fade';
          transitions.push({
            atSec: (tStart + tEnd) / 2,
            duration: Math.max(0.05, tEnd - tStart || 0.5),
            defId,
          });
          continue;
        }
        if (node.tag !== 'clipitem') continue;
        const cRate = Number(childText(child(node, 'rate'), 'timebase', String(fps))) || fps;
        const startF = Number(childText(node, 'start', '0'));
        const endF = Number(childText(node, 'end', '0'));
        const inF = Number(childText(node, 'in', '0'));
        const outF = Number(childText(node, 'out', String(endF - startF)));
        const start = Math.max(0, startF / cRate);
        const end = Math.max(start + 1 / cRate, endF / cRate);
        const srcIn = Math.max(0, inF / cRate);
        const srcDur = Math.max(1 / cRate, (outF - inF) / cRate);
        const speed = Math.max(0.05, Math.min(100, srcDur / (end - start)));
        if (end > maxEnd) maxEnd = end;

        const fileNode = child(node, 'file');
        const fileInfo = fileNode?.attrs?.id ? fileIndex.get(fileNode.attrs.id) || {} : {};
        const pathurl = childText(fileNode, 'pathurl') || fileInfo.pathurl || '';
        const mediaName = baseName(childText(fileNode, 'name') || fileInfo.name || pathurl);

        let opacity = 1;
        let blend = 'normal';
        let solidColor = null;
        let text = null;
        let transform = null;
        let gainDb = 0;
        const curves = {};

        for (const f of children(node, 'filter')) {
          const ef = child(f, 'effect');
          const eid = childText(ef, 'effectid');
          if (eid === 'opacity') {
            for (const p of children(ef, 'parameter')) {
              if (childText(p, 'parameterid') === 'opacity') {
                const v = Number(childText(p, 'value', '100'));
                if (Number.isFinite(v)) opacity = Math.max(0, Math.min(1, v / 100));
                const kfs = children(p, 'keyframe').map((kf) => ({
                  t: (Number(childText(kf, 'when', '0')) || 0) / cRate,
                  v: Math.max(0, Math.min(1, (Number(childText(kf, 'value', '100')) || 0) / 100)),
                }));
                if (kfs.length) curves.opacity = { keys: kfs };
              }
            }
          } else if (eid === 'basic') {
            transform = transform || { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 };
            for (const p of children(ef, 'parameter')) {
              const pid = childText(p, 'parameterid');
              if (pid === 'scale') {
                const v = Number(childText(p, 'value', '100')) / 100;
                if (Number.isFinite(v) && v > 0) {
                  transform.sx = v;
                  transform.sy = v;
                }
              } else if (pid === 'rotation') {
                const deg = Number(childText(p, 'value', '0'));
                if (Number.isFinite(deg)) transform.rot = (deg * Math.PI) / 180;
              } else if (pid === 'center') {
                const val = child(p, 'value');
                const hx = Number(childText(val, 'horiz', '0'));
                const vy = Number(childText(val, 'vert', '0'));
                if (Number.isFinite(hx)) transform.x = 0.5 + hx;
                if (Number.isFinite(vy)) transform.y = 0.5 + vy;
              }
            }
          } else if (eid === 'artmatic-solid') {
            solidColor = childText(child(ef, 'parameter'), 'value', '#000000');
          } else if (eid === 'artmatic-text') {
            text = childText(child(ef, 'parameter'), 'value', 'Title');
          } else if (eid === 'artmatic-blend') {
            const mode = childText(child(ef, 'parameter'), 'value', 'normal');
            if (VALID_BLENDS.has(mode)) blend = mode;
          } else if (eid === 'audiolevels') {
            const lin = Number(childText(child(ef, 'parameter'), 'value', '1'));
            if (Number.isFinite(lin) && lin > 0) gainDb = 20 * Math.log10(lin);
          }
        }

        const isImage = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(mediaName);
        clips.push({
          label: childText(node, 'name', mediaName || 'Clip'),
          start,
          end,
          srcIn,
          speed,
          mediaName,
          targetUrl: pathurl,
          sourceType: kind === 'audio' ? 'audio' : solidColor ? 'solid' : text !== null ? 'subtitle' : isImage ? 'image' : 'video',
          color: solidColor || '#000000',
          text: text || '',
          blend,
          opacity,
          transform,
          gainDb,
          curves: Object.keys(curves).length ? curves : null,
        });
      }

      tracks.push({ name: trName, kind, clips, transitions });
    }
  }

  parseTrackGroup(video, 'visual');
  parseTrackGroup(audio, 'audio');

  return {
    name: childText(seq, 'name', 'Premiere Sequence'),
    fps,
    resolution: { w, h },
    duration: Math.max(1, maxEnd),
    markers,
    tracks,
  };
}

/* ---------------------------------------------------------- .prproj 解压尽力导入 */

async function maybeGunzip(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const ab = await new Response(stream).arrayBuffer();
    return new TextDecoder().decode(ab);
  }
  return new TextDecoder().decode(bytes);
}

export async function parsePrprojBestEffort(fileOrBytes) {
  const bytes =
    fileOrBytes instanceof Uint8Array
      ? fileOrBytes
      : new Uint8Array(await fileOrBytes.arrayBuffer());
  const xmlText = await maybeGunzip(bytes);
  const root = parseXml(xmlText);
  const TICKS_PER_SEC = 254016000000;

  let name = 'Premiere Project';
  const clips = [];
  walkNodes(root, (node) => {
    if (node.tag === 'Sequence') {
      const n = childText(node, 'Name');
      if (n) name = n;
    }
    if (node.tag === 'VideoClipTrackItem' || node.tag === 'ClipTrackItem') {
      const startTicks = Number(childText(node, 'Start', '0'));
      const endTicks = Number(childText(node, 'End', '0'));
      if (endTicks > startTicks) {
        const start = startTicks / TICKS_PER_SEC;
        const end = endTicks / TICKS_PER_SEC;
        const label = childText(node, 'Name', 'Clip');
        clips.push({
          label,
          start,
          end,
          srcIn: 0,
          speed: 1,
          mediaName: baseName(label),
          targetUrl: label,
          sourceType: 'video',
          color: '#000000',
          text: '',
          blend: 'normal',
          opacity: 1,
          transform: null,
          gainDb: 0,
          curves: null,
        });
      }
    }
  });

  if (clips.length === 0) {
    walkNodes(root, (node) => {
      if (node.tag === 'Media') {
        const fp = childText(node, 'FilePath') || childText(node, 'Title');
        const bn = baseName(fp);
        if (bn) {
          const start = clips.length * 3;
          clips.push({
            label: bn,
            start,
            end: start + 3,
            srcIn: 0,
            speed: 1,
            mediaName: bn,
            targetUrl: fp,
            sourceType: 'video',
            color: '#000000',
            text: '',
            blend: 'normal',
            opacity: 1,
            transform: null,
            gainDb: 0,
            curves: null,
          });
        }
      }
    });
  }

  clips.sort((a, b) => a.start - b.start);
  const maxEnd = clips.reduce((m, c) => Math.max(m, c.end), 1);
  return {
    name,
    fps: 30,
    resolution: { w: 1920, h: 1080 },
    duration: maxEnd,
    markers: [],
    tracks: [{ name: 'V1 (prproj)', kind: 'visual', clips, transitions: [] }],
  };
}

/* ---------------------------------------------------------- 导入与重连 */

async function applyCurves(api, clipId, curves) {
  if (!curves || typeof curves !== 'object') return;
  for (const [param, curve] of Object.entries(curves)) {
    if (curve && Array.isArray(curve.keys) && curve.keys.length > 0) {
      await api.timeline.command('set_curve', { clipId, param, curve });
    }
  }
}

async function importParsed(api, parsed, sourceLabel) {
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
    const placedClips = [];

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
          placedClips.push({ id: added.clipId, start: c.start, end: c.end });
          imported++;
        } else {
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
      placedClips.push({ id: added.clipId, start: c.start, end: c.end });
      imported++;
    }

    if (trSpec.kind === 'visual') {
      for (const tr of trSpec.transitions || []) {
        const best = placedClips.find((p) => Math.abs(p.end - tr.atSec) < tr.duration + 0.5);
        if (!best) continue;
        try {
          await api.timeline.command('set_transition', {
            clipId: best.id,
            defId: tr.defId === 'Cross Dissolve' ? 'fade' : tr.defId,
            duration: tr.duration,
            side: 'out',
          });
        } catch (err) {
          api.log('skip transition', String(err));
        }
      }
    }
  }

  for (const m of parsed.markers || []) {
    await api.timeline.command('edit_sections', { op: 'add', start: m.start, name: m.name });
  }

  const prev = api.state.get(RELINK_STATE_KEY);
  api.state.set(RELINK_STATE_KEY, Array.isArray(prev) ? [...prev, ...pending] : pending);
  api.ui.notify(
    pending.length > 0
      ? `${sourceLabel} 已导入 ${imported} 个片段，${pending.length} 处素材待重连`
      : `${sourceLabel} 已导入 ${imported} 个片段`,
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

  await api.transaction('重连 Premiere 缺失素材', async () => {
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
    head.innerHTML = `<span class="rl-title">Premiere 缺失素材</span><span class="rl-muted">${list.length} 项</span>`;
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
  id: 'example-premiere-xml',
  name: 'Premiere FCP7 XML 导入/导出',
  version: '1.0.0',
  license: 'Apache-2.0',
  permissions: ['timeline:write', 'typography:write', 'export:fs', 'import:file'],

  panels: [
    {
      id: 'relink-panel',
      name: 'Premiere 素材重连',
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
      desc: '按文件名将 Premiere 占位片段与音频恢复为当前素材池中的媒体。',
      params: [],
      run: (api) => relinkPending(api),
    },
  ],

  exporters: [
    {
      id: 'export-fcp7-xml',
      name: 'Premiere FCP7 XML (.xml)',
      desc: '导出可由 Premiere Pro 与 After Effects 导入的 FCP7 XML；ZIP/目录模式可打包素材与烘焙静帧。',
      extensions: ['.xml'],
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
                : `${proc} 个生成式/3D 片段无法直译，导出时仅保留片段时间窗`,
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
        const bytes = new TextEncoder().encode(serializeFcp7Xml(snap, { mediaMap, bakedMap, effectOverlaysMap }));
        const mainPath = `${stem}.xml`;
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
      id: 'import-fcp7-xml',
      name: 'Premiere FCP7 XML (.xml)',
      desc: '导入 FCP7 XML 序列并保留基础运动、不透明度关键帧、转场与标记。',
      extensions: ['.xml'],
      targetProject: true,
      params: [],
      async run(api, file) {
        return importParsed(api, parseFcp7Xml(await file.text()), 'FCP7 XML');
      },
    },
    {
      id: 'import-prproj',
      name: 'Premiere Pro (.prproj, 尽力解析)',
      desc: '解压 gzip 后的 .prproj 尽力提取序列与媒体引用（私有内部结构不保证完整）。',
      extensions: ['.prproj'],
      targetProject: true,
      params: [],
      async run(api, file) {
        return importParsed(api, await parsePrprojBestEffort(file), 'prproj');
      },
    },
  ],
};
