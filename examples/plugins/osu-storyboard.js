/**
 * example-osu-storyboard — osu! 谱面时间轴导入（.osu）与故事版导出（.osb）示例插件（API v5）。
 *
 * 零依赖单文件 ESM，纯编译层（parseOsuBeatmap / planOsb / emitOsb / buildWhitePixelPng /
 * sampleCurveToOsb / relinkPending）可直接脱离 DOM 单测。
 *
 * - 导入（.osu，targetProject: true）：解析元数据、红线 BPM、绿线 Kiai、Break、书签、背景与音频，
 *   写入工程节奏网格、节拍标记与分段，未匹配素材记入插件状态供一键重连。
 * - 导出（.osb，file / zip / directory）：两阶段编译，支持 image / solid（1×1 白像素）/
 *   text & subtitle（光栅化去重）/ AudioClip（Sample）/ 曲线与调制器自适应采样，
 *   以及可选的 algo / three / layout / video / EffectClip 序列帧 Animation 烘焙。
 */

const RELINK_STATE_KEY = 'pendingRelinks';
const MISSING_COLOR = '#2d3748';
const PIXEL_REL_PATH = 'sb/pixel.png';
const UNSUPPORTED_BLENDS = new Set([
  'multiply', 'screen', 'overlay', 'difference', 'exclusion', 'subtract',
]);

/* ----------------------------------------------------------- 基础工具 */

function baseName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^"(.*)"$/, '$1');
  const parts = cleaned.split(/[\\/]/);
  return (parts[parts.length - 1] || '').trim();
}

function normKey(name) {
  return baseName(name).toLowerCase();
}

function safeFileStem(name) {
  const s = String(name || 'storyboard').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return s || 'storyboard';
}

function safeAssetName(name, fallback = 'asset.png') {
  const b = baseName(name);
  const cleaned = (b || fallback).replace(/[\\/:*?"<>|]+/g, '_').trim();
  return cleaned || fallback;
}

function fmtNum(v, digits = 3) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  const r = Number(n.toFixed(digits));
  return Object.is(r, -0) ? '0' : String(r);
}

function fmtMs(tSec, offsetMs = 0) {
  return Math.round((Number(tSec) || 0) * 1000) + Math.round(Number(offsetMs) || 0);
}

const DEFAULT_THEME_SLOTS = {
  lt1: '#ffffff',
  dk1: '#000000',
  lt2: '#e7e6e6',
  dk2: '#44546a',
  accent1: '#4472c4',
  accent2: '#ed7d31',
  accent3: '#a5a5a5',
  accent4: '#ffc000',
  accent5: '#5b9bd5',
  accent6: '#70ad47',
};

const THEME_ROLE_SLOTS = {
  bg: 'lt1',
  ink: 'dk1',
  text: 'dk2',
  accent: 'accent1',
  muted: 'lt2',
};

function resolveThemeColorToken(raw, docTheme) {
  if (typeof raw !== 'string') return '#ffffff';
  const s = raw.trim();
  if (!s.startsWith('@')) return s;
  const body = s.slice(1);
  const dotIdx = body.indexOf('.');
  const rawSlot = (dotIdx >= 0 ? body.slice(0, dotIdx) : body).toLowerCase();
  const shade = dotIdx >= 0 ? body.slice(dotIdx + 1).toLowerCase() : '';
  const slot = THEME_ROLE_SLOTS[rawSlot] || rawSlot;
  const palette = docTheme?.colors && typeof docTheme.colors === 'object' ? docTheme.colors : DEFAULT_THEME_SLOTS;
  const baseHex = palette[slot] || DEFAULT_THEME_SLOTS[slot];
  if (!baseHex) return s;
  const rgb = parseHexRgb(baseHex);
  if (!shade) return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const shadeMix = {
    l95: 0.95, l90: 0.9, l80: 0.8, l60: 0.6, l50: 0.5, l40: 0.4, l25: 0.25, l15: 0.15,
    d10: -0.1, d15: -0.15, d25: -0.25, d35: -0.35, d50: -0.5, d75: -0.75, d90: -0.9,
  };
  const amt = shadeMix[shade];
  if (amt === undefined) return baseHex;
  const out = rgb.map((c) => {
    if (amt >= 0) return Math.round(c + (255 - c) * amt);
    return Math.round(c * (1 + amt));
  }).map((v) => Math.max(0, Math.min(255, v)));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function isStaticAlgoClip(clip) {
  if (!clip || clip.kind !== 'source' || clip.source?.type !== 'algo') return false;
  if (clip.source.generator !== 'gradient') return false;
  const speed = Number(clip.source.params?.speed ?? 0);
  if (Number.isFinite(speed) && Math.abs(speed) > 1e-6) return false;
  if (clip.curves && Object.values(clip.curves).some((cv) => cv && Array.isArray(cv.keys) && cv.keys.length > 1)) {
    return false;
  }
  if (clip.mods && Object.keys(clip.mods).length > 0) return false;
  return true;
}

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return [255, 255, 255];
  const s = hex.trim().replace(/^#/, '');
  if (s.length === 3) {
    return [
      parseInt(s[0] + s[0], 16) || 0,
      parseInt(s[1] + s[1], 16) || 0,
      parseInt(s[2] + s[2], 16) || 0,
    ];
  }
  if (s.length >= 6) {
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
    ];
  }
  return [255, 255, 255];
}

function fnv1aHex(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function parseSizeOption(raw) {
  const m = /^(\d+)x(\d+)$/.exec(String(raw || '480x270'));
  if (!m) return { w: 480, h: 270 };
  return { w: Math.max(16, Number(m[1])), h: Math.max(16, Number(m[2])) };
}

function playfieldSpec(mode) {
  if (mode === 'standard') {
    return { mode: 'standard', xMin: 0, width: 640, height: 480 };
  }
  return { mode: 'widescreen', xMin: -107, width: 854, height: 480 };
}

function uvToOsu(x, y, pf) {
  return {
    x: pf.xMin + (Number.isFinite(x) ? x : 0.5) * pf.width,
    y: (1 - (Number.isFinite(y) ? y : 0.5)) * pf.height,
  };
}

function drawSizeForFit(fit, frameW, frameH, srcW, srcH, sx = 1, sy = 1) {
  const sw = srcW > 0 ? srcW : frameW;
  const sh = srcH > 0 ? srcH : frameH;
  const asx = Math.abs(Number.isFinite(sx) ? sx : 1);
  const asy = Math.abs(Number.isFinite(sy) ? sy : 1);
  if (fit === 'stretch') {
    return { w: frameW * asx, h: frameH * asy, scaleX: (frameW / sw) * asx, scaleY: (frameH / sh) * asy };
  }
  const baseScale = fit === 'cover'
    ? Math.max(frameW / sw, frameH / sh)
    : Math.min(frameW / sw, frameH / sh);
  return {
    w: sw * baseScale * asx,
    h: sh * baseScale * asy,
    scaleX: baseScale * asx,
    scaleY: baseScale * asy,
  };
}

function layerForVisualTrack(index, total, name = '') {
  const lower = String(name || '').toLowerCase();
  if (lower.includes('overlay')) return 'Overlay';
  if (lower.includes('foreground') || lower === 'fg') return 'Foreground';
  if (lower.includes('background') || lower === 'bg') return 'Background';
  if (total <= 1) return 'Background';
  if (total === 2) return index === 0 ? 'Background' : 'Foreground';
  if (index === 0) return 'Background';
  if (index === total - 1) return 'Overlay';
  return 'Foreground';
}

function normRelPath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').toLowerCase();
}

function normStem(raw) {
  const b = normKey(raw);
  const dot = b.lastIndexOf('.');
  return dot > 0 ? b.slice(0, dot) : b;
}

function indexAssetsByBase(api) {
  const map = new Map();
  for (const asset of api.assets.list()) {
    const key = normKey(asset.name);
    if (key && !map.has(key)) map.set(key, asset);
  }
  return map;
}

function spriteTintHex(sp) {
  const cCmds = (sp?.commands || []).filter((c) => c.type === 'C');
  if (cCmds.length === 0) return null;
  // 优先取持续时间最长的 C 段（若均为单点则取首条），避免瞬时黑场淡入把整段锁死成黑色
  let best = cCmds[0];
  let bestDur = Math.max(0, (best.endTime ?? 0) - (best.startTime ?? 0));
  for (let i = 1; i < cCmds.length; i++) {
    const dur = Math.max(0, (cCmds[i].endTime ?? 0) - (cCmds[i].startTime ?? 0));
    if (dur > bestDur) {
      best = cCmds[i];
      bestDur = dur;
    }
  }
  const vals = best.endVals || best.startVals || [255, 255, 255];
  const r = Math.max(0, Math.min(255, Math.round(vals[0] ?? 255)));
  const g = Math.max(0, Math.min(255, Math.round(vals[1] ?? 255)));
  const b = Math.max(0, Math.min(255, Math.round(vals[2] ?? 255)));
  if (r >= 254 && g >= 254 && b >= 254) return null;
  return rgbToHex(r, g, b);
}

async function tintImageBytes(rawBytes, hexColor) {
  if (typeof createImageBitmap !== 'function') return null;
  const [r, g, b] = parseHexRgb(hexColor);
  let bmp = null;
  try {
    bmp = await createImageBitmap(new Blob([rawBytes]));
    const w = bmp.width;
    const h = bmp.height;
    if (!w || !h || (w <= 2 && h <= 2)) return null;
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(w, h)
      : (typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null);
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const mr = r / 255;
    const mg = g / 255;
    const mb = b / 255;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.round(d[i] * mr);
      d[i + 1] = Math.round(d[i + 1] * mg);
      d[i + 2] = Math.round(d[i + 2] * mb);
    }
    ctx.putImageData(img, 0, 0);
    if (typeof canvas.convertToBlob === 'function') {
      return await canvas.convertToBlob({ type: 'image/png' });
    }
    if (typeof canvas.toBlob === 'function') {
      return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    }
    return null;
  } catch {
    return null;
  } finally {
    if (bmp && typeof bmp.close === 'function') bmp.close();
  }
}

function createAssetMatcher(api, aliasMap) {
  const byId = new Map();
  const byPath = new Map();
  const byBase = new Map();
  const byStemCount = new Map();
  const byStem = new Map();
  for (const asset of api.assets.list()) {
    byId.set(asset.id, asset);
    const rp = normRelPath(asset.name);
    if (rp && !byPath.has(rp)) byPath.set(rp, asset);
    const bk = normKey(asset.name);
    if (bk && !byBase.has(bk)) byBase.set(bk, asset);
    const sk = normStem(asset.name);
    if (sk) {
      byStemCount.set(sk, (byStemCount.get(sk) || 0) + 1);
      if (!byStem.has(sk)) byStem.set(sk, asset);
    }
  }
  return {
    byId,
    find(refPath, tintHex = null) {
      if (!refPath) return null;
      const rp = normRelPath(refPath);
      const bk = normKey(refPath);
      const sk = normStem(refPath);
      if (aliasMap && tintHex) {
        const suffix = `#tint=${tintHex}`;
        const hitTint = aliasMap.get(rp + suffix) || aliasMap.get(bk + suffix) || aliasMap.get(sk + suffix);
        if (hitTint) return byId.get(hitTint.id) || hitTint;
      }
      if (aliasMap) {
        const hit = aliasMap.get(rp) || aliasMap.get(bk) || aliasMap.get(sk);
        if (hit) return byId.get(hit.id) || hit;
      }
      if (rp && byPath.has(rp)) return byPath.get(rp);
      if (bk && byBase.has(bk)) return byBase.get(bk);
      if (sk && byStemCount.get(sk) === 1) return byStem.get(sk);
      return null;
    },
  };
}

function isBakedClipType(clip) {
  if (clip.kind === 'effect') return true;
  if (clip.kind !== 'source') return false;
  const t = clip.source?.type;
  return t === 'algo' || t === 'three' || t === 'layout' || t === 'video';
}

function gainDbToOsuVolume(gainDb) {
  const db = Number.isFinite(gainDb) ? gainDb : 0;
  const linear = Math.pow(10, db / 20);
  return Math.max(0, Math.min(100, Math.round(linear * 100)));
}

/* ------------------------------------------------ 1×1 白色 PNG 生成 */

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
  const crc = crc32(out.subarray(4, 8 + data.length));
  writeU32BE(out, 8 + data.length, crc);
  return out;
}

/** 生成合法的 1×1 白色 RGBA PNG（stored deflate，无外部依赖）。 */
export function buildWhitePixelPng() {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, 1);
  writeU32BE(ihdr, 4, 1);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // 过滤字节 0 + RGBA (255,255,255,255)
  const raw = new Uint8Array([0, 255, 255, 255, 255]);
  const adler = adler32(raw);
  // zlib header (0x78 0x01) + stored deflate block (5 bytes) + adler32 (4 bytes)
  const idat = new Uint8Array(2 + 1 + 4 + raw.length + 4);
  idat[0] = 0x78;
  idat[1] = 0x01;
  idat[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
  idat[3] = raw.length & 0xff;
  idat[4] = (raw.length >>> 8) & 0xff;
  idat[5] = (~raw.length) & 0xff;
  idat[6] = ((~raw.length) >>> 8) & 0xff;
  idat.set(raw, 7);
  writeU32BE(idat, 7 + raw.length, adler);

  const cIhdr = pngChunk('IHDR', ihdr);
  const cIdat = pngChunk('IDAT', idat);
  const cIend = pngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let pos = 0;
  out.set(sig, pos); pos += sig.length;
  out.set(cIhdr, pos); pos += cIhdr.length;
  out.set(cIdat, pos); pos += cIdat.length;
  out.set(cIend, pos);
  return out;
}

/* ----------------------------------------------------- .osu 谱面解析 */

export function parseOsuBeatmap(text) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = cleaned.split('\n');
  const result = {
    general: {
      audioFilename: '',
      audioLeadInMs: 0,
      previewTimeMs: -1,
    },
    metadata: {
      title: '',
      titleUnicode: '',
      artist: '',
      artistUnicode: '',
      creator: '',
      version: '',
    },
    bookmarksMs: [],
    background: null,
    breaks: [],
    timingPoints: [],
    uninheritedTimingPoints: [],
    kiaiRanges: [],
    hitObjects: [],
    primaryBeatGrid: { bpm: 120, offset: 0, beatsPerBar: 4 },
    durationSec: 60,
  };

  let section = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    const secMatch = /^\[([A-Za-z]+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1];
      continue;
    }

    if (section === 'General') {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k === 'AudioFilename') result.general.audioFilename = v;
      else if (k === 'AudioLeadIn') result.general.audioLeadInMs = Number(v) || 0;
      else if (k === 'PreviewTime') result.general.previewTimeMs = Number.isFinite(Number(v)) ? Number(v) : -1;
    } else if (section === 'Editor') {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k === 'Bookmarks' && v) {
        result.bookmarksMs = v
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n >= 0);
      }
    } else if (section === 'Metadata') {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k === 'Title') result.metadata.title = v;
      else if (k === 'TitleUnicode') result.metadata.titleUnicode = v;
      else if (k === 'Artist') result.metadata.artist = v;
      else if (k === 'ArtistUnicode') result.metadata.artistUnicode = v;
      else if (k === 'Creator') result.metadata.creator = v;
      else if (k === 'Version') result.metadata.version = v;
    } else if (section === 'Events') {
      const parts = line.split(',').map((p) => p.trim());
      if (parts[0] === '0' && parts.length >= 3) {
        const bgName = parts[2].replace(/^"(.*)"$/, '$1');
        if (bgName && !result.background) result.background = bgName;
      } else if ((parts[0] === '2' || parts[0] === 'Break') && parts.length >= 3) {
        const startMs = Number(parts[1]);
        const endMs = Number(parts[2]);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          result.breaks.push({ startMs, endMs });
        }
      }
    } else if (section === 'TimingPoints') {
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 2) continue;
      const timeMs = Number(parts[0]);
      const beatLength = Number(parts[1]);
      const meter = Math.max(1, Math.round(Number(parts[2]) || 4));
      const uninherited = parts.length >= 7 ? Number(parts[6]) === 1 : beatLength > 0;
      const effects = parts.length >= 8 ? (Number(parts[7]) || 0) : 0;
      if (!Number.isFinite(timeMs) || !Number.isFinite(beatLength)) continue;
      const tp = {
        timeMs,
        beatLength,
        meter,
        uninherited,
        effects,
        kiai: (effects & 1) !== 0,
        bpm: uninherited && beatLength > 0 ? 60000 / beatLength : null,
      };
      result.timingPoints.push(tp);
      if (uninherited && beatLength > 0) result.uninheritedTimingPoints.push(tp);
    } else if (section === 'HitObjects') {
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 4) continue;
      const x = Number(parts[0]);
      const y = Number(parts[1]);
      const timeMs = Number(parts[2]);
      const type = Number(parts[3]) || 0;
      if (!Number.isFinite(timeMs)) continue;
      result.hitObjects.push({
        x: Number.isFinite(x) ? x : 0,
        y: Number.isFinite(y) ? y : 0,
        timeMs,
        type,
        newCombo: (type & 4) !== 0,
      });
    }
  }

  result.timingPoints.sort((a, b) => a.timeMs - b.timeMs);
  result.uninheritedTimingPoints.sort((a, b) => a.timeMs - b.timeMs);
  result.hitObjects.sort((a, b) => a.timeMs - b.timeMs);

  // Kiai 状态区间提取
  let kiaiStart = null;
  for (const tp of result.timingPoints) {
    if (tp.kiai && kiaiStart === null) {
      kiaiStart = tp.timeMs;
    } else if (!tp.kiai && kiaiStart !== null) {
      if (tp.timeMs > kiaiStart) result.kiaiRanges.push({ startMs: kiaiStart, endMs: tp.timeMs });
      kiaiStart = null;
    }
  }
  if (kiaiStart !== null) {
    const lastHit = result.hitObjects.length ? result.hitObjects[result.hitObjects.length - 1].timeMs : kiaiStart;
    result.kiaiRanges.push({ startMs: kiaiStart, endMs: Math.max(kiaiStart, lastHit) });
  }

  // 估算工程时长
  let maxMs = 10000;
  for (const b of result.bookmarksMs) if (b > maxMs) maxMs = b;
  for (const br of result.breaks) if (br.endMs > maxMs) maxMs = br.endMs;
  for (const tp of result.timingPoints) if (tp.timeMs > maxMs) maxMs = tp.timeMs;
  for (const h of result.hitObjects) if (h.timeMs > maxMs) maxMs = h.timeMs;
  result.durationSec = Math.max(1, Math.ceil((maxMs + 2000) / 1000));

  // 主 BPM：优先按红线持续时长选取常规区间（5 < bpm < 1000）内占比最长的一条，避免 1 BPM 等特效红线干扰
  if (result.uninheritedTimingPoints.length > 0) {
    const reds = result.uninheritedTimingPoints;
    const candidates = reds.map((tp, idx) => {
      const nextMs = idx + 1 < reds.length ? reds[idx + 1].timeMs : maxMs;
      return { tp, durMs: Math.max(0, nextMs - tp.timeMs) };
    });
    const normal = candidates.filter((c) => c.tp.bpm > 5 && c.tp.bpm < 1000);
    const pool = normal.length > 0 ? normal : candidates;
    let best = pool[0];
    for (const c of pool) {
      if (c.durMs > best.durMs) best = c;
    }
    result.primaryBeatGrid = {
      bpm: Math.max(1, Math.round(best.tp.bpm * 1000) / 1000),
      offset: Math.round(best.tp.timeMs) / 1000,
      beatsPerBar: best.tp.meter || 4,
    };
  }

  return result;
}

function collectBeatMarksSec(parsed, source) {
  const msList = [];
  if (source === 'bookmarks-timing') {
    for (const ms of parsed.bookmarksMs) msList.push(ms);
    for (const tp of parsed.uninheritedTimingPoints) msList.push(tp.timeMs);
  } else if (source === 'new-combos') {
    for (const h of parsed.hitObjects) if (h.newCombo) msList.push(h.timeMs);
  } else if (source === 'all-hits') {
    for (const h of parsed.hitObjects) msList.push(h.timeMs);
  } else if (source === 'none') {
    return [];
  }
  const secs = msList
    .filter((ms) => Number.isFinite(ms) && ms >= 0)
    .map((ms) => Math.round(ms) / 1000)
    .sort((a, b) => a - b);
  const dedup = [];
  for (const s of secs) {
    if (dedup.length === 0 || Math.abs(s - dedup[dedup.length - 1]) > 0.001) {
      dedup.push(s);
    }
  }
  return dedup;
}

async function importOsuIntoProject(api, parsed, args = {}) {
  const beatMarksSource = typeof args.beatMarksSource === 'string' ? args.beatMarksSource : 'bookmarks-timing';
  const importKiai = args.importKiaiSections === undefined ? true : Boolean(args.importKiaiSections);
  const bindMedia = args.bindAudioAndBg === undefined ? true : Boolean(args.bindAudioAndBg);

  const title = parsed.metadata.titleUnicode || parsed.metadata.title || 'osu! Beatmap';
  const artist = parsed.metadata.artistUnicode || parsed.metadata.artist || '';
  const projectName = artist ? `${artist} - ${title}` : title;

  const matcher = createAssetMatcher(api, args.assetAliases);
  const skipBg = Boolean(args.skipBackground);
  const prevPending = api.state.get(RELINK_STATE_KEY);
  const pending = Array.isArray(prevPending) ? [...prevPending] : [];
  let audioBound = false;
  let bgBound = false;
  let missingCount = 0;

  const beatMarks = collectBeatMarksSec(parsed, beatMarksSource);

  await api.transaction('Import osu! beatmap', async () => {
    await api.timeline.command('set_project', {
      name: projectName,
      duration: parsed.durationSec,
      beatGrid: parsed.primaryBeatGrid,
    });

    await api.timeline.command('set_beat_marks', { marks: beatMarks });

    // 分段：二次红线变速 / Kiai / Break，按时间升序去重
    const sectionItems = [];
    for (let i = 1; i < parsed.uninheritedTimingPoints.length; i++) {
      const tp = parsed.uninheritedTimingPoints[i];
      if (tp.timeMs >= 0 && tp.bpm) {
        sectionItems.push({ start: tp.timeMs / 1000, name: `BPM ${Math.round(tp.bpm * 10) / 10}` });
      }
    }
    if (importKiai) {
      parsed.kiaiRanges.forEach((kr, idx) => {
        if (kr.startMs >= 0) {
          sectionItems.push({
            start: kr.startMs / 1000,
            name: parsed.kiaiRanges.length > 1 ? `Kiai ${idx + 1}` : 'Kiai',
          });
        }
      });
    }
    parsed.breaks.forEach((br, idx) => {
      if (br.startMs >= 0) {
        sectionItems.push({
          start: br.startMs / 1000,
          name: parsed.breaks.length > 1 ? `Break ${idx + 1}` : 'Break',
        });
      }
    });
    sectionItems.sort((a, b) => a.start - b.start);
    const seenStarts = new Set();
    for (const sec of sectionItems) {
      const key = Math.round(sec.start * 100);
      if (seenStarts.has(key)) continue;
      seenStarts.add(key);
      await api.timeline.command('edit_sections', {
        op: 'add',
        start: Math.max(0, sec.start),
        name: sec.name,
      });
    }

    if (bindMedia && !skipBg && parsed.background) {
      const trRes = await api.timeline.command('add_track', { kind: 'visual', name: 'Background' });
      const bgTrackId = trRes.trackId;
      const matchedBg = matcher.find(parsed.background);
      if (matchedBg && matchedBg.kind === 'image') {
        await api.timeline.command('add_clip', {
          trackId: bgTrackId,
          kind: 'image',
          start: 0,
          end: parsed.durationSec,
          assetId: matchedBg.id,
          label: baseName(parsed.background),
          fit: 'cover',
        });
        bgBound = true;
      } else {
        const res = await api.timeline.command('add_clip', {
          trackId: bgTrackId,
          kind: 'solid',
          start: 0,
          end: parsed.durationSec,
          color: MISSING_COLOR,
          label: `[缺失] ${baseName(parsed.background)}`,
          fit: 'cover',
        });
        pending.push({
          type: 'visual',
          clipId: res.clipId,
          trackId: bgTrackId,
          start: 0,
          end: parsed.durationSec,
          refName: baseName(parsed.background),
          label: baseName(parsed.background),
        });
        missingCount++;
      }
    }

    if (bindMedia && parsed.general.audioFilename) {
      const audioName = baseName(parsed.general.audioFilename);
      const matchedAudio = matcher.find(parsed.general.audioFilename);
      if (matchedAudio && (matchedAudio.kind === 'audio' || (matchedAudio.kind === 'video' && matchedAudio.hasAudio !== false))) {
        const trRes = await api.timeline.command('add_track', { kind: 'audio', name: 'Audio' });
        await api.timeline.command('add_clip', {
          trackId: trRes.trackId,
          kind: 'audio',
          start: 0,
          end: parsed.durationSec,
          assetId: matchedAudio.id,
          srcIn: 0,
          label: audioName,
        });
        audioBound = true;
      } else {
        pending.push({
          type: 'audio',
          trackId: null,
          start: 0,
          end: parsed.durationSec,
          refName: audioName,
          label: audioName,
        });
        missingCount++;
      }
    }
  });

  api.state.set(RELINK_STATE_KEY, pending);
  return {
    projectName,
    bpm: parsed.primaryBeatGrid.bpm,
    offsetSec: parsed.primaryBeatGrid.offset,
    beatMarks: beatMarks.length,
    kiaiSections: importKiai ? parsed.kiaiRanges.length : 0,
    breaks: parsed.breaks.length,
    audioBound,
    bgBound,
    missing: missingCount,
  };
}

/* ----------------------------------------------------- .osb 故事版解析 */

const OSB_LAYER_BY_INDEX = ['Background', 'Fail', 'Pass', 'Foreground', 'Overlay'];
const OSB_LAYER_MAP = {
  '0': 'Background',
  background: 'Background',
  '1': 'Fail',
  fail: 'Fail',
  '2': 'Pass',
  pass: 'Pass',
  '3': 'Foreground',
  foreground: 'Foreground',
  '4': 'Overlay',
  overlay: 'Overlay',
};
const OSB_ORIGIN_MAP = {
  '0': 'TopLeft',
  topleft: 'TopLeft',
  '1': 'TopCentre',
  topcentre: 'TopCentre',
  '2': 'TopRight',
  topright: 'TopRight',
  '3': 'CentreLeft',
  centreleft: 'CentreLeft',
  '4': 'Centre',
  centre: 'Centre',
  '5': 'CentreRight',
  centreright: 'CentreRight',
  '6': 'BottomLeft',
  bottomleft: 'BottomLeft',
  '7': 'BottomCentre',
  bottomcentre: 'BottomCentre',
  '8': 'BottomRight',
  bottomright: 'BottomRight',
  '9': 'Custom',
  custom: 'Custom',
};

function stripQuotes(s) {
  return String(s || '').trim().replace(/^"(.*)"$/, '$1');
}

function normalizeOsbLayer(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return OSB_LAYER_MAP[key] || 'Foreground';
}

function normalizeOsbOrigin(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return OSB_ORIGIN_MAP[key] || 'Centre';
}

function countIndent(line) {
  let n = 0;
  while (n < line.length && (line[n] === ' ' || line[n] === '_')) n++;
  return n;
}

function applyOsbVariables(line, sortedVarEntries) {
  if (!sortedVarEntries.length || line.indexOf('$') === -1) return line;
  let out = line;
  for (const [k, v] of sortedVarEntries) {
    if (out.includes(k)) out = out.split(k).join(v);
  }
  return out;
}

function parseOsbCommandLine(trimmed) {
  const parts = trimmed.split(',').map((p) => p.trim());
  if (parts.length < 2) return null;
  const type = parts[0];

  if (type === 'L') {
    const startTime = Number(parts[1]);
    const loopCount = Number(parts[2]);
    if (!Number.isFinite(startTime) || !Number.isFinite(loopCount)) return null;
    // 对齐 osu!lazer LegacyStoryboardDecoder：L,t,0 仍至少执行 1 次
    return { type: 'L', startTime, loopCount: Math.max(1, Math.floor(loopCount)) };
  }
  if (type === 'T') {
    const triggerType = parts[1] || '';
    const startTime = Number(parts[2]);
    const endTime = parts[3] === '' || parts[3] === undefined ? startTime : Number(parts[3]);
    return {
      type: 'T',
      triggerType,
      startTime: Number.isFinite(startTime) ? startTime : 0,
      endTime: Number.isFinite(endTime) ? endTime : 0,
    };
  }

  if (!['F', 'M', 'MX', 'MY', 'S', 'V', 'R', 'C', 'P'].includes(type)) return null;
  if (parts.length < 5) return null;
  const easing = Math.max(0, Math.round(Number(parts[1]) || 0));
  const startTime = Number(parts[2]);
  if (!Number.isFinite(startTime)) return null;
  const rawEndTime = parts[3] === '' || parts[3] === undefined ? startTime : Number(parts[3]);
  if (!Number.isFinite(rawEndTime)) return null;
  // 对齐 osu!lazer：旧谱面常见 endTime 写 0 表示与 startTime 相同，不得出现负时长
  const endTime = Math.max(startTime, rawEndTime);
  const args = parts.slice(4);

  if (type === 'P') {
    const param = String(args[0] || '').toUpperCase();
    if (!['H', 'V', 'A'].includes(param)) return null;
    return [{ type, easing, startTime, endTime, param }];
  }

  const nums = args.map((x) => (x === '' ? NaN : Number(x)));
  const stride = type === 'C' ? 3 : (type === 'M' || type === 'V') ? 2 : 1;
  const validNums = nums.filter((n) => Number.isFinite(n));
  if (validNums.length < stride) return null;

  const readVec = (offset) => validNums.slice(offset, offset + stride);
  if (validNums.length === stride) {
    const v0 = readVec(0);
    return [{ type, easing, startTime, endTime, startVals: v0, endVals: v0 }];
  }
  const out = [];
  const segDur = endTime - startTime;
  const segCount = Math.floor(validNums.length / stride) - 1;
  for (let i = 0; i < segCount; i++) {
    const v0 = readVec(i * stride);
    const v1 = readVec((i + 1) * stride);
    out.push({
      type,
      easing,
      startTime: startTime + i * segDur,
      endTime: startTime + (i + 1) * segDur,
      startVals: v0,
      endVals: v1,
    });
  }
  return out;
}

function firstAnimFramePath(rawPath) {
  const cleaned = stripQuotes(rawPath).replace(/\\/g, '/');
  const dot = cleaned.lastIndexOf('.');
  const slash = cleaned.lastIndexOf('/');
  if (dot > slash) {
    return `${cleaned.slice(0, dot)}0${cleaned.slice(dot)}`;
  }
  return `${cleaned}0`;
}

/**
 * 解析标准 `.osb` 或 `.osu` 内嵌的 `[Variables]` 与 `[Events]` 故事版。
 */
export function parseOsb(text) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = cleaned.split('\n');
  const variables = new Map();
  const sprites = [];
  const samples = [];
  const warnings = [];
  let loopExpandedCount = 0;
  let triggerSkippedCount = 0;

  // 第一遍：收集 [Variables]
  let section = '';
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (!t || t.startsWith('//')) continue;
    const secMatch = /^\[([A-Za-z]+)\]$/.exec(t);
    if (secMatch) {
      section = secMatch[1];
      continue;
    }
    if (section === 'Variables') {
      const eq = t.indexOf('=');
      if (eq > 0 && t.startsWith('$')) {
        const key = t.slice(0, eq).trim();
        const val = t.slice(eq + 1).trim();
        if (key) variables.set(key, val);
      }
    }
  }
  // 有界多轮展开变量互引（如 $s=$sb/extra）
  for (let pass = 0; pass < 4; pass++) {
    const entries = [...variables.entries()].sort((a, b) => b[0].length - a[0].length);
    let changed = false;
    for (const [k, v] of entries) {
      let next = v;
      for (const [ok, ov] of entries) {
        if (ok !== k && next.includes(ok)) next = next.split(ok).join(ov);
      }
      if (next !== v) {
        variables.set(k, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const sortedVarEntries = [...variables.entries()].sort((a, b) => b[0].length - a[0].length);

  // 第二遍：解析 [Events]
  section = '';
  let current = null;
  let activeLoop = null;
  let activeTrigger = null;

  const flushLoop = () => {
    if (!activeLoop || !current) {
      activeLoop = null;
      return;
    }
    const { startTime, loopCount, children } = activeLoop;
    activeLoop = null;
    if (children.length === 0 || loopCount <= 0) return;
    let loopDur = 0;
    for (const ch of children) {
      if (ch.endTime > loopDur) loopDur = ch.endTime;
    }
    const capped = Math.min(loopCount, 200);
    if (loopCount > 200) {
      warnings.push({
        code: 'loop-capped',
        message: `循环次数 ${loopCount} 超出上限 200，已截断。`,
      });
    }
    for (let i = 0; i < capped; i++) {
      const shift = startTime + i * loopDur;
      for (const ch of children) {
        current.commands.push({
          ...ch,
          startTime: ch.startTime + shift,
          endTime: ch.endTime + shift,
        });
      }
    }
    loopExpandedCount++;
  };

  const finalizeCurrent = () => {
    flushLoop();
    activeTrigger = null;
    if (!current) return;
    let minStart = Infinity;
    let maxEnd = -Infinity;
    for (const cmd of current.commands) {
      if (cmd.startTime < minStart) minStart = cmd.startTime;
      if (cmd.endTime > maxEnd) maxEnd = cmd.endTime;
    }
    if (Number.isFinite(minStart) && Number.isFinite(maxEnd)) {
      current.minStartMs = minStart;
      current.maxEndMs = maxEnd;
    } else {
      current.minStartMs = null;
      current.maxEndMs = null;
      warnings.push({
        code: 'sprite-no-commands',
        message: `Sprite "${current.path}" 无有效指令，已跳过。`,
      });
    }
    sprites.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    if (!rawLine || /^\s*$/.test(rawLine) || /^\s*\/\//.test(rawLine)) continue;
    const trimmedRaw = rawLine.trim();
    const secMatch = /^\[([A-Za-z]+)\]$/.exec(trimmedRaw);
    if (secMatch) {
      finalizeCurrent();
      section = secMatch[1];
      continue;
    }
    if (section !== 'Events') continue;

    const line = applyOsbVariables(rawLine, sortedVarEntries);
    const indent = countIndent(line);
    const trimmed = line.slice(indent).trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    if (indent === 0) {
      finalizeCurrent();
      const parts = trimmed.split(',').map((p) => p.trim());
      const head = parts[0];
      if ((head === 'Sprite' || head === '4') && parts.length >= 6) {
        current = {
          kind: 'sprite',
          layer: normalizeOsbLayer(parts[1]),
          origin: normalizeOsbOrigin(parts[2]),
          path: stripQuotes(parts[3]).replace(/\\/g, '/'),
          x: Number.isFinite(Number(parts[4])) ? Number(parts[4]) : 320,
          y: Number.isFinite(Number(parts[5])) ? Number(parts[5]) : 240,
          commands: [],
          minStartMs: null,
          maxEndMs: null,
        };
      } else if ((head === 'Animation' || head === '6') && parts.length >= 8) {
        const animPath = stripQuotes(parts[3]).replace(/\\/g, '/');
        current = {
          kind: 'animation',
          layer: normalizeOsbLayer(parts[1]),
          origin: normalizeOsbOrigin(parts[2]),
          path: animPath,
          firstFramePath: firstAnimFramePath(animPath),
          x: Number.isFinite(Number(parts[4])) ? Number(parts[4]) : 320,
          y: Number.isFinite(Number(parts[5])) ? Number(parts[5]) : 240,
          frameCount: Math.max(1, Math.round(Number(parts[6]) || 1)),
          frameDelay: Math.max(1, Number(parts[7]) || 100),
          loopType: parts[8] || 'LoopForever',
          commands: [],
          minStartMs: null,
          maxEndMs: null,
        };
      } else if ((head === 'Sample' || head === '5') && parts.length >= 4) {
        const timeMs = Number(parts[1]);
        if (Number.isFinite(timeMs)) {
          samples.push({
            timeMs,
            layer: Number(parts[2]) || 0,
            path: stripQuotes(parts[3]).replace(/\\/g, '/'),
            volume: parts[4] !== undefined && Number.isFinite(Number(parts[4])) ? Number(parts[4]) : 100,
          });
        }
      }
      continue;
    }

    if (!current) continue;

    if (activeLoop && indent <= activeLoop.indent) {
      flushLoop();
    }
    if (activeTrigger && indent <= activeTrigger.indent) {
      activeTrigger = null;
    }
    if (activeTrigger && indent > activeTrigger.indent) {
      continue;
    }

    const parsed = parseOsbCommandLine(trimmed);
    if (!parsed) continue;
    if (!Array.isArray(parsed)) {
      if (parsed.type === 'L') {
        flushLoop();
        activeLoop = {
          indent,
          startTime: parsed.startTime,
          loopCount: parsed.loopCount,
          children: [],
        };
      } else if (parsed.type === 'T') {
        flushLoop();
        activeTrigger = { indent };
        triggerSkippedCount++;
        warnings.push({
          code: 'trigger-skipped',
          message: `跳过游戏触发器 T,${parsed.triggerType}（${current.path}）。`,
        });
      }
      continue;
    }

    if (activeLoop && indent > activeLoop.indent) {
      activeLoop.children.push(...parsed);
    } else {
      current.commands.push(...parsed);
    }
  }
  finalizeCurrent();

  const varsObj = {};
  for (const [k, v] of variables.entries()) varsObj[k] = v;
  const animCount = sprites.filter((s) => s.kind === 'animation').length;
  return {
    variables: varsObj,
    sprites,
    samples,
    warnings,
    stats: {
      spriteCount: sprites.length - animCount,
      animationCount: animCount,
      sampleCount: samples.length,
      loopExpandedCount,
      triggerSkippedCount,
    },
  };
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function buildMonotonicKeys(points, clipStartSec) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const indexed = points.map((p, idx) => ({
    t: Math.max(0, Number(p.tSec) - clipStartSec),
    v: Number(p.v),
    interp: p.interp === 'linear' ? 'linear' : p.interp === 'step' ? 'step' : 'smooth',
    idx,
  }));
  indexed.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.idx - b.idx));

  const out = [];
  for (const pt of indexed) {
    if (!Number.isFinite(pt.t) || !Number.isFinite(pt.v)) continue;
    const tRounded = Number(pt.t.toFixed(4));
    const vRounded = Number(pt.v.toFixed(5));
    const prev = out[out.length - 1];
    if (prev && tRounded <= prev.t + 1e-6) {
      if (Math.abs(vRounded - prev.v) < 1e-6) {
        prev.interp = pt.interp;
        continue;
      }
      out.push({ t: Number((prev.t + 0.001).toFixed(4)), v: vRounded, interp: pt.interp });
    } else {
      out.push({ t: tRounded, v: vRounded, interp: pt.interp });
    }
  }
  return out;
}

function hasVaryingValues(keys) {
  if (keys.length < 2) return false;
  const v0 = keys[0].v;
  return keys.some((k) => Math.abs(k.v - v0) > 1e-5);
}

function easingToInterp(easing) {
  return Number(easing) === 0 ? 'linear' : 'smooth';
}

const OSB_ORIGIN_ANCHOR = {
  TopLeft: [-0.5, -0.5],
  TopCentre: [0, -0.5],
  TopRight: [0.5, -0.5],
  CentreLeft: [-0.5, 0],
  Centre: [0, 0],
  CentreRight: [0.5, 0],
  BottomLeft: [-0.5, 0.5],
  BottomCentre: [0, 0.5],
  BottomRight: [0.5, 0.5],
  Custom: [0, 0],
};

function extractSpriteProps(sp, pf, offsetMs, matchedAsset) {
  const cmds = sp.commands || [];
  const startMs = sp.minStartMs;
  const endMs = sp.maxEndMs;
  const startSec = Math.max(0, (startMs - offsetMs) / 1000);
  const rawEndSec = Math.max(startSec, (endMs - offsetMs) / 1000);
  // 宿主 MIN_CLIP_LENGTH = 0.05s，加 0.06s 缓冲避免大时间戳下浮点相减略小于 0.05 被拒
  const endSec = Math.max(rawEndSec, startSec + 0.06);

  const isPixelRef = normKey(sp.path) === 'pixel.png';
  const isPixelAsset = Boolean(
    matchedAsset && matchedAsset.size?.w > 0 && matchedAsset.size?.h > 0 &&
    matchedAsset.size.w <= 2 && matchedAsset.size.h <= 2
  );
  const hasC = cmds.some((c) => c.type === 'C');
  const hasV = cmds.some((c) => c.type === 'V');
  const isSolid = (isPixelRef && !matchedAsset && (hasC || hasV)) || (isPixelAsset && (hasC || hasV));

  let blend = 'normal';
  let flipX = false;
  let flipY = false;
  for (const c of cmds) {
    if (c.type === 'P') {
      if (c.param === 'A') blend = 'add';
      else if (c.param === 'H') flipX = true;
      else if (c.param === 'V') flipY = true;
    }
  }

  let color = MISSING_COLOR;
  const firstC = cmds.find((c) => c.type === 'C');
  if (firstC) {
    color = rgbToHex(firstC.startVals[0], firstC.startVals[1], firstC.startVals[2]);
  } else if (isSolid) {
    color = '#ffffff';
  }

  // 计算基准缩放因子
  let scaleDivX = 1;
  let scaleDivY = 1;
  let fit = 'contain';
  if (isSolid) {
    fit = 'stretch';
    scaleDivX = pf.width / (matchedAsset?.size?.w || 1);
    scaleDivY = pf.height / (matchedAsset?.size?.h || 1);
  } else if (matchedAsset && matchedAsset.size?.w > 0 && matchedAsset.size?.h > 0) {
    fit = 'contain';
    const baseScale = Math.min(pf.width / matchedAsset.size.w, pf.height / matchedAsset.size.h);
    scaleDivX = baseScale > 0 ? baseScale : 1;
    scaleDivY = baseScale > 0 ? baseScale : 1;
  }

  const signX = flipX ? -1 : 1;
  const signY = flipY ? -1 : 1;

  // 对齐 osu!lazer DrawableStoryboardSprite：非 Centre 原点需按初始尺寸把锚点换算到中心坐标
  const [anchorX, anchorY] = OSB_ORIGIN_ANCHOR[sp.origin] || [0, 0];
  let originDxUv = 0;
  let originDyUv = 0;
  if (anchorX !== 0 || anchorY !== 0) {
    const imgW = isSolid ? (matchedAsset?.size?.w || 1) : (matchedAsset?.size?.w || 0);
    const imgH = isSolid ? (matchedAsset?.size?.h || 1) : (matchedAsset?.size?.h || 0);
    if (imgW > 0 && imgH > 0) {
      const firstScale = cmds.find((c) => c.type === 'S' || c.type === 'V');
      const initSxOsu = firstScale ? firstScale.startVals[0] : 1;
      const initSyOsu = firstScale ? (firstScale.type === 'V' ? firstScale.startVals[1] : firstScale.startVals[0]) : 1;
      originDxUv = (-anchorX * imgW * initSxOsu) / pf.width;
      // osu! Y 轴向下，Artmatic Y 轴向上
      originDyUv = (anchorY * imgH * initSyOsu) / pf.height;
    }
  }

  const fPts = [];
  const xPts = [];
  const yPts = [];
  const sxPts = [];
  const syPts = [];
  const rotPts = [];

  for (const c of cmds) {
    const t0 = Math.max(0, (c.startTime - offsetMs) / 1000);
    const t1 = Math.max(t0, (c.endTime - offsetMs) / 1000);
    const interp = easingToInterp(c.easing);
    if (c.type === 'F') {
      fPts.push({ tSec: t0, v: Math.max(0, Math.min(1, c.startVals[0])), interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6) {
        fPts.push({ tSec: t1, v: Math.max(0, Math.min(1, c.endVals[0])), interp: 'linear' });
      }
    } else if (c.type === 'M') {
      xPts.push({ tSec: t0, v: (c.startVals[0] - pf.xMin) / pf.width + originDxUv, interp });
      yPts.push({ tSec: t0, v: 1 - c.startVals[1] / pf.height + originDyUv, interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6 || Math.abs(c.endVals[1] - c.startVals[1]) > 1e-6) {
        xPts.push({ tSec: t1, v: (c.endVals[0] - pf.xMin) / pf.width + originDxUv, interp: 'linear' });
        yPts.push({ tSec: t1, v: 1 - c.endVals[1] / pf.height + originDyUv, interp: 'linear' });
      }
    } else if (c.type === 'MX') {
      xPts.push({ tSec: t0, v: (c.startVals[0] - pf.xMin) / pf.width + originDxUv, interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6) {
        xPts.push({ tSec: t1, v: (c.endVals[0] - pf.xMin) / pf.width + originDxUv, interp: 'linear' });
      }
    } else if (c.type === 'MY') {
      yPts.push({ tSec: t0, v: 1 - c.startVals[0] / pf.height + originDyUv, interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6) {
        yPts.push({ tSec: t1, v: 1 - c.endVals[0] / pf.height + originDyUv, interp: 'linear' });
      }
    } else if (c.type === 'S') {
      sxPts.push({ tSec: t0, v: signX * (c.startVals[0] / scaleDivX), interp });
      syPts.push({ tSec: t0, v: signY * (c.startVals[0] / scaleDivY), interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6) {
        sxPts.push({ tSec: t1, v: signX * (c.endVals[0] / scaleDivX), interp: 'linear' });
        syPts.push({ tSec: t1, v: signY * (c.endVals[0] / scaleDivY), interp: 'linear' });
      }
    } else if (c.type === 'V') {
      sxPts.push({ tSec: t0, v: signX * (c.startVals[0] / scaleDivX), interp });
      syPts.push({ tSec: t0, v: signY * (c.startVals[1] / scaleDivY), interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6 || Math.abs(c.endVals[1] - c.startVals[1]) > 1e-6) {
        sxPts.push({ tSec: t1, v: signX * (c.endVals[0] / scaleDivX), interp: 'linear' });
        syPts.push({ tSec: t1, v: signY * (c.endVals[1] / scaleDivY), interp: 'linear' });
      }
    } else if (c.type === 'R') {
      rotPts.push({ tSec: t0, v: -c.startVals[0], interp });
      if (t1 > t0 || Math.abs(c.endVals[0] - c.startVals[0]) > 1e-6) {
        rotPts.push({ tSec: t1, v: -c.endVals[0], interp: 'linear' });
      }
    }
  }

  const fKeys = buildMonotonicKeys(fPts, startSec);
  const xKeys = buildMonotonicKeys(xPts, startSec);
  const yKeys = buildMonotonicKeys(yPts, startSec);
  const sxKeys = buildMonotonicKeys(sxPts, startSec);
  const syKeys = buildMonotonicKeys(syPts, startSec);
  const rotKeys = buildMonotonicKeys(rotPts, startSec);

  const transform = {
    x: xKeys.length ? xKeys[0].v : (sp.x - pf.xMin) / pf.width + originDxUv,
    y: yKeys.length ? yKeys[0].v : 1 - sp.y / pf.height + originDyUv,
    sx: sxKeys.length ? sxKeys[0].v : signX * (1 / scaleDivX),
    sy: syKeys.length ? syKeys[0].v : signY * (1 / scaleDivY),
    rot: rotKeys.length ? rotKeys[0].v : 0,
  };
  const opacity = fKeys.length ? fKeys[0].v : 1;

  const curves = {};
  if (hasVaryingValues(fKeys)) curves.opacity = { mode: 'keyframe', keys: fKeys };
  if (hasVaryingValues(xKeys)) curves['transform.x'] = { mode: 'keyframe', keys: xKeys };
  if (hasVaryingValues(yKeys)) curves['transform.y'] = { mode: 'keyframe', keys: yKeys };
  if (hasVaryingValues(sxKeys)) curves['transform.sx'] = { mode: 'keyframe', keys: sxKeys };
  if (hasVaryingValues(syKeys)) curves['transform.sy'] = { mode: 'keyframe', keys: syKeys };
  if (hasVaryingValues(rotKeys)) curves['transform.rot'] = { mode: 'keyframe', keys: rotKeys };

  return {
    startSec,
    endSec,
    isSolid,
    color,
    blend,
    fit,
    opacity,
    transform,
    curves,
    flipX,
    flipY,
    hasScaleCmd: sxPts.length > 0 || syPts.length > 0,
  };
}

const TYPO_WINDOW_SEC = 20;
const TYPO_BATCH_MAX = 200;

function roundN(n, d = 3) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function interpToCssEase(interp) {
  if (interp === 'smooth') return 'ease-in-out';
  if (interp === 'step') return 'steps(1, end)';
  return 'linear';
}

function sampleCurveKeysAt(keys, tLocal, fallback) {
  if (!Array.isArray(keys) || keys.length === 0) return fallback;
  if (tLocal <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (tLocal <= b.t) {
      const dt = b.t - a.t;
      if (dt <= 1e-6) return b.v;
      const u = Math.max(0, Math.min(1, (tLocal - a.t) / dt));
      if (a.interp === 'step') return a.v;
      if (a.interp === 'smooth') {
        const s = u * u * (3 - 2 * u);
        return a.v + (b.v - a.v) * s;
      }
      return a.v + (b.v - a.v) * u;
    }
  }
  return keys[keys.length - 1].v;
}

function clipCurveKeysToWindow(curve, spriteStart, clipStart, clipEnd, fallback) {
  const clipDur = Math.max(0.001, clipEnd - clipStart);
  const spA = Math.max(0, clipStart - spriteStart);
  const spB = Math.max(spA, clipEnd - spriteStart);
  const raw = curve?.keys;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out = [];
  const vStart = sampleCurveKeysAt(raw, spA, fallback);
  out.push({ t: Math.max(0, spriteStart + spA - clipStart), v: vStart, ease: 'linear' });
  for (const k of raw) {
    if (k.t > spA + 1e-5 && k.t < spB - 1e-5) {
      out.push({
        t: Math.max(0, Math.min(clipDur, spriteStart + k.t - clipStart)),
        v: k.v,
        ease: interpToCssEase(k.interp),
      });
    }
  }
  const vEnd = sampleCurveKeysAt(raw, spB, fallback);
  out.push({ t: Math.max(0, Math.min(clipDur, spriteStart + spB - clipStart)), v: vEnd, ease: 'linear' });
  return out;
}

function sanitizeTypoKeys(rawKeys, clipDur) {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) return [];
  const sorted = rawKeys
    .filter((k) => Number.isFinite(k.t) && Number.isFinite(k.v))
    .map((k) => ({
      t: roundN(Math.max(0, Math.min(clipDur, k.t)), 4),
      v: roundN(k.v, 4),
      ...(k.ease ? { ease: k.ease } : {}),
    }))
    .sort((a, b) => a.t - b.t);
  const out = [];
  for (const k of sorted) {
    if (out.length === 0) {
      out.push(k);
      continue;
    }
    const prev = out[out.length - 1];
    if (k.t <= prev.t) {
      const bumped = roundN(prev.t + 0.0001, 4);
      if (bumped <= clipDur) {
        out.push({ ...k, t: bumped });
      } else {
        prev.v = k.v;
        if (k.ease) prev.ease = k.ease;
      }
    } else {
      out.push(k);
    }
  }
  return out;
}

function cssChannelDecl(prop, v) {
  switch (prop) {
    case 'x': return `transform:translateX(${roundN(v, 3)}px)`;
    case 'y': return `transform:translateY(${roundN(v, 3)}px)`;
    case 'sx': return `transform:scaleX(${roundN(v, 4)})`;
    case 'sy': return `transform:scaleY(${roundN(v, 4)})`;
    case 'rot': return `transform:rotate(${roundN(v, 3)}deg)`;
    case 'opacity': return `opacity:${roundN(Math.max(0, Math.min(1, v)), 4)}`;
    default: return null;
  }
}

function buildTypoAnimation(prop, rawKeys, clipDur) {
  const keys = sanitizeTypoKeys(rawKeys, clipDur);
  if (keys.length < 2) return null;
  if (keys.length <= 20) {
    return {
      prop,
      keys: keys.map((k) => ({
        t: k.t,
        v: k.v,
        ...(k.ease && k.ease !== 'linear' ? { ease: k.ease } : {}),
      })),
      fill: 'both',
      target: 'box',
    };
  }
  // 超过 MAX_ANIM_KEYS (20) 时使用自定义 CSS @keyframes，绕过结构化轨道键数上限。
  const delay = keys[0].t;
  const dur = Math.max(0.001, keys[keys.length - 1].t - delay);
  const blocks = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const decl = cssChannelDecl(prop, k.v);
    if (!decl) return null;
    const pct = i === 0 ? 0 : i === keys.length - 1 ? 100 : roundN(((k.t - delay) / dur) * 100, 4);
    const parts = [decl];
    if (i < keys.length - 1 && k.ease && k.ease !== 'linear') {
      parts.push(`animation-timing-function:${k.ease}`);
    }
    blocks.push(`${pct}%{${parts.join(';')}}`);
  }
  return {
    css: `@keyframes k{${blocks.join('')}}\nanimation: k ${roundN(dur, 4)}s linear ${roundN(delay, 4)}s 1 normal both;`,
    target: 'box',
  };
}

function buildSpriteTypoElement(item, pf, clipStart, clipEnd) {
  const { refPath, matchedImage, props } = item;
  const clipDur = Math.max(0.001, clipEnd - clipStart);
  const localStart = Math.max(0, props.startSec - clipStart);
  const localEnd = Math.min(clipDur, props.endSec - clipStart);
  const tf = props.transform;

  const initCx = tf.x * pf.width;
  const initCy = (1 - tf.y) * pf.height;
  let rawW = 64;
  let rawH = 64;
  if (props.isSolid) {
    rawW = Math.abs(tf.sx) * pf.width;
    rawH = Math.abs(tf.sy) * pf.height;
  } else if (matchedImage && matchedImage.size?.w > 0 && matchedImage.size?.h > 0) {
    const baseScale = Math.min(pf.width / matchedImage.size.w, pf.height / matchedImage.size.h);
    rawW = Math.abs(tf.sx) * baseScale * matchedImage.size.w;
    rawH = Math.abs(tf.sy) * baseScale * matchedImage.size.h;
  }
  const elW = Math.max(1, roundN(rawW, 2));
  const elH = Math.max(1, roundN(rawH, 2));
  const frame = {
    x: roundN(initCx - elW * 0.5, 2),
    y: roundN(initCy - elH * 0.5, 2),
    w: elW,
    h: elH,
    // TypographyElement.frame.rot 使用弧度（css.ts::elementStyle 内部调用 rad2deg）。
    rot: roundN(-tf.rot, 5),
  };

  const animations = [];
  const xCurve = props.curves['transform.x'];
  const yCurve = props.curves['transform.y'];
  const rotCurve = props.curves['transform.rot'];
  const sxCurve = props.curves['transform.sx'];
  const syCurve = props.curves['transform.sy'];
  const opCurve = props.curves.opacity;

  // 嵌套顺序：外 → 内 = x, y, rot, sx, sy, opacity（对应 render-dom.ts 嵌套包装）。
  if (xCurve) {
    const ks = clipCurveKeysToWindow(xCurve, props.startSec, clipStart, clipEnd, tf.x)
      .map((k) => ({ ...k, v: (k.v - tf.x) * pf.width }));
    const a = buildTypoAnimation('x', ks, clipDur);
    if (a) animations.push(a);
  }
  if (yCurve) {
    const ks = clipCurveKeysToWindow(yCurve, props.startSec, clipStart, clipEnd, tf.y)
      .map((k) => ({ ...k, v: (tf.y - k.v) * pf.height }));
    const a = buildTypoAnimation('y', ks, clipDur);
    if (a) animations.push(a);
  }
  if (rotCurve) {
    const ks = clipCurveKeysToWindow(rotCurve, props.startSec, clipStart, clipEnd, tf.rot)
      .map((k) => ({ ...k, v: ((tf.rot - k.v) * 180) / Math.PI }));
    const a = buildTypoAnimation('rot', ks, clipDur);
    if (a) animations.push(a);
  }

  let flipX = Boolean(props.flipX);
  if (sxCurve) {
    const rawSignFlips = sxCurve.keys.some((k) => (k.v < 0) !== (tf.sx < 0));
    const denom = Math.abs(tf.sx) || 1;
    const ks = clipCurveKeysToWindow(sxCurve, props.startSec, clipStart, clipEnd, tf.sx)
      .map((k) => ({ ...k, v: (rawSignFlips ? k.v : Math.abs(k.v)) / denom }));
    if (rawSignFlips) flipX = false;
    const a = buildTypoAnimation('sx', ks, clipDur);
    if (a) animations.push(a);
  }

  let flipY = Boolean(props.flipY);
  if (syCurve) {
    const rawSignFlips = syCurve.keys.some((k) => (k.v < 0) !== (tf.sy < 0));
    const denom = Math.abs(tf.sy) || 1;
    const ks = clipCurveKeysToWindow(syCurve, props.startSec, clipStart, clipEnd, tf.sy)
      .map((k) => ({ ...k, v: (rawSignFlips ? k.v : Math.abs(k.v)) / denom }));
    if (rawSignFlips) flipY = false;
    const a = buildTypoAnimation('sy', ks, clipDur);
    if (a) animations.push(a);
  }

  const needsGate = localStart > 1e-3 || localEnd < clipDur - 1e-3;
  let baseOpacity = props.opacity;
  if (opCurve || needsGate) {
    const active = opCurve
      ? clipCurveKeysToWindow(opCurve, props.startSec, clipStart, clipEnd, props.opacity)
      : [
          { t: localStart, v: props.opacity, ease: 'linear' },
          { t: localEnd, v: props.opacity, ease: 'linear' },
        ];
    const opKeys = [];
    if (localStart > 1e-3) {
      opKeys.push({ t: 0, v: 0, ease: 'steps(1, end)' });
      opKeys.push({ t: Math.max(0, localStart - 0.0001), v: 0, ease: 'steps(1, end)' });
    }
    for (let i = 0; i < active.length; i++) {
      const k = active[i];
      if (i === active.length - 1 && localEnd < clipDur - 1e-3) {
        opKeys.push({ ...k, ease: 'steps(1, end)' });
      } else {
        opKeys.push(k);
      }
    }
    if (localEnd < clipDur - 1e-3) {
      opKeys.push({ t: Math.min(clipDur, localEnd + 0.0001), v: 0, ease: 'linear' });
      opKeys.push({ t: clipDur, v: 0, ease: 'linear' });
    }
    const a = buildTypoAnimation('opacity', opKeys, clipDur);
    if (a) {
      animations.push(a);
      // CSS opacity 沿父子链相乘：由外层 .typo-box 动画驱动 0..1 时，内层 .typo-el 必须保持 1。
      baseOpacity = 1;
    }
  }

  const label = baseName(refPath) || 'sprite';
  if (!props.isSolid && matchedImage) {
    return {
      isMissing: false,
      input: {
        kind: 'image',
        assetId: matchedImage.id,
        fit: 'fill',
        name: label,
        frame,
        opacity: baseOpacity,
        ...(flipX ? { flipX: true } : {}),
        ...(flipY ? { flipY: true } : {}),
        ...(animations.length ? { animations } : {}),
      },
    };
  }
  return {
    isMissing: !props.isSolid,
    input: {
      kind: 'shape',
      shape: 'rect',
      name: props.isSolid ? label : `[缺失] ${label}`,
      fill: { kind: 'solid', color: props.color },
      stroke: null,
      frame,
      opacity: baseOpacity,
      ...(animations.length ? { animations } : {}),
    },
  };
}

async function importOsbAsTypography(api, parsedOsb, preparedByLayer, sampleItems, maxEndSec, pf, truncated) {
  const prevPending = api.state.get(RELINK_STATE_KEY);
  const pending = Array.isArray(prevPending) ? [...prevPending] : [];
  let importedSprites = 0;
  let importedSamples = 0;
  let missingCount = 0;
  let trackCount = 0;

  // 按底 → 顶组织分桶（addTrack('visual') 总是插在 index 0 即最前景）。
  const buckets = [];
  const additiveItems = [];
  for (const layer of OSB_LAYER_BY_INDEX) {
    const items = preparedByLayer.get(layer) || [];
    if (items.length === 0) continue;
    const normalItems = [];
    for (const item of items) {
      if (item.props.blend === 'add') additiveItems.push(item);
      else normalItems.push(item);
    }
    if (normalItems.length > 0) {
      buckets.push({ name: layer, blend: 'normal', items: normalItems });
    }
  }
  if (additiveItems.length > 0) {
    buckets.push({ name: 'Additive', blend: 'add', items: additiveItems });
  }

  await api.transaction('Import osu! storyboard (typography)', async () => {
    const snap = api.project.snapshot();
    if (maxEndSec > (snap?.duration ?? 0)) {
      await api.timeline.command('set_project', {
        duration: Math.ceil(maxEndSec + 1),
      });
    }

    const totalWindows = Math.max(1, Math.ceil(maxEndSec / TYPO_WINDOW_SEC));
    for (const bucket of buckets) {
      const trRes = await api.timeline.command('add_track', { kind: 'visual', name: bucket.name });
      const trackId = trRes.trackId;
      trackCount++;

      for (let w = 0; w < totalWindows; w++) {
        const winStart = w * TYPO_WINDOW_SEC;
        const winEnd = Math.min(maxEndSec, (w + 1) * TYPO_WINDOW_SEC);
        const overlapping = bucket.items.filter(
          (it) => it.props.startSec < winEnd - 1e-4 && it.props.endSec > winStart + 1e-4
        );
        if (overlapping.length === 0) continue;

        const clipStart = Math.max(0, winStart);
        const clipEnd = Math.max(clipStart + 0.06, winEnd);
        const added = await api.timeline.command('add_clip', {
          trackId,
          kind: 'text',
          start: clipStart,
          end: clipEnd,
          label: `${bucket.name} ${Math.floor(clipStart)}s-${Math.ceil(clipEnd)}s`,
          fit: 'contain',
          blend: bucket.blend,
          opacity: 1,
        });
        const clipId = added.clipId;
        await api.typography.command('typo_set_canvas_size', {
          clipId,
          size: { w: pf.width, h: pf.height },
          scaleContent: false,
        });

        const builtInputs = [];
        for (const item of overlapping) {
          const built = buildSpriteTypoElement(item, pf, clipStart, clipEnd);
          builtInputs.push(built.input);
          if (built.isMissing) {
            missingCount++;
            pending.push({
              type: 'visual',
              clipId,
              trackId,
              start: item.props.startSec,
              end: item.props.endSec,
              refName: baseName(item.refPath) || 'sprite',
              label: baseName(item.refPath) || 'sprite',
            });
          }
          importedSprites++;
        }

        for (let i = 0; i < builtInputs.length; i += TYPO_BATCH_MAX) {
          const chunk = builtInputs.slice(i, i + TYPO_BATCH_MAX);
          await api.typography.command('typo_add_elements', {
            clipId,
            elements: chunk,
          });
        }
      }
    }

    if (sampleItems.length > 0) {
      sampleItems.sort((a, b) => a.startSec - b.startSec);
      const audioLanes = [];
      for (const item of sampleItems) {
        const refName = baseName(item.smp.path) || 'sample.wav';
        if (!item.matchedAudio) {
          pending.push({
            type: 'audio',
            trackId: null,
            start: item.startSec,
            end: item.endSec,
            refName,
            label: refName,
          });
          missingCount++;
          continue;
        }
        let lane = audioLanes.find((ln) => ln.lastEnd <= item.startSec + 1e-4);
        if (!lane) {
          const name = audioLanes.length === 0 ? 'Audio' : `Audio ${audioLanes.length + 1}`;
          const trRes = await api.timeline.command('add_track', { kind: 'audio', name });
          lane = { trackId: trRes.trackId, lastEnd: -Infinity };
          audioLanes.push(lane);
          trackCount++;
        }
        await api.timeline.command('add_clip', {
          trackId: lane.trackId,
          kind: 'audio',
          start: item.startSec,
          end: item.endSec,
          assetId: item.matchedAudio.id,
          srcIn: 0,
          label: refName,
        });
        lane.lastEnd = item.endSec;
        importedSamples++;
      }
    }
  });

  api.state.set(RELINK_STATE_KEY, pending);
  return {
    importedSprites,
    importedSamples,
    tracksCreated: trackCount,
    missing: missingCount,
    truncated,
    mode: 'typography',
    warnings: parsedOsb.warnings.length,
    loopExpandedCount: parsedOsb.stats.loopExpandedCount,
    triggerSkippedCount: parsedOsb.stats.triggerSkippedCount,
  };
}

/**
 * 将解析后的 `.osb` 导入当前工程（默认排版合成低轨道模式；`importMode: 'clips'` 保留逐精灵分道）。
 */
export async function importOsbIntoProject(api, parsedOsb, args = {}) {
  const pf = playfieldSpec(args.playfield || 'widescreen');
  const offsetMs = Math.round(Number(args.audioOffsetMs) || 0);
  const importSamples = args.importSamples === undefined ? true : Boolean(args.importSamples);
  const maxSprites = Math.max(10, Math.min(5000, Math.round(Number(args.maxSprites) || 2000)));
  const useTypography = args.importMode !== 'clips' && typeof api.typography?.command === 'function';

  const matcher = createAssetMatcher(api, args.assetAliases);
  const prevPending = api.state.get(RELINK_STATE_KEY);
  const pending = Array.isArray(prevPending) ? [...prevPending] : [];

  const validSprites = (parsedOsb.sprites || []).filter(
    (s) => Number.isFinite(s.minStartMs) && Number.isFinite(s.maxEndMs)
  );
  const truncated = Math.max(0, validSprites.length - maxSprites);
  const selectedSprites = validSprites.slice(0, maxSprites);

  let maxEndSec = 0;
  const preparedByLayer = new Map(OSB_LAYER_BY_INDEX.map((l) => [l, []]));
  for (const sp of selectedSprites) {
    // 对齐 osu!lazer 默认通过状态：跳过 Fail 层以免与 Pass 层同时叠放
    if (sp.layer === 'Fail') continue;
    const refPath = sp.kind === 'animation' ? (sp.firstFramePath || sp.path) : sp.path;
    const tintHex = spriteTintHex(sp);
    const matched = matcher.find(refPath, tintHex);
    const matchedImage = matched && matched.kind === 'image' ? matched : null;
    const props = extractSpriteProps(sp, pf, offsetMs, matchedImage);
    // 恒定完全透明的精灵（例如 F,0,0,0,0 隐藏默认背景）无需占用轨道
    if (props.opacity <= 1e-6 && !props.curves.opacity) continue;
    if (props.endSec > maxEndSec) maxEndSec = props.endSec;
    const bucket = preparedByLayer.get(sp.layer) || preparedByLayer.get('Foreground');
    bucket.push({ sp, refPath, matchedImage, props });
  }

  const sampleItems = [];
  if (importSamples) {
    for (const smp of parsedOsb.samples || []) {
      const startSec = Math.max(0, (smp.timeMs - offsetMs) / 1000);
      const matched = matcher.find(smp.path);
      const matchedAudio = matched && (matched.kind === 'audio' || (matched.kind === 'video' && matched.hasAudio !== false))
        ? matched
        : null;
      const dur = matchedAudio?.durationSec > 0 ? matchedAudio.durationSec : 2;
      if (startSec + dur > maxEndSec) maxEndSec = startSec + dur;
      sampleItems.push({ smp, startSec, endSec: startSec + dur, matchedAudio });
    }
  }

  if (useTypography) {
    return importOsbAsTypography(api, parsedOsb, preparedByLayer, sampleItems, maxEndSec, pf, truncated);
  }

  let importedSprites = 0;
  let importedSamples = 0;
  let missingCount = 0;
  let trackCount = 0;

  await api.transaction('Import osu! storyboard', async () => {
    const snap = api.project.snapshot();
    if (maxEndSec > (snap?.duration ?? 0)) {
      await api.timeline.command('set_project', {
        duration: Math.ceil(maxEndSec + 1),
      });
    }

    for (const layer of OSB_LAYER_BY_INDEX) {
      const items = preparedByLayer.get(layer) || [];
      if (items.length === 0) continue;
      // 严格保留 osu!lazer StoryboardLayer 的 .osb 声明顺序（后声明者永远叠在先声明者之上）：
      // 仅允许落在「高于所有与之时间重叠的既有轨道」的最低空道，避免贪心复用下层轨导致遮挡倒置
      const lanes = [];

      for (const item of items) {
        const { sp, refPath, matchedImage, props } = item;
        let minLane = 0;
        for (let k = lanes.length - 1; k >= 0; k--) {
          const overlaps = lanes[k].intervals.some(
            (iv) => iv.start < props.endSec + 1e-3 && props.startSec < iv.end + 1e-3
          );
          if (overlaps) {
            minLane = k + 1;
            break;
          }
        }
        let lane = lanes[minLane];
        if (!lane) {
          const laneName = lanes.length === 0 ? layer : `${layer} ${lanes.length + 1}`;
          const trRes = await api.timeline.command('add_track', { kind: 'visual', name: laneName });
          lane = { trackId: trRes.trackId, intervals: [] };
          lanes.push(lane);
          trackCount++;
        }

        const labelBase = baseName(refPath) || 'sprite';
        let added;
        if (props.isSolid) {
          added = await api.timeline.command('add_clip', {
            trackId: lane.trackId,
            kind: 'solid',
            start: props.startSec,
            end: props.endSec,
            color: props.color,
            label: labelBase,
            fit: 'stretch',
            blend: props.blend,
            opacity: props.opacity,
          });
        } else if (matchedImage) {
          added = await api.timeline.command('add_clip', {
            trackId: lane.trackId,
            kind: 'image',
            start: props.startSec,
            end: props.endSec,
            assetId: matchedImage.id,
            label: labelBase,
            fit: 'contain',
            blend: props.blend,
            opacity: props.opacity,
          });
        } else {
          added = await api.timeline.command('add_clip', {
            trackId: lane.trackId,
            kind: 'solid',
            start: props.startSec,
            end: props.endSec,
            color: props.color,
            label: `[缺失] ${labelBase}`,
            fit: 'contain',
            blend: props.blend,
            opacity: props.opacity,
          });
          pending.push({
            type: 'visual',
            clipId: added.clipId,
            trackId: lane.trackId,
            start: props.startSec,
            end: props.endSec,
            refName: labelBase,
            label: labelBase,
            osuScaleHint: {
              playfield: pf.mode,
              flipX: props.flipX,
              flipY: props.flipY,
            },
          });
          missingCount++;
        }

        const clipId = added.clipId;
        lane.intervals.push({
          start: typeof added.start === 'number' ? added.start : props.startSec,
          end: typeof added.end === 'number' ? added.end : props.endSec,
        });

        const tf = props.transform;
        const isDefaultTf =
          Math.abs(tf.x - 0.5) < 1e-5 &&
          Math.abs(tf.y - 0.5) < 1e-5 &&
          Math.abs(tf.sx - 1) < 1e-5 &&
          Math.abs(tf.sy - 1) < 1e-5 &&
          Math.abs(tf.rot) < 1e-5;
        if (!isDefaultTf) {
          await api.timeline.command('set_clip_props', {
            clipId,
            patch: { transform: tf },
          });
        }
        for (const [paramKey, curve] of Object.entries(props.curves)) {
          await api.timeline.command('set_curve', {
            clipId,
            param: paramKey,
            curve,
          });
        }
        importedSprites++;
      }
    }

    if (sampleItems.length > 0) {
      sampleItems.sort((a, b) => a.startSec - b.startSec);
      const audioLanes = [];
      for (const item of sampleItems) {
        const refName = baseName(item.smp.path) || 'sample.wav';
        if (!item.matchedAudio) {
          pending.push({
            type: 'audio',
            trackId: null,
            start: item.startSec,
            end: item.endSec,
            refName,
            label: refName,
          });
          missingCount++;
          continue;
        }
        let lane = audioLanes.find((ln) => ln.lastEnd <= item.startSec + 1e-4);
        if (!lane) {
          const name = audioLanes.length === 0 ? 'Audio' : `Audio ${audioLanes.length + 1}`;
          const trRes = await api.timeline.command('add_track', { kind: 'audio', name });
          lane = { trackId: trRes.trackId, lastEnd: -Infinity };
          audioLanes.push(lane);
          trackCount++;
        }
        await api.timeline.command('add_clip', {
          trackId: lane.trackId,
          kind: 'audio',
          start: item.startSec,
          end: item.endSec,
          assetId: item.matchedAudio.id,
          srcIn: 0,
          label: refName,
        });
        lane.lastEnd = item.endSec;
        importedSamples++;
      }
    }
  });

  api.state.set(RELINK_STATE_KEY, pending);
  return {
    importedSprites,
    importedSamples,
    tracksCreated: trackCount,
    missing: missingCount,
    truncated,
    warnings: parsedOsb.warnings.length,
    loopExpandedCount: parsedOsb.stats.loopExpandedCount,
    triggerSkippedCount: parsedOsb.stats.triggerSkippedCount,
  };
}

/* ------------------------------------------------- 零依赖 .osz ZIP 解包 */

async function inflateRawBytes(compressed) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([compressed]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 零依赖纯 JS ZIP 读取器（支持 stored=0 与 deflate=8），返回 Map<relativePath, () => Promise<Uint8Array>>。
 */
export function readZipEntries(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 逆向查找 End of Central Directory (0x06054b50)
  const minPos = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid .osz archive (missing ZIP EOCD)');

  const totalEntries = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const out = new Map();

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen)).replace(/\\/g, '/');
    offset += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue;
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);

    out.set(name, async () => {
      if (method === 0) return slice.slice();
      if (method === 8) return inflateRawBytes(slice);
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    });
  }

  return out;
}

const OSU_EXT_CANDIDATES = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.mp3', '.ogg', '.wav'];

function resolveZipMediaKey(refPath, zipByPath, zipByBase, zipByStem) {
  if (!refPath) return null;
  const normPath = normRelPath(refPath);
  if (zipByPath.has(normPath)) return zipByPath.get(normPath);
  for (const ext of OSU_EXT_CANDIDATES) {
    if (zipByPath.has(normPath + ext)) return zipByPath.get(normPath + ext);
  }
  const base = normKey(refPath);
  if (base && zipByBase.has(base)) return zipByBase.get(base);
  for (const ext of OSU_EXT_CANDIDATES) {
    if (base && zipByBase.has(base + ext)) return zipByBase.get(base + ext);
  }
  const stem = normStem(refPath);
  if (stem && zipByStem && zipByStem.has(stem)) return zipByStem.get(stem);
  return null;
}

async function importOszIntoProject(api, file, args = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = readZipEntries(bytes);
  const keys = [...entries.keys()].sort();
  const osuKeys = keys.filter((k) => /\.osu$/i.test(k));
  const osbKeys = keys.filter((k) => /\.osb$/i.test(k));
  if (osuKeys.length === 0) throw new Error('No .osu beatmap found in .osz archive');

  const diffQuery = typeof args.difficulty === 'string' ? args.difficulty.trim().toLowerCase() : '';
  const chosenOsuKey =
    (diffQuery ? osuKeys.find((k) => k.toLowerCase().includes(diffQuery)) : null) || osuKeys[0];
  const chosenOsbKey = osbKeys[0] || null;

  const decoder = new TextDecoder('utf-8');
  const osuText = decoder.decode(await entries.get(chosenOsuKey)());
  const osbText = chosenOsbKey ? decoder.decode(await entries.get(chosenOsbKey)()) : '';

  const parsedOsu = parseOsuBeatmap(osuText);
  const importSb = args.importStoryboard === undefined ? true : Boolean(args.importStoryboard);
  const maxSprites = Math.max(10, Math.min(5000, Math.round(Number(args.maxSprites) || 2000)));
  const embeddedSb = importSb ? parseOsb(osuText) : null;
  const externalSb = importSb && osbText ? parseOsb(osbText) : null;

  // 只把本次导入的 .osu / .osb 实际引用的媒体导入素材池
  const importMedia = args.importReferencedMedia === undefined ? true : Boolean(args.importReferencedMedia);
  const assetAliases = new Map();
  let importedAssets = 0;
  if (importMedia && typeof api.assets?.import === 'function') {
    const zipByPath = new Map();
    const zipByBase = new Map();
    const zipBaseCount = new Map();
    const zipStemCount = new Map();
    const zipByStemFirst = new Map();
    for (const k of keys) {
      const rp = normRelPath(k);
      zipByPath.set(rp, k);
      const b = normKey(k);
      if (b) {
        zipBaseCount.set(b, (zipBaseCount.get(b) || 0) + 1);
        if (!zipByBase.has(b)) zipByBase.set(b, k);
      }
      const s = normStem(k);
      if (s) {
        zipStemCount.set(s, (zipStemCount.get(s) || 0) + 1);
        if (!zipByStemFirst.has(s)) zipByStemFirst.set(s, k);
      }
    }
    const zipByStem = new Map();
    for (const [s, cnt] of zipStemCount) {
      if (cnt === 1) zipByStem.set(s, zipByStemFirst.get(s));
    }

    const wantedZipKeys = new Set();
    const wantedTints = new Map(); // `${zk}|${tintHex}` -> { zk, tintHex }
    const wantRef = (ref, tintHex = null) => {
      const k = resolveZipMediaKey(ref, zipByPath, zipByBase, zipByStem);
      if (!k) return;
      wantedZipKeys.add(k);
      if (tintHex) {
        const tk = `${k}|${tintHex}`;
        if (!wantedTints.has(tk)) wantedTints.set(tk, { zk: k, tintHex });
      }
    };
    if (parsedOsu.general.audioFilename) wantRef(parsedOsu.general.audioFilename);
    if (parsedOsu.background) wantRef(parsedOsu.background);

    for (const sb of [embeddedSb, externalSb]) {
      if (!sb) continue;
      const valid = (sb.sprites || [])
        .filter((s) => Number.isFinite(s.minStartMs) && Number.isFinite(s.maxEndMs))
        .slice(0, maxSprites);
      for (const sp of valid) {
        const ref = sp.kind === 'animation' ? (sp.firstFramePath || sp.path) : sp.path;
        wantRef(ref, spriteTintHex(sp));
      }
      for (const smp of sb.samples || []) {
        wantRef(smp.path);
      }
    }

    const existingByPath = new Map(api.assets.list().map((a) => [normRelPath(a.name), a]));
    const rawCache = new Map();
    await api.transaction('Import osu! media', async () => {
      for (const zk of wantedZipKeys) {
        const rp = normRelPath(zk);
        const bk = normKey(zk);
        const sk = normStem(zk);
        // 同名文件分布在不同子目录时保留相对路径，避免互相覆盖
        const importName = (zipBaseCount.get(bk) || 0) > 1 ? zk.replace(/\\/g, '/').replace(/^\/+/, '') : baseName(zk);
        if (!importName) continue;
        let meta = existingByPath.get(normRelPath(importName)) || null;
        if (!meta) {
          try {
            const data = await entries.get(zk)();
            rawCache.set(zk, data);
            meta = await api.assets.import({ name: importName, data });
            if (meta) {
              existingByPath.set(normRelPath(importName), meta);
              importedAssets++;
            }
          } catch {
            /* 单个损坏或不受支持格式不阻断整包导入 */
          }
        }
        if (meta) {
          assetAliases.set(rp, meta);
          if ((zipBaseCount.get(bk) || 0) === 1) assetAliases.set(bk, meta);
          if (zipByStem.has(sk)) assetAliases.set(sk, meta);
        }
      }

      // 为带 C 着色指令的非像素图片烘焙 RGB 乘法着色变体（对齐 osu!lazer Colour4 乘法着色）
      let bakedTints = 0;
      for (const { zk, tintHex } of wantedTints.values()) {
        if (bakedTints >= 1000) break;
        const rp = normRelPath(zk);
        const bk = normKey(zk);
        const sk = normStem(zk);
        const baseMeta = assetAliases.get(rp);
        if (!baseMeta || baseMeta.kind !== 'image') continue;
        if (baseMeta.size && baseMeta.size.w <= 2 && baseMeta.size.h <= 2) continue;
        try {
          const rawBytes = rawCache.get(zk) || await entries.get(zk)();
          const tintedBlob = await tintImageBytes(rawBytes, tintHex);
          if (!tintedBlob) continue;
          const stemPart = ((zipBaseCount.get(bk) || 0) > 1 ? zk.replace(/\\/g, '/').replace(/^\/+/, '') : baseName(zk))
            .replace(/\.[^.]+$/, '');
          const tintedName = `${stemPart}_${tintHex.slice(1)}.png`;
          let tMeta = existingByPath.get(normRelPath(tintedName)) || null;
          if (!tMeta) {
            tMeta = await api.assets.import({ name: tintedName, data: tintedBlob, mime: 'image/png' });
            if (tMeta) {
              existingByPath.set(normRelPath(tintedName), tMeta);
              importedAssets++;
              bakedTints++;
            }
          }
          if (tMeta) {
            const suffix = `#tint=${tintHex}`;
            assetAliases.set(rp + suffix, tMeta);
            if ((zipBaseCount.get(bk) || 0) === 1) assetAliases.set(bk + suffix, tMeta);
            if (zipByStem.has(sk)) assetAliases.set(sk + suffix, tMeta);
          }
        } catch {
          /* 着色烘焙失败时静默回退原图 */
        }
      }
    });
  }

  // 若故事版显式引用了谱面背景（osu! 中常以 F=0 隐藏默认背景），则不再叠放一份静态默认背景
  const bgKey = parsedOsu.background ? normKey(parsedOsu.background) : '';
  const sbOverridesBg = Boolean(
    bgKey &&
    [embeddedSb, externalSb].some((sb) =>
      sb?.sprites?.some((sp) => normKey(sp.path) === bgKey)
    )
  );

  const res = await importOsuIntoProject(api, parsedOsu, {
    beatMarksSource: args.beatMarksSource,
    importKiaiSections: args.importKiaiSections,
    bindAudioAndBg: 1,
    skipBackground: sbOverridesBg,
    assetAliases,
  });

  if (embeddedSb && (embeddedSb.sprites.length > 0 || embeddedSb.samples.length > 0)) {
    res.embeddedStoryboard = await importOsbIntoProject(api, embeddedSb, {
      playfield: args.playfield || 'widescreen',
      importMode: args.importMode,
      maxSprites,
      importSamples: 1,
      assetAliases,
    });
  }
  if (externalSb && (externalSb.sprites.length > 0 || externalSb.samples.length > 0)) {
    res.storyboard = await importOsbIntoProject(api, externalSb, {
      playfield: args.playfield || 'widescreen',
      importMode: args.importMode,
      maxSprites,
      importSamples: 1,
      assetAliases,
    });
  }

  return {
    ...res,
    difficulty: chosenOsuKey,
    osbFile: chosenOsbKey,
    importedAssets,
  };
}

/* ------------------------------------------- 缺失素材一键重连 */

function findClipInSnapshot(snap, clipId) {
  if (!snap || !clipId) return null;
  for (const tr of snap.tracks || []) {
    for (const c of tr.clips || []) {
      if (c.id === clipId) return c;
    }
  }
  return null;
}

export async function relinkPending(api, overrides = null) {
  const raw = api.state.get(RELINK_STATE_KEY);
  const pending = Array.isArray(raw) ? raw : [];
  if (pending.length === 0) return { relinked: 0, remaining: 0 };

  const matcher = createAssetMatcher(api);
  const overrideMap = overrides && typeof overrides === 'object' ? overrides : null;
  const remaining = [];
  let relinked = 0;

  await api.transaction('Relink osu! media', async () => {
    for (const item of pending) {
      const forcedId = overrideMap ? (overrideMap[item.refName] || overrideMap[normKey(item.refName)]) : null;
      const asset = forcedId ? matcher.byId.get(forcedId) : matcher.find(item.refName);
      if (!asset) {
        remaining.push(item);
        continue;
      }
      if (item.type === 'audio' && (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio !== false))) {
        let trackId = item.trackId;
        if (!trackId) {
          const trRes = await api.timeline.command('add_track', { kind: 'audio', name: 'Audio' });
          trackId = trRes.trackId;
        }
        await api.timeline.command('add_clip', {
          trackId,
          kind: 'audio',
          start: item.start,
          end: item.end,
          assetId: asset.id,
          srcIn: 0,
          label: item.label || item.refName,
        });
        relinked++;
      } else if (item.type === 'visual' && asset.kind === 'image') {
        const snap = api.project.snapshot();
        const oldClip = item.clipId ? findClipInSnapshot(snap, item.clipId) : null;
        const savedTransform = oldClip?.transform ? { ...oldClip.transform } : null;
        const savedOpacity = typeof oldClip?.opacity === 'number' ? oldClip.opacity : undefined;
        const savedBlend = typeof oldClip?.blend === 'string' ? oldClip.blend : undefined;
        const savedFit = item.osuScaleHint ? 'contain' : (typeof oldClip?.fit === 'string' ? oldClip.fit : 'cover');
        const savedCurves = oldClip?.curves ? JSON.parse(JSON.stringify(oldClip.curves)) : {};

        if (item.clipId) {
          await api.timeline.command('remove_clip', { clipId: item.clipId });
        }
        const added = await api.timeline.command('add_clip', {
          trackId: item.trackId,
          kind: 'image',
          start: item.start,
          end: item.end,
          assetId: asset.id,
          label: item.label || item.refName,
          fit: savedFit,
        });

        let scaleDiv = 1;
        if (item.osuScaleHint && asset.size?.w > 0 && asset.size?.h > 0) {
          const pf = playfieldSpec(item.osuScaleHint.playfield || 'widescreen');
          scaleDiv = Math.min(pf.width / asset.size.w, pf.height / asset.size.h) || 1;
        }

        const patch = {};
        if (savedTransform) {
          patch.transform = {
            ...savedTransform,
            sx: item.osuScaleHint ? savedTransform.sx / scaleDiv : savedTransform.sx,
            sy: item.osuScaleHint ? savedTransform.sy / scaleDiv : savedTransform.sy,
          };
        }
        if (savedOpacity !== undefined) patch.opacity = savedOpacity;
        if (savedBlend !== undefined) patch.blend = savedBlend;
        patch.fit = savedFit;

        if (Object.keys(patch).length > 0) {
          await api.timeline.command('set_clip_props', {
            clipId: added.clipId,
            patch,
          });
        }
        for (const [paramKey, curve] of Object.entries(savedCurves)) {
          if (item.osuScaleHint && (paramKey === 'transform.sx' || paramKey === 'transform.sy') && Array.isArray(curve.keys)) {
            await api.timeline.command('set_curve', {
              clipId: added.clipId,
              param: paramKey,
              curve: {
                ...curve,
                keys: curve.keys.map((k) => ({ ...k, v: k.v / scaleDiv })),
              },
            });
          } else {
            await api.timeline.command('set_curve', {
              clipId: added.clipId,
              param: paramKey,
              curve,
            });
          }
        }
        relinked++;
      } else {
        remaining.push(item);
      }
    }
  });

  api.state.set(RELINK_STATE_KEY, remaining);
  return { relinked, remaining: remaining.length };
}

/* ------------------------------------------- 曲线 → osu! 指令采样 */

function evalBezier1D(p0, p1, p2, p3, u) {
  const m = 1 - u;
  return m * m * m * p0 + 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u * p3;
}

function evalSimpleCurvePure(curve, tLocal) {
  const keys = curve?.keys;
  if (!Array.isArray(keys) || keys.length === 0) return 0;
  if (tLocal <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (tLocal <= b.t) {
      const dt = b.t - a.t;
      if (dt <= 1e-6) return b.v;
      const u = Math.max(0, Math.min(1, (tLocal - a.t) / dt));
      if (a.interp === 'step') return a.v;
      if (a.interp === 'smooth') {
        const s = u * u * (3 - 2 * u);
        return a.v + (b.v - a.v) * s;
      }
      if (a.interp === 'bezier') {
        const p1 = a.hOut ? a.v + a.hOut[1] : (a.handles ? a.v + (b.v - a.v) * a.handles[1] : a.v);
        const p2 = b.hIn ? b.v + b.hIn[1] : (a.handles ? a.v + (b.v - a.v) * a.handles[3] : b.v);
        return evalBezier1D(a.v, p1, p2, b.v, u);
      }
      return a.v + (b.v - a.v) * u;
    }
  }
  return keys[keys.length - 1].v;
}

function hasActiveMods(clip, paramKey) {
  const mods = clip.mods;
  if (!Array.isArray(mods)) return false;
  return mods.some((m) => m && m.enabled !== false && m.param === paramKey);
}

/**
 * 将片段单条曲线采样为 osu! 缓动线段数组：`[{ easing, t0, t1, v0, v1 }]`。
 * t0 / t1 为绝对秒；无曲线且无 fadeSec / mods 时返回空数组。
 */
export function sampleCurveToOsb(clip, paramKey, baseVal, evalApi = null, opts = {}) {
  const tStart = Number(clip.start) || 0;
  const tEnd = Number(clip.end) || tStart;
  const dur = Math.max(0, tEnd - tStart);
  const tolerance = Number(opts.tolerance) > 0 ? Number(opts.tolerance) : 0.01;
  const maxSegments = Number(opts.maxSegments) > 0 ? Number(opts.maxSegments) : 64;
  const curve = clip.curves ? clip.curves[paramKey] : null;
  const modded = hasActiveMods(clip, paramKey);
  const isComplex = Boolean(
    modded ||
    (curve && (curve.mode === 'impulse' || curve.mode === 'follower' || curve.beatAnchor))
  );

  const evalAt = (tAbs) => {
    if (evalApi && typeof evalApi.curveAt === 'function') {
      const v = evalApi.curveAt(clip.id, paramKey, tAbs, baseVal);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    if (curve) return evalSimpleCurvePure(curve, tAbs - tStart);
    return baseVal;
  };

  // 纯 keyframe 模式且无调制器
  if (curve && !isComplex && Array.isArray(curve.keys) && curve.keys.length > 0) {
    const keys = [...curve.keys].sort((a, b) => a.t - b.t);
    const segs = [];
    if (keys[0].t > 0.001) {
      segs.push({ easing: 0, t0: tStart, t1: tStart + keys[0].t, v0: keys[0].v, v1: keys[0].v });
    }
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      const ta = tStart + Math.max(0, Math.min(dur, a.t));
      const tb = tStart + Math.max(0, Math.min(dur, b.t));
      if (tb <= ta + 1e-6) continue;
      if (a.interp === 'step') {
        segs.push({ easing: 0, t0: ta, t1: tb, v0: a.v, v1: a.v });
        if (Math.abs(b.v - a.v) > 1e-6) {
          segs.push({ easing: 0, t0: tb, t1: tb, v0: a.v, v1: b.v });
        }
      } else if (a.interp === 'smooth') {
        // osu! Easing 5 = QuadInOut（接近 smoothstep）
        segs.push({ easing: 5, t0: ta, t1: tb, v0: a.v, v1: b.v });
      } else if (a.interp === 'bezier') {
        subdivideSegment(segs, ta, tb, evalAt, tolerance, 4, maxSegments);
      } else {
        segs.push({ easing: 0, t0: ta, t1: tb, v0: a.v, v1: b.v });
      }
      if (segs.length >= maxSegments) break;
    }
    return segs;
  }

  // impulse / follower / beatAnchor / mods：自适应细分采样
  if (isComplex && dur > 0.001) {
    const segs = [];
    const initialSteps = Math.min(8, Math.max(1, Math.ceil(dur * 4)));
    for (let i = 0; i < initialSteps && segs.length < maxSegments; i++) {
      const ta = tStart + (dur * i) / initialSteps;
      const tb = tStart + (dur * (i + 1)) / initialSteps;
      subdivideSegment(segs, ta, tb, evalAt, tolerance, 3, maxSegments);
    }
    return segs;
  }

  return [];
}

function subdivideSegment(out, t0, t1, evalAt, tol, depth, maxSegments) {
  const v0 = evalAt(t0);
  const v1 = evalAt(t1);
  if (depth <= 0 || out.length >= maxSegments || t1 - t0 <= 0.015) {
    out.push({ easing: 0, t0, t1, v0, v1 });
    return;
  }
  const tm = (t0 + t1) * 0.5;
  const vm = evalAt(tm);
  const expected = (v0 + v1) * 0.5;
  if (Math.abs(vm - expected) <= tol) {
    out.push({ easing: 0, t0, t1, v0, v1 });
    return;
  }
  subdivideSegment(out, t0, tm, evalAt, tol, depth - 1, maxSegments);
  subdivideSegment(out, tm, t1, evalAt, tol, depth - 1, maxSegments);
}

const TYPO_TRANSLATABLE_PROPS = new Set(['x', 'y', 'sx', 'sy', 'rot', 'opacity']);
const GRADING_EFFECT_IDS = new Set([
  'color-correction',
  'vignette',
  'grain',
  'scanlines',
  'glow',
  'duotone',
  'solarize',
  'lut',
  'beat-pulse',
  'fisheye',
  'box-tracker',
]);
const ALPHA_OVERLAY_IDS = new Set(['vignette', 'scanlines', 'grain']);

function encodeRgbaPng(width, height, rgba) {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: None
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
    const isFinal = end === raw.length ? 1 : 0;
    idat[pos++] = isFinal;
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
    return { size, amount, key: `vignette_s${Math.round(size * 100)}_a${Math.round(amount * 100)}` };
  }
  if (kind === 'scanlines') {
    const intensity = clamp01(v.intensity, 0.25);
    const rawGap = Number(v.spacing);
    const spacing = Number.isFinite(rawGap) ? Math.max(1, Math.min(8, Math.round(rawGap))) : 3;
    return { intensity, spacing, key: `scanlines_i${Math.round(intensity * 100)}_g${spacing}` };
  }
  if (kind === 'grain') {
    const amount = clamp01(v.amount, 0.3);
    const rgb = v.rgb === undefined ? 1 : v.rgb ? 1 : 0;
    const blendMode = v.blendMode === 'softlight' || v.blendMode === 'multiply' ? v.blendMode : 'additive';
    return { amount, rgb, blendMode, key: `grain_a${Math.round(amount * 100)}_rgb${rgb}` };
  }
  return { key: kind };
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
        const a = Math.round(t * t * maxAlpha);
        const idx = (y * w + x) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = a;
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
        const idx = (y * w + x) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = a;
      }
    }
  } else if (kind === 'grain') {
    const amount = Number.isFinite(Number(params.amount)) ? Math.max(0, Math.min(1, Number(params.amount))) : 0.3;
    const useRgb = params.rgb === undefined ? true : Boolean(params.rgb);
    const alpha = Math.round(amount * 90);
    // 确定性伪随机颗粒（哈希无需 Math.random）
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

function parseCssInset(val) {
  const m = /^inset\(\s*([^)]+)\)$/i.exec(String(val || '').trim());
  if (!m) return null;
  const body = m[1].split(/\s+round\s+/i)[0].trim();
  const toks = body.split(/\s+/).filter(Boolean);
  if (toks.length < 1 || toks.length > 4) return null;
  const nums = [];
  for (const tok of toks) {
    if (tok === '0') {
      nums.push(0);
    } else if (/^-?\d*\.?\d+%$/.test(tok)) {
      nums.push(Math.max(0, Math.min(1, Number(tok.slice(0, -1)) / 100)));
    } else {
      return null;
    }
  }
  if (nums.length === 1) return { top: nums[0], right: nums[0], bottom: nums[0], left: nums[0] };
  if (nums.length === 2) return { top: nums[0], right: nums[1], bottom: nums[0], left: nums[1] };
  if (nums.length === 3) return { top: nums[0], right: nums[1], bottom: nums[2], left: nums[1] };
  return { top: nums[0], right: nums[1], bottom: nums[2], left: nums[3] };
}

function parseCssTransformValue(val) {
  const fnRe = /([a-zA-Z0-9]+)\(([^)]*)\)/g;
  const out = [];
  const ignored = [];
  let tfm;
  let matched = '';
  const src = String(val || '').trim();
  if (!src || src.toLowerCase() === 'none') return { vals: out, ignored };
  while ((tfm = fnRe.exec(src))) {
    matched += tfm[0];
    const fn = tfm[1].toLowerCase();
    const args = tfm[2].split(',').map((a) => a.trim()).filter(Boolean);
    if (fn === 'translatex' && args.length === 1) {
      const px = parseCssPx(args[0]);
      if (px === null) return null;
      out.push(['x', px]);
    } else if (fn === 'translatey' && args.length === 1) {
      const px = parseCssPx(args[0]);
      if (px === null) return null;
      out.push(['y', px]);
    } else if (fn === 'translate' && (args.length === 1 || args.length === 2)) {
      const px = parseCssPx(args[0]);
      const py = args.length === 2 ? parseCssPx(args[1]) : 0;
      if (px === null || py === null) return null;
      out.push(['x', px], ['y', py]);
    } else if (fn === 'scalex' && args.length === 1) {
      const sx = Number(args[0]);
      if (!Number.isFinite(sx)) return null;
      out.push(['sx', sx]);
    } else if (fn === 'scaley' && args.length === 1) {
      const sy = Number(args[0]);
      if (!Number.isFinite(sy)) return null;
      out.push(['sy', sy]);
    } else if (fn === 'scale' && (args.length === 1 || args.length === 2)) {
      const sx = Number(args[0]);
      const sy = args.length === 2 ? Number(args[1]) : sx;
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
      out.push(['sx', sx], ['sy', sy]);
    } else if (fn === 'rotate' && args.length === 1) {
      const deg = parseCssAngleDeg(args[0]);
      if (deg === null) return null;
      out.push(['rot', deg]);
    } else if (fn === 'skewx' || fn === 'skewy' || fn === 'skew') {
      ignored.push(fn);
    } else {
      return null;
    }
  }
  if (matched.replace(/\s+/g, '') !== src.replace(/\s+/g, '')) return null;
  return { vals: out, ignored };
}

function approxGlyphWidth(ch, fontSize, fontFamily) {
  if (/\s/.test(ch)) return fontSize * 0.45;
  if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) return fontSize * 1.0;
  if (/monospace|mono|consolas|courier/i.test(String(fontFamily || ''))) return fontSize * 0.6;
  if (/[ilI.,:;!|']/.test(ch)) return fontSize * 0.3;
  if (/[mwMW]/.test(ch)) return fontSize * 0.82;
  if (/[A-Z]/.test(ch)) return fontSize * 0.66;
  return fontSize * 0.54;
}

function resolveCssColor(raw, fallback = '#f5f5f5') {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('@')) return fallback;
  return s;
}

function extractStyledGlyphs(el) {
  const baseStyle = el.style || {};
  const baseColor = resolveCssColor(baseStyle.color || (el.fill?.kind === 'solid' ? el.fill.color : ''), '#f5f5f5');
  const runs = Array.isArray(el.runs) && el.runs.length > 0
    ? el.runs
    : [{ text: String(el.text || ''), style: {} }];
  const lines = [[]];
  for (const run of runs) {
    const txt = String(run?.text || '');
    const st = run?.style || {};
    const color = resolveCssColor(st.color || baseColor, baseColor);
    const fontFamily = st.fontFamily || baseStyle.fontFamily || 'sans-serif';
    const fontSize = Number(st.fontSize || baseStyle.fontSize) || 48;
    const fontWeight = st.fontWeight || baseStyle.fontWeight || 400;
    const fontStyle = st.fontStyle || baseStyle.fontStyle || 'normal';
    for (const ch of txt) {
      if (ch === '\n') {
        lines.push([]);
        continue;
      }
      lines[lines.length - 1].push({
        ch,
        color,
        fontFamily,
        fontSize,
        fontWeight,
        fontStyle,
        isSpace: /\s/.test(ch),
        w: approxGlyphWidth(ch, fontSize, fontFamily),
      });
    }
  }
  return lines;
}

function combineRevealTracks(existingTracks, insetKeys, iterations, elW, elH) {
  if (!insetKeys || insetKeys.length === 0) return existingTracks;
  const xVaries = insetKeys.some((k) => Math.abs(k.left) > 1e-4 || Math.abs(k.right) > 1e-4);
  const yVaries = insetKeys.some((k) => Math.abs(k.top) > 1e-4 || Math.abs(k.bottom) > 1e-4);
  const out = [...existingTracks];

  const mergeAdd = (prop, extraKeys) => {
    const idx = out.findIndex((t) => t.prop === prop);
    if (idx < 0) {
      out.push({ prop, keys: extraKeys, iterations });
      return;
    }
    const base = out[idx];
    const tSet = new Set([...base.keys.map((k) => k.t), ...extraKeys.map((k) => k.t)]);
    const ts = [...tSet].sort((a, b) => a - b);
    const merged = ts.map((t) => ({
      t,
      v: evalTrackListAtLocal([base], prop, t, 0) + evalTrackListAtLocal([{ prop, keys: extraKeys }], prop, t, 0),
      ease: 'linear',
    }));
    out[idx] = { prop, keys: merged, iterations: Math.max(base.iterations || 1, iterations || 1) };
  };

  const mergeMul = (prop, extraKeys) => {
    const idx = out.findIndex((t) => t.prop === prop);
    if (idx < 0) {
      out.push({ prop, keys: extraKeys, iterations });
      return;
    }
    const base = out[idx];
    const tSet = new Set([...base.keys.map((k) => k.t), ...extraKeys.map((k) => k.t)]);
    const ts = [...tSet].sort((a, b) => a - b);
    const merged = ts.map((t) => ({
      t,
      v: evalTrackListAtLocal([base], prop, t, 1) * evalTrackListAtLocal([{ prop, keys: extraKeys }], prop, t, 1),
      ease: 'linear',
    }));
    out[idx] = { prop, keys: merged, iterations: Math.max(base.iterations || 1, iterations || 1) };
  };

  if (xVaries) {
    mergeMul('sx', insetKeys.map((k) => ({ t: k.t, v: Math.max(0.0001, 1 - k.left - k.right), ease: k.ease })));
    mergeAdd('x', insetKeys.map((k) => ({ t: k.t, v: ((k.left - k.right) * elW) * 0.5, ease: k.ease })));
  }
  if (yVaries) {
    mergeMul('sy', insetKeys.map((k) => ({ t: k.t, v: Math.max(0.0001, 1 - k.top - k.bottom), ease: k.ease })));
    mergeAdd('y', insetKeys.map((k) => ({ t: k.t, v: ((k.top - k.bottom) * elH) * 0.5, ease: k.ease })));
  }

  // 全裁切时刻门控 opacity = 0，避免 1px 残影
  const hasFullClip = insetKeys.some((k) => k.left + k.right >= 0.999 || k.top + k.bottom >= 0.999);
  if (hasFullClip) {
    const gateKeys = [];
    for (let i = 0; i < insetKeys.length; i++) {
      const k = insetKeys[i];
      const hidden = k.left + k.right >= 0.999 || k.top + k.bottom >= 0.999;
      if (hidden) {
        gateKeys.push({ t: k.t, v: 0, ease: 'steps(1, end)' });
        if (i + 1 < insetKeys.length && insetKeys[i + 1].left + insetKeys[i + 1].right < 0.999 && insetKeys[i + 1].top + insetKeys[i + 1].bottom < 0.999) {
          gateKeys.push({ t: k.t + 0.001, v: 1, ease: 'linear' });
        }
      } else {
        gateKeys.push({ t: k.t, v: 1, ease: 'linear' });
      }
    }
    mergeMul('opacity', gateKeys);
  }
  return out;
}

async function renderGlyphPng(req) {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    return { bytes: buildWhitePixelPng(), advanceW: approxGlyphWidth(req.ch, req.fontSize, req.fontFamily) };
  }
  const fontSize = Math.max(8, Math.round(req.fontSize || 48));
  const fontSpec = `${req.fontStyle || 'normal'} ${req.fontWeight || 400} ${fontSize}px ${req.fontFamily || 'sans-serif'}`;
  const pad = Math.max(4, Math.ceil(fontSize * 0.2));
  const makeCanvas = (cw, ch) => {
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      return c;
    }
    return new OffscreenCanvas(cw, ch);
  };
  const tmp = makeCanvas(16, 16);
  const tctx = tmp.getContext('2d');
  if (!tctx) return { bytes: buildWhitePixelPng(), advanceW: approxGlyphWidth(req.ch, fontSize, req.fontFamily) };
  tctx.font = fontSpec;
  const metrics = tctx.measureText(req.ch);
  const advanceW = Math.max(1, metrics.width || approxGlyphWidth(req.ch, fontSize, req.fontFamily));
  const cw = Math.max(2, Math.ceil(advanceW + pad * 2));
  const ch = Math.max(2, Math.ceil(fontSize * 1.4 + pad * 2));
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d');
  if (!ctx) return { bytes: buildWhitePixelPng(), advanceW };
  ctx.font = fontSpec;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = req.color || '#f5f5f5';
  if (req.strokeColor && req.strokeWidth > 0) {
    ctx.lineWidth = req.strokeWidth;
    ctx.strokeStyle = req.strokeColor;
    ctx.strokeText(req.ch, cw * 0.5, ch * 0.5);
  }
  ctx.fillText(req.ch, cw * 0.5, ch * 0.5);
  const blob = typeof canvas.convertToBlob === 'function'
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return { bytes: buildWhitePixelPng(), advanceW };
  return { bytes: new Uint8Array(await blob.arrayBuffer()), advanceW };
}

function parseCssTimeSec(tok) {
  const m = /^(-?\d*\.?\d+)(ms|s)$/i.exec(String(tok || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2].toLowerCase() === 'ms' ? n / 1000 : n;
}

function parseCssAngleDeg(tok) {
  const m = /^(-?\d*\.?\d+)(deg|rad|turn|grad)$/i.exec(String(tok || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const u = m[2].toLowerCase();
  if (u === 'rad') return (n * 180) / Math.PI;
  if (u === 'turn') return n * 360;
  if (u === 'grad') return n * 0.9;
  return n;
}

function parseCssPx(tok) {
  const s = String(tok || '').trim();
  if (s === '0') return 0;
  const m = /^(-?\d*\.?\d+)px$/i.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function parseCssEaseSpec(raw) {
  if (raw === null || raw === undefined) return 'linear';
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => Number.isFinite(Number(n)))) {
    return raw.map(Number);
  }
  if (typeof raw === 'object' && Number.isFinite(Number(raw.steps))) {
    return 'step';
  }
  const s = String(raw).trim().toLowerCase();
  if (!s || s === 'linear') return 'linear';
  if (s === 'ease' || s === 'ease-in-out') return 'ease-in-out';
  if (s === 'ease-in' || s === 'ease-out') return s;
  if (s === 'step-start' || s === 'step-end' || s.startsWith('steps(')) return 'step';
  const bm = /^cubic-bezier\(\s*([^)]+)\)$/.exec(s);
  if (bm) {
    const nums = bm[1].split(',').map((p) => Number(p.trim()));
    if (nums.length === 4 && nums.every(Number.isFinite)) return nums;
  }
  return null;
}

function parseSimpleCssAnimation(anim) {
  if (!anim || typeof anim.css !== 'string') return null;
  if (anim.direction && anim.direction !== 'normal') return null;
  const rawCss = anim.css.trim();
  if (!rawCss) return null;

  // 拆出 @keyframes 块与可选的 animation: 简写。
  const kfBlocks = new Map();
  let rest = rawCss;
  const kfRe = /@keyframes\s+([A-Za-z0-9_-]+)\s*\{/g;
  let m;
  const spans = [];
  while ((m = kfRe.exec(rawCss))) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < rawCss.length && depth > 0) {
      if (rawCss[i] === '{') depth++;
      else if (rawCss[i] === '}') depth--;
      i++;
    }
    if (depth !== 0) return null;
    kfBlocks.set(m[1], rawCss.slice(m.index + m[0].length, i - 1).trim());
    spans.push([m.index, i]);
  }
  if (spans.length > 0) {
    let cleaned = '';
    let prev = 0;
    for (const [s, e] of spans) {
      cleaned += rawCss.slice(prev, s);
      prev = e;
    }
    rest = cleaned + rawCss.slice(prev);
  }

  let delay = Number.isFinite(Number(anim.delay)) ? Math.max(0, Number(anim.delay)) : 0;
  let duration = Number.isFinite(Number(anim.duration)) && Number(anim.duration) > 0 ? Number(anim.duration) : 0;
  let iterations = Number.isFinite(Number(anim.iterations)) && Number(anim.iterations) > 0
    ? Number(anim.iterations)
    : anim.iterations === Infinity
      ? Infinity
      : 1;
  let defaultEase = parseCssEaseSpec(anim.easing) || 'linear';
  let body = '';

  if (kfBlocks.size === 0) {
    // 裸 keyframes body 形态（from{...}to{...}）
    body = rawCss;
    if (!(duration > 0)) return null;
  } else {
    const shorthandText = typeof anim.animation === 'string' && anim.animation.trim()
      ? anim.animation.trim()
      : ((/animation\s*:\s*([^;]+)/i.exec(rest) || [])[1] || '').trim();
    if (!shorthandText || shorthandText.includes(',')) return null;
    const tokens = shorthandText.match(/cubic-bezier\([^)]*\)|steps\([^)]*\)|\S+/gi) || [];
    let kfName = '';
    const times = [];
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (low === 'normal' || low === 'forwards' || low === 'backwards' || low === 'both' || low === 'none' || low === 'running') {
        continue;
      }
      if (low === 'reverse' || low === 'alternate' || low === 'alternate-reverse' || low === 'paused') {
        return null;
      }
      const tSec = parseCssTimeSec(tok);
      if (tSec !== null) {
        times.push(tSec);
        continue;
      }
      if (low === 'infinite') {
        iterations = Infinity;
        continue;
      }
      if (/^\d*\.?\d+$/.test(tok)) {
        const it = Number(tok);
        if (!(it > 0)) return null;
        iterations = it;
        continue;
      }
      const ease = parseCssEaseSpec(tok);
      if (ease !== null && !kfBlocks.has(tok)) {
        defaultEase = ease;
        continue;
      }
      if (kfBlocks.has(tok)) {
        kfName = tok;
        continue;
      }
      return null;
    }
    if (!kfName) return null;
    body = kfBlocks.get(kfName);
    if (times.length >= 1) duration = times[0];
    if (times.length >= 2) delay = Math.max(0, times[1]);
    if (!(duration > 0)) return null;
  }

  // 解析 keyframe 帧块
  const frameRe = /([^{}]+)\{([^{}]*)\}/g;
  const byProp = new Map();
  const pushKey = (prop, t, v, ease) => {
    if (!byProp.has(prop)) byProp.set(prop, []);
    byProp.get(prop).push({ t, v, ease });
  };
  let fm;
  let frameCount = 0;
  let consumed = '';
  while ((fm = frameRe.exec(body))) {
    consumed += fm[0];
    frameCount++;
    const selectors = fm[1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const pcts = [];
    for (const sel of selectors) {
      if (sel === 'from') pcts.push(0);
      else if (sel === 'to') pcts.push(100);
      else if (/^-?\d*\.?\d+%$/.test(sel)) {
        const p = Number(sel.slice(0, -1));
        if (!Number.isFinite(p) || p < 0 || p > 100) return null;
        pcts.push(p);
      } else {
        return null;
      }
    }
    const declsRaw = fm[2].split(';').map((s) => s.trim()).filter(Boolean);
    let frameEase = defaultEase;
    const frameVals = [];
    for (const d of declsRaw) {
      const colon = d.indexOf(':');
      if (colon < 0) return null;
      const prop = d.slice(0, colon).trim().toLowerCase();
      const val = d.slice(colon + 1).trim();
      if (prop === 'animation-timing-function') {
        const e = parseCssEaseSpec(val);
        if (e === null) return null;
        frameEase = e;
      } else if (prop === 'opacity') {
        const op = Number(val);
        if (!Number.isFinite(op)) return null;
        frameVals.push(['opacity', Math.max(0, Math.min(1, op))]);
      } else if (prop === 'clip-path') {
        const inset = parseCssInset(val);
        if (!inset) return null;
        frameVals.push(['clip-inset', inset]);
      } else if (prop === 'transform') {
        const parsedTf = parseCssTransformValue(val);
        if (!parsedTf) return null;
        for (const pair of parsedTf.vals) frameVals.push(pair);
      } else {
        return null;
      }
    }
    for (const pct of pcts) {
      const t = delay + (pct / 100) * duration;
      for (const [k, v] of frameVals) pushKey(k, t, v, frameEase);
    }
  }
  if (frameCount === 0 || consumed.replace(/\s+/g, '') !== body.replace(/\s+/g, '')) return null;

  const tracks = [];
  let insetTrack = null;
  for (const [prop, keys] of byProp) {
    keys.sort((a, b) => a.t - b.t);
    if (prop === 'clip-inset') {
      insetTrack = {
        keys: keys.map((k) => ({ t: k.t, ...k.v, ease: k.ease })),
        iterations,
      };
    } else {
      tracks.push({ prop, keys, iterations });
    }
  }
  return tracks.length > 0 || insetTrack ? { tracks, insetTrack } : null;
}

function hasNonDefaultTransform3D(t3) {
  if (!t3 || typeof t3 !== 'object') return false;
  const r = t3.rotate;
  if (r && ((Number(r.x) || 0) !== 0 || (Number(r.y) || 0) !== 0 || (Number(r.z) || 0) !== 0)) return true;
  const tr = t3.translate;
  if (tr && ((Number(tr.x) || 0) !== 0 || (Number(tr.y) || 0) !== 0 || (Number(tr.z) || 0) !== 0)) return true;
  return false;
}

function classifyElementAnimation(el) {
  const elWarnings = [];
  if (hasNonDefaultTransform3D(el?.transform3d)) {
    return { translatable: false, reason: 'transform3d', tracks: [], letterSpacingTrack: null, warnings: elWarnings };
  }
  if (Number(el?.blur) > 0) {
    elWarnings.push({ code: 'unsupported-blur', message: `元素 "${el?.name || el?.id}" 含静态模糊（blur=${el.blur}），直译时忽略。` });
  }
  const elW = Math.max(1, Number(el?.frame?.w) || 1);
  const elH = Math.max(1, Number(el?.frame?.h) || 1);
  let tracks = [];
  let letterSpacingTrack = null;
  const insetQueue = [];

  for (const anim of el?.animations || []) {
    if (!anim || typeof anim !== 'object') continue;
    if (anim.kind === 'tracks') {
      if (anim.direction && anim.direction !== 'normal') {
        return { translatable: false, reason: `direction:${anim.direction}`, tracks: [], letterSpacingTrack: null, warnings: elWarnings };
      }
      const rawKeys = Array.isArray(anim.keys) ? anim.keys : [];
      if (rawKeys.length === 0) continue;
      const defaultEase = parseCssEaseSpec(anim.easing) || 'linear';
      const iterations = Number.isFinite(Number(anim.iterations)) && Number(anim.iterations) > 0
        ? Number(anim.iterations)
        : anim.iterations === Infinity
          ? Infinity
          : 1;

      if (anim.prop === 'blur') {
        elWarnings.push({ code: 'unsupported-blur', message: `元素 "${el?.name || el?.id}" 的 blur 动画在直译时忽略。` });
        continue;
      }
      if (anim.prop === 'clip-path') {
        const insetKeys = [];
        let ok = true;
        for (const k of rawKeys) {
          const t = Number(k?.t);
          const inset = parseCssInset(k?.v);
          if (!Number.isFinite(t) || !inset) { ok = false; break; }
          const ease = k.ease !== undefined ? parseCssEaseSpec(k.ease) : defaultEase;
          insetKeys.push({ t, ...inset, ease: ease || 'linear' });
        }
        if (!ok) {
          return { translatable: false, reason: 'clip-path-non-inset', tracks: [], letterSpacingTrack: null, warnings: elWarnings };
        }
        insetKeys.sort((a, b) => a.t - b.t);
        insetQueue.push({ keys: insetKeys, iterations });
        continue;
      }
      if (anim.prop === 'letter-spacing') {
        const lsKeys = [];
        let ok = true;
        for (const k of rawKeys) {
          const t = Number(k?.t);
          const v = Number(k?.v);
          if (!Number.isFinite(t) || !Number.isFinite(v)) { ok = false; break; }
          const ease = k.ease !== undefined ? parseCssEaseSpec(k.ease) : defaultEase;
          lsKeys.push({ t, v, ease: ease || 'linear' });
        }
        if (ok && el.kind === 'text') {
          lsKeys.sort((a, b) => a.t - b.t);
          letterSpacingTrack = { prop: 'letter-spacing', keys: lsKeys, iterations };
        } else {
          elWarnings.push({ code: 'unsupported-letter-spacing', message: `元素 "${el?.name || el?.id}" 的 letter-spacing 无法拆分，已忽略。` });
        }
        continue;
      }
      if (anim.prop === 'transform') {
        const bySub = new Map();
        const ignoredFns = new Set();
        let ok = true;
        for (const k of rawKeys) {
          const t = Number(k?.t);
          const parsedTf = parseCssTransformValue(k?.v);
          if (!Number.isFinite(t) || !parsedTf) { ok = false; break; }
          for (const ig of parsedTf.ignored) ignoredFns.add(ig);
          const ease = k.ease !== undefined ? parseCssEaseSpec(k.ease) : defaultEase;
          for (const [subProp, subVal] of parsedTf.vals) {
            if (!bySub.has(subProp)) bySub.set(subProp, []);
            bySub.get(subProp).push({ t, v: subVal, ease: ease || 'linear' });
          }
        }
        if (!ok) {
          return { translatable: false, reason: 'transform-parse', tracks: [], letterSpacingTrack: null, warnings: elWarnings };
        }
        if (ignoredFns.size > 0) {
          elWarnings.push({
            code: 'unsupported-transform-fn',
            message: `元素 "${el?.name || el?.id}" 含 ${[...ignoredFns].join('/')} 变换，直译时仅保留位移/缩放/旋转。`,
          });
        }
        for (const [subProp, subKeys] of bySub) {
          subKeys.sort((a, b) => a.t - b.t);
          tracks.push({ prop: subProp, keys: subKeys, iterations });
        }
        continue;
      }
      if (!TYPO_TRANSLATABLE_PROPS.has(anim.prop)) {
        return { translatable: false, reason: `track:${anim.prop}`, tracks: [], letterSpacingTrack: null, warnings: elWarnings };
      }
      const keys = [];
      for (const k of rawKeys) {
        const t = Number(k?.t);
        const v = Number(k?.v);
        if (!Number.isFinite(t) || !Number.isFinite(v)) {
          return { translatable: false, reason: `bad-key:${anim.prop}`, tracks: [], letterSpacingTrack: null, warnings: elWarnings };
        }
        const ease = k.ease !== undefined ? parseCssEaseSpec(k.ease) : defaultEase;
        if (ease === null) return { translatable: false, reason: `bad-ease:${anim.prop}`, tracks: [], letterSpacingTrack: null, warnings: elWarnings };
        keys.push({ t, v, ease });
      }
      keys.sort((a, b) => a.t - b.t);
      tracks.push({ prop: anim.prop, keys, iterations });
    } else if (anim.kind === 'custom') {
      const parsed = parseSimpleCssAnimation(anim);
      if (!parsed) return { translatable: false, reason: 'custom-css', tracks: [], letterSpacingTrack: null, warnings: elWarnings };
      tracks.push(...parsed.tracks);
      if (parsed.insetTrack) insetQueue.push(parsed.insetTrack);
    } else {
      return { translatable: false, reason: `anim-kind:${anim.kind || 'unknown'}`, tracks: [], letterSpacingTrack: null, warnings: elWarnings };
    }
  }

  for (const iq of insetQueue) {
    tracks = combineRevealTracks(tracks, iq.keys, iq.iterations, elW, elH);
  }
  return { translatable: true, reason: null, tracks, letterSpacingTrack, warnings: elWarnings };
}

function classifyTypographyDoc(doc) {
  if (!doc) return { translatable: true, reason: null, hasCameraAnim: false, elementMap: new Map(), letterSpacingMap: new Map(), warnings: [] };
  if ((doc.scripts || []).some((s) => s && s.enabled && String(s.code || '').trim().length > 0)) {
    return { translatable: false, reason: 'scripts', hasCameraAnim: false, elementMap: new Map(), letterSpacingMap: new Map(), warnings: [] };
  }
  const hasCameraAnim = (doc.animations || []).some(
    (a) => a && a.kind === 'tracks' && Array.isArray(a.keys) && a.keys.length > 0,
  );
  const elementMap = new Map();
  const letterSpacingMap = new Map();
  const warnings = [];
  for (const el of doc.elements || []) {
    if (el.visible === false) continue;
    const res = classifyElementAnimation(el);
    if (!res.translatable) {
      return { translatable: false, reason: res.reason, hasCameraAnim, elementMap, letterSpacingMap, warnings };
    }
    elementMap.set(el.id, res.tracks);
    if (res.letterSpacingTrack) letterSpacingMap.set(el.id, res.letterSpacingTrack);
    warnings.push(...res.warnings);
  }
  return { translatable: true, reason: null, hasCameraAnim, elementMap, letterSpacingMap, warnings };
}

function isReusableImageElement(el, project) {
  if (!el || el.kind !== 'image') return false;
  if (!project.assets || !project.assets[el.assetId]) return false;
  if (el.crop || el.key || el.quad || el.adjust || el.recolor || el.border || el.filter) return false;
  if (Number(el.radius) > 0) return false;
  if (Array.isArray(el.shadows) && el.shadows.length > 0) return false;
  return true;
}

function isReusableSolidRect(el) {
  if (!el || el.kind !== 'shape' || el.shape !== 'rect') return false;
  if (!el.fill || el.fill.kind !== 'solid' || !el.fill.color) return false;
  if (el.stroke || el.corners || el.imageFill) return false;
  if (Number(el.radius) > 0) return false;
  if (Array.isArray(el.shadows) && el.shadows.length > 0) return false;
  return true;
}

function expandTrackIterations(track, clipDur) {
  const keys = track.keys;
  if (!keys || keys.length < 2) return keys || [];
  const iter = track.iterations ?? 1;
  if (iter <= 1) return keys;
  const startT = keys[0].t;
  const span = keys[keys.length - 1].t - startT;
  if (!(span > 1e-5)) return keys;
  const maxCycles = Number.isFinite(iter)
    ? Math.min(Math.ceil(iter), 200)
    : Math.min(200, Math.ceil(Math.max(0, clipDur - startT) / span) + 1);
  const out = [];
  for (let c = 0; c < maxCycles; c++) {
    const off = c * span;
    if (startT + off > clipDur + 1e-4) break;
    for (let i = 0; i < keys.length; i++) {
      if (c > 0 && i === 0) continue;
      const t = keys[i].t + off;
      if (t > clipDur + 1e-4) {
        const lastPrev = out[out.length - 1];
        if (lastPrev && lastPrev.t < clipDur - 1e-5) {
          const dt = t - lastPrev.t;
          const u = dt > 1e-6 ? Math.max(0, Math.min(1, (clipDur - lastPrev.t) / dt)) : 1;
          out.push({ t: clipDur, v: lastPrev.v + (keys[i].v - lastPrev.v) * u, ease: 'linear' });
        }
        return out;
      }
      out.push({ t, v: keys[i].v, ease: keys[i].ease });
    }
  }
  return out;
}

function cssEaseToOsbEasing(ease) {
  if (Array.isArray(ease) && ease.length === 4) return { bezier: ease };
  const s = String(ease || 'linear').toLowerCase();
  if (s === 'step' || s === 'step-start' || s === 'step-end' || s.startsWith('steps(')) return 'step';
  if (s === 'ease-in') return 3;
  if (s === 'ease-out') return 4;
  if (s === 'ease-in-out' || s === 'ease') return 5;
  return 0;
}

function cubicBezierAtT(p0, p1, p2, p3, u) {
  const m = 1 - u;
  return m * m * m * p0 + 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u * p3;
}

function evalCssCubicBezierY(x1, y1, x2, y2, targetX) {
  if (targetX <= 0) return 0;
  if (targetX >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (cubicBezierAtT(0, x1, x2, 1, mid) < targetX) lo = mid;
    else hi = mid;
  }
  return cubicBezierAtT(0, y1, y2, 1, (lo + hi) * 0.5);
}

function buildTypoTrackSegments(track, clipStart, clipEnd) {
  const clipDur = Math.max(0.001, clipEnd - clipStart);
  const keys = expandTrackIterations(track, clipDur);
  if (!keys || keys.length === 0) return [];
  if (keys.length === 1) {
    return [{ easing: 0, t0: clipStart, t1: clipEnd, v0: keys[0].v, v1: keys[0].v }];
  }
  const segs = [];
  if (keys[0].t > 0.001) {
    segs.push({ easing: 0, t0: clipStart, t1: clipStart + Math.min(clipDur, keys[0].t), v0: keys[0].v, v1: keys[0].v });
  }
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    const ta = clipStart + Math.max(0, Math.min(clipDur, a.t));
    const tb = clipStart + Math.max(0, Math.min(clipDur, b.t));
    if (tb <= ta + 1e-6) continue;
    const osbE = cssEaseToOsbEasing(a.ease);
    if (osbE === 'step') {
      segs.push({ easing: 0, t0: ta, t1: tb, v0: a.v, v1: a.v });
      if (Math.abs(b.v - a.v) > 1e-6) {
        segs.push({ easing: 0, t0: tb, t1: tb, v0: a.v, v1: b.v });
      }
    } else if (typeof osbE === 'object' && osbE.bezier) {
      const [x1, y1, x2, y2] = osbE.bezier;
      const evalAt = (tAbs) => {
        const u = Math.max(0, Math.min(1, (tAbs - ta) / (tb - ta)));
        return a.v + (b.v - a.v) * evalCssCubicBezierY(x1, y1, x2, y2, u);
      };
      const tol = track.prop === 'opacity' ? 0.01 : track.prop === 'rot' ? 0.5 : 0.5;
      subdivideSegment(segs, ta, tb, evalAt, tol, 4, 64);
    } else {
      segs.push({ easing: osbE, t0: ta, t1: tb, v0: a.v, v1: b.v });
    }
    if (segs.length >= 256) break;
  }
  const last = keys[keys.length - 1];
  if (last.t < clipDur - 0.001) {
    segs.push({ easing: 0, t0: clipStart + Math.max(0, last.t), t1: clipEnd, v0: last.v, v1: last.v });
  }
  return segs;
}

function evalTrackListAtLocal(tracks, prop, localT, defaultVal) {
  let lastTrack = null;
  for (const tr of tracks) {
    if (tr.prop === prop) lastTrack = tr;
  }
  if (!lastTrack || !lastTrack.keys || lastTrack.keys.length === 0) return defaultVal;
  const keys = lastTrack.keys;
  if (localT <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (localT <= b.t) {
      const dt = b.t - a.t;
      if (dt <= 1e-6) return b.v;
      const u = Math.max(0, Math.min(1, (localT - a.t) / dt));
      const osbE = cssEaseToOsbEasing(a.ease);
      if (osbE === 'step') return a.v;
      if (typeof osbE === 'object' && osbE.bezier) {
        const [x1, y1, x2, y2] = osbE.bezier;
        return a.v + (b.v - a.v) * evalCssCubicBezierY(x1, y1, x2, y2, u);
      }
      if (osbE === 3) return a.v + (b.v - a.v) * u * u;
      if (osbE === 4) return a.v + (b.v - a.v) * (1 - (1 - u) * (1 - u));
      if (osbE === 5) return a.v + (b.v - a.v) * u * u * (3 - 2 * u);
      return a.v + (b.v - a.v) * u;
    }
  }
  return keys[keys.length - 1].v;
}

function projectDocPointToOsu(px, py, docW, docH, tf, pf, fit) {
  const safeW = docW > 0 ? docW : pf.width;
  const safeH = docH > 0 ? docH : pf.height;
  const sx = Number.isFinite(tf?.sx) ? tf.sx : 1;
  const sy = Number.isFinite(tf?.sy) ? tf.sy : 1;
  const rot = Number.isFinite(tf?.rot) ? tf.rot : 0;
  const tx = Number.isFinite(tf?.x) ? tf.x : 0.5;
  const ty = Number.isFinite(tf?.y) ? tf.y : 0.5;
  const baseScaleX = fit === 'stretch' ? pf.width / safeW : Math.min(pf.width / safeW, pf.height / safeH);
  const baseScaleY = fit === 'stretch' ? pf.height / safeH : Math.min(pf.width / safeW, pf.height / safeH);
  const dx = (px - safeW * 0.5) * baseScaleX * sx;
  const dy = (py - safeH * 0.5) * baseScaleY * sy;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  // Artmatic rot is CCW in screen Y-down coords.
  const rx = dx * cosR + dy * sinR;
  const ry = -dx * sinR + dy * cosR;
  const centerX = pf.xMin + tx * pf.width;
  const centerY = (1 - ty) * pf.height;
  return {
    x: centerX + rx,
    y: centerY + ry,
    scaleX: baseScaleX * Math.abs(sx),
    scaleY: baseScaleY * Math.abs(sy),
  };
}

/* --------------------------------------- 两阶段 .osb 编译器（纯） */

/**
 * 第一阶段：将工程模型编译为结构化 `.osb` 规划对象（无 DOM/GL）。
 */
export function planOsb(project, opts = {}) {
  const pf = playfieldSpec(opts.playfield || 'widescreen');
  const offsetMs = Math.round(Number(opts.audioOffsetMs) || 0);
  const bakeMode = opts.bakeMode === 'animation' ? 'animation' : 'skip';
  const bakeFps = [4, 8, 12, 15].includes(Number(opts.bakeFps)) ? Number(opts.bakeFps) : 8;
  const bakeSize = parseSizeOption(opts.bakeSize || '480x270');
  const exportSamples = Boolean(opts.exportSamples);
  const bundle = opts.bundle === undefined ? true : Boolean(opts.bundle);
  const evalApi = opts.evalApi || null;
  const frameW = project.resolution?.w || 1280;
  const frameH = project.resolution?.h || 720;

  const warnings = [];
  const sprites = [];
  const samples = [];
  const mediaRequests = [];
  const typographyRequests = [];
  const glyphRequests = [];
  const glyphGroups = [];
  const fxRequests = [];
  const fxSeen = new Set();
  const subtitleRequests = [];
  const stillRequests = [];
  const animationRequests = [];
  let needsWhitePixel = false;

  const visualTracks = (project.tracks || []).filter(
    (tr) => tr.kind === 'visual' && tr.enabled !== false && (tr.clips || []).some((c) => c.hidden !== true),
  );
  const audioTracks = (project.tracks || []).filter((tr) => tr.kind === 'audio');

  // Artmatic 约定 tracks[0] 位于最前景、末位位于最底；osu! .osb 需按底 → 顶输出。
  const orderedVisualTracks = [...visualTracks].reverse();
  orderedVisualTracks.forEach((tr, trackIdx) => {
    if (tr.enabled === false) return;
    const layer = layerForVisualTrack(trackIdx, orderedVisualTracks.length, tr.name);
    for (const clip of tr.clips || []) {
      if (clip.hidden === true) continue;
      const startSec = Number(clip.start) || 0;
      const endSec = Number(clip.end) || startSec;
      if (endSec <= startSec) continue;
      const startMs = fmtMs(startSec, offsetMs);
      const endMs = fmtMs(endSec, offsetMs);

      const makeAnimSpec = (animLayer, animTrackId, opacityVal, blendVal) => {
        const animDir = `sb/anim_${safeFileStem(clip.id)}`;
        const frameCount = Math.max(1, Math.round((endSec - startSec) * bakeFps));
        const frameTimes = [];
        let prevMs = startMs;
        let sumDelay = 0;
        for (let i = 0; i < frameCount; i++) {
          const tSec = startSec + i / bakeFps;
          const tNextMs = fmtMs(startSec + (i + 1) / bakeFps, offsetMs);
          const delay = Math.max(1, tNextMs - prevMs);
          sumDelay += delay;
          prevMs = tNextMs;
          frameTimes.push(tSec);
        }
        const avgDelay = Math.max(1, Math.round(sumDelay / frameCount));
        const scaleX = pf.width / bakeSize.w;
        const scaleY = pf.height / bakeSize.h;
        const cmds = [];
        if (Math.abs(scaleX - scaleY) < 0.001) {
          cmds.push(` S,0,${startMs},,${fmtNum(scaleX, 4)}`);
        } else {
          cmds.push(` V,0,${startMs},,${fmtNum(scaleX, 4)},${fmtNum(scaleY, 4)}`);
        }
        cmds.push(` F,0,${startMs},${endMs},${fmtNum(opacityVal, 3)}`);
        if (blendVal === 'add') cmds.push(` P,0,${startMs},${endMs},A`);
        sprites.push({
          kind: 'animation',
          clipId: clip.id,
          layer: animLayer,
          origin: 'Centre',
          path: `${animDir}/frame.png`,
          x: 320,
          y: 240,
          frameCount,
          frameDelay: avgDelay,
          loopType: 'LoopOnce',
          commands: cmds,
        });
        animationRequests.push({
          clipId: clip.id,
          trackId: animTrackId,
          dir: animDir,
          frameTimes,
          size: bakeSize,
        });
      };

      if (clip.kind === 'effect') {
        const enabledChain = (clip.chain || []).filter((e) => e && e.enabled !== false);
        const chainIds = enabledChain.map((e) => String(e.defId || ''));
        const isGradingClip =
          chainIds.length > 0 &&
          chainIds.every((id) => GRADING_EFFECT_IDS.has(id));

        if (isGradingClip) {
          let emittedOverlay = 0;
          const ovW = Math.round(pf.width * 0.5);
          const ovH = Math.round(pf.height * 0.5);
          for (const eff of enabledChain) {
            const id = String(eff.defId || '');
            if (!ALPHA_OVERLAY_IDS.has(id)) continue;
            const fxParams = fxOverlayParamsOf(id, eff.values || eff.params);
            const rel = `sb/fx_${fxParams.key}.png`;
            if (!fxSeen.has(fxParams.key)) {
              fxSeen.add(fxParams.key);
              fxRequests.push({ kind: id, params: fxParams, path: rel, w: ovW, h: ovH });
            }
            const cmds = [
              ` V,0,${startMs},,${fmtNum(pf.width / ovW, 4)},${fmtNum(pf.height / ovH, 4)}`,
              ` F,0,${startMs},${endMs},1`,
            ];
            if (id === 'grain' && fxParams.blendMode === 'additive') {
              cmds.push(` P,0,${startMs},${endMs},A`);
            }
            sprites.push({
              kind: 'sprite',
              clipId: clip.id,
              layer,
              origin: 'Centre',
              path: rel,
              x: 320,
              y: 240,
              commands: cmds,
            });
            emittedOverlay++;
          }
          const nonOverlay = chainIds.filter((id) => !ALPHA_OVERLAY_IDS.has(id));
          if (nonOverlay.length > 0 || emittedOverlay === 0) {
            warnings.push({
              code: 'effect-clip-grading-overlay',
              clipId: clip.id,
              message: `EffectClip "${clip.label || clip.id}" 已为 ${emittedOverlay} 项叠加层输出透明 PNG；其余调色滤镜（${nonOverlay.join(', ') || '无'}）在直译时忽略。`,
            });
          }
        } else if (bakeMode === 'animation' && bundle) {
          makeAnimSpec(layer, null, 1, 'normal');
          warnings.push({
            code: 'effect-clip-baked',
            clipId: clip.id,
            message: `EffectClip "${clip.label || clip.id}" 已按合成画面烘焙至 ${layer} 层。`,
          });
        } else {
          warnings.push({
            code: 'unsupported-effect-clip',
            clipId: clip.id,
            message: `EffectClip "${clip.label || clip.id}" 在直译模式下被跳过。`,
          });
        }
        continue;
      }

      if (clip.kind !== 'source') continue;
      const srcType = clip.source?.type;

      // 属性兼容性预检告警
      if (clip.blend && UNSUPPORTED_BLENDS.has(clip.blend)) {
        warnings.push({
          code: 'unsupported-blend',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 使用混合模式 ${clip.blend}，.osb 仅支持 normal / add。`,
        });
      }
      if (clip.quad) {
        warnings.push({
          code: 'unsupported-quad',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 含四角透视变形（quad），直译模式忽略。`,
        });
      }
      if (clip.crop) {
        warnings.push({
          code: 'unsupported-crop',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 含局部裁剪（crop），直译模式忽略。`,
        });
      }
      if (clip.key) {
        warnings.push({
          code: 'unsupported-key',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 含色键抠像（key），直译模式忽略。`,
        });
      }
      if (clip.transitionIn) {
        warnings.push({
          code: 'unsupported-transition',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 含入场转场 ${clip.transitionIn.defId}，直译模式忽略。`,
        });
      }
      if (clip.transitionOut) {
        warnings.push({
          code: 'unsupported-transition',
          clipId: clip.id,
          message: `片段 "${clip.label || clip.id}" 含出场转场 ${clip.transitionOut.defId}，直译模式忽略。`,
        });
      }

      // 生成式 / 3D / 视频片段
      if (isBakedClipType(clip)) {
        if (isStaticAlgoClip(clip) && bundle) {
          const stillPath = `sb/still_${safeFileStem(clip.id)}.png`;
          const scaleX = pf.width / bakeSize.w;
          const scaleY = pf.height / bakeSize.h;
          const cmds = [];
          if (Math.abs(scaleX - scaleY) < 0.001) {
            cmds.push(` S,0,${startMs},,${fmtNum(scaleX, 4)}`);
          } else {
            cmds.push(` V,0,${startMs},,${fmtNum(scaleX, 4)},${fmtNum(scaleY, 4)}`);
          }
          cmds.push(` F,0,${startMs},${endMs},${fmtNum(clip.opacity ?? 1, 3)}`);
          if (clip.blend === 'add') cmds.push(` P,0,${startMs},${endMs},A`);
          sprites.push({
            kind: 'sprite',
            clipId: clip.id,
            layer,
            origin: 'Centre',
            path: stillPath,
            x: 320,
            y: 240,
            commands: cmds,
          });
          stillRequests.push({
            clipId: clip.id,
            trackId: tr.id,
            tMid: startSec + (endSec - startSec) * 0.5,
            size: bakeSize,
            path: stillPath,
          });
        } else if (bakeMode === 'animation') {
          makeAnimSpec(layer, tr.id, clip.opacity ?? 1, clip.blend);
        } else {
          warnings.push({
            code: 'skipped-procedural',
            clipId: clip.id,
            message: `片段 "${clip.label || clip.id}" (${srcType}) 未启用 Animation 烘焙，已跳过。`,
          });
        }
        continue;
      }

      // 变换与基础指令构建
      const tf = clip.transform || { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 };
      const pos = uvToOsu(tf.x, tf.y, pf);
      const sx = Number.isFinite(tf.sx) ? tf.sx : 1;
      const sy = Number.isFinite(tf.sy) ? tf.sy : 1;
      const rot = Number.isFinite(tf.rot) ? tf.rot : 0;
      const baseOpacity = Math.max(0, Math.min(1, Number.isFinite(clip.opacity) ? clip.opacity : 1));
      const fadeSec = Number.isFinite(clip.fadeSec) && clip.fadeSec > 0 ? clip.fadeSec : 0;

      const buildCommonCommands = (srcW, srcH, overridePos = pos, overrideScaleMul = 1, isSolid = false) => {
        const cmds = [];
        const ds = drawSizeForFit(clip.fit || 'contain', pf.width, pf.height, srcW, srcH, sx * overrideScaleMul, sy * overrideScaleMul);

        // 位置 M / MX / MY
        const xSegs = sampleCurveToOsb(clip, 'transform.x', tf.x, evalApi, { tolerance: 0.002 });
        const ySegs = sampleCurveToOsb(clip, 'transform.y', tf.y, evalApi, { tolerance: 0.002 });
        if (xSegs.length > 0 && ySegs.length > 0) {
          for (const seg of xSegs) {
            const px0 = pf.xMin + seg.v0 * pf.width;
            const px1 = pf.xMin + seg.v1 * pf.width;
            cmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(px0, 2)},${fmtNum(px1, 2)}`);
          }
          for (const seg of ySegs) {
            const py0 = (1 - seg.v0) * pf.height;
            const py1 = (1 - seg.v1) * pf.height;
            cmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(py0, 2)},${fmtNum(py1, 2)}`);
          }
        } else if (xSegs.length > 0) {
          for (const seg of xSegs) {
            const px0 = pf.xMin + seg.v0 * pf.width;
            const px1 = pf.xMin + seg.v1 * pf.width;
            cmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(px0, 2)},${fmtNum(px1, 2)}`);
          }
        } else if (ySegs.length > 0) {
          for (const seg of ySegs) {
            const py0 = (1 - seg.v0) * pf.height;
            const py1 = (1 - seg.v1) * pf.height;
            cmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(py0, 2)},${fmtNum(py1, 2)}`);
          }
        }

        // 缩放 S / V
        const sxSegs = sampleCurveToOsb(clip, 'transform.sx', sx, evalApi, { tolerance: 0.005 });
        const sySegs = sampleCurveToOsb(clip, 'transform.sy', sy, evalApi, { tolerance: 0.005 });
        const baseScaleX = isSolid ? pf.width * Math.abs(sx) : ds.scaleX;
        const baseScaleY = isSolid ? pf.height * Math.abs(sy) : ds.scaleY;
        if (sxSegs.length > 0 || sySegs.length > 0) {
          const steps = Math.max(sxSegs.length, sySegs.length);
          for (let i = 0; i < steps; i++) {
            const xs = sxSegs[Math.min(i, sxSegs.length - 1)];
            const ys = sySegs[Math.min(i, sySegs.length - 1)];
            const ref = xs || ys;
            const vx0 = Math.abs(xs ? xs.v0 : sx) * (isSolid ? pf.width : ds.scaleX / (Math.abs(sx) || 1));
            const vx1 = Math.abs(xs ? xs.v1 : sx) * (isSolid ? pf.width : ds.scaleX / (Math.abs(sx) || 1));
            const vy0 = Math.abs(ys ? ys.v0 : sy) * (isSolid ? pf.height : ds.scaleY / (Math.abs(sy) || 1));
            const vy1 = Math.abs(ys ? ys.v1 : sy) * (isSolid ? pf.height : ds.scaleY / (Math.abs(sy) || 1));
            cmds.push(` V,${ref.easing},${fmtMs(ref.t0, offsetMs)},${fmtMs(ref.t1, offsetMs)},${fmtNum(vx0, 4)},${fmtNum(vy0, 4)},${fmtNum(vx1, 4)},${fmtNum(vy1, 4)}`);
          }
        } else if (Math.abs(baseScaleX - baseScaleY) < 0.0005 && !isSolid) {
          if (Math.abs(baseScaleX - 1) > 0.0005) {
            cmds.push(` S,0,${startMs},,${fmtNum(baseScaleX, 4)}`);
          }
        } else {
          cmds.push(` V,0,${startMs},,${fmtNum(baseScaleX, 4)},${fmtNum(baseScaleY, 4)}`);
        }

        // 旋转 R（Artmatic CCW → osu! CW 取反）
        const rotSegs = sampleCurveToOsb(clip, 'transform.rot', rot, evalApi, { tolerance: 0.005 });
        if (rotSegs.length > 0) {
          for (const seg of rotSegs) {
            cmds.push(` R,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(-seg.v0, 4)},${fmtNum(-seg.v1, 4)}`);
          }
        } else if (Math.abs(rot) > 0.0005) {
          cmds.push(` R,0,${startMs},,${fmtNum(-rot, 4)}`);
        }

        // 不透明度 F（合并 fadeSec 与 opacity 曲线）
        const opSegs = sampleCurveToOsb(clip, 'opacity', baseOpacity, evalApi, { tolerance: 0.01 });
        if (opSegs.length > 0) {
          for (const seg of opSegs) {
            cmds.push(` F,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(Math.max(0, Math.min(1, seg.v0)), 3)},${fmtNum(Math.max(0, Math.min(1, seg.v1)), 3)}`);
          }
        } else if (fadeSec > 0 && endSec - startSec > 0.001) {
          const fi = Math.min(fadeSec, (endSec - startSec) * 0.5);
          const fadeInEnd = fmtMs(startSec + fi, offsetMs);
          const fadeOutStart = fmtMs(endSec - fi, offsetMs);
          cmds.push(` F,0,${startMs},${fadeInEnd},0,${fmtNum(baseOpacity, 3)}`);
          if (fadeOutStart > fadeInEnd) {
            cmds.push(` F,0,${fadeInEnd},${fadeOutStart},${fmtNum(baseOpacity, 3)}`);
          }
          cmds.push(` F,0,${fadeOutStart},${endMs},${fmtNum(baseOpacity, 3)},0`);
        } else {
          cmds.push(` F,0,${startMs},${endMs},${fmtNum(baseOpacity, 3)}`);
        }

        // 翻转 H / V 与加法混合 A
        if (sx < 0) cmds.push(` P,0,${startMs},${endMs},H`);
        if (sy < 0) cmds.push(` P,0,${startMs},${endMs},V`);
        if (clip.blend === 'add') cmds.push(` P,0,${startMs},${endMs},A`);

        return { x: overridePos.x, y: overridePos.y, commands: cmds };
      };

      if (srcType === 'solid') {
        needsWhitePixel = true;
        const [r, g, b] = parseHexRgb(clip.source.color || '#ffffff');
        const built = buildCommonCommands(1, 1, pos, 1, true);
        built.commands.unshift(` C,0,${startMs},,${r},${g},${b}`);
        sprites.push({
          kind: 'sprite',
          clipId: clip.id,
          layer,
          origin: 'Centre',
          path: PIXEL_REL_PATH,
          x: built.x,
          y: built.y,
          commands: built.commands,
        });
      } else if (srcType === 'image') {
        const asset = project.assets ? project.assets[clip.source.assetId] : null;
        if (!asset) {
          warnings.push({
            code: 'missing-asset',
            clipId: clip.id,
            message: `图片片段 "${clip.label || clip.id}" 引用的素材不存在。`,
          });
          continue;
        }
        const rel = `sb/${safeAssetName(asset.name, `${clip.source.assetId}.png`)}`;
        mediaRequests.push({ assetId: asset.id, path: rel });
        const srcW = asset.size?.w || frameW;
        const srcH = asset.size?.h || frameH;
        const built = buildCommonCommands(srcW, srcH);
        sprites.push({
          kind: 'sprite',
          clipId: clip.id,
          layer,
          origin: 'Centre',
          path: rel,
          x: built.x,
          y: built.y,
          commands: built.commands,
        });
      } else if (srcType === 'text') {
        const doc = clip.source.doc;
        const docSize = doc?.size || { w: frameW, h: frameH };
        const docW = docSize.w || frameW || 1;
        const docH = docSize.h || frameH || 1;
        const cls = classifyTypographyDoc(doc);
        const canSampleCamera = !cls.hasCameraAnim || (evalApi && typeof evalApi.typographyAt === 'function');
        const fullyTranslatable = cls.translatable && canSampleCamera;

        if (!fullyTranslatable) {
          const reason = !cls.translatable ? cls.reason : 'camera-without-eval';
          if (bakeMode === 'animation' && bundle) {
            makeAnimSpec(layer, tr.id, baseOpacity, clip.blend);
            warnings.push({
              code: 'typography-baked-animation',
              clipId: clip.id,
              message: `排版片段 "${clip.label || clip.id}" 含不可直译特性（${reason}），已回退 Animation 烘焙。`,
            });
            continue;
          }
          warnings.push({
            code: 'typography-non-translatable',
            clipId: clip.id,
            message: `排版片段 "${clip.label || clip.id}" 含不可直译特性（${reason}），已回退静态首帧。`,
          });
          if (!bundle) {
            warnings.push({
              code: 'typography-requires-bundle',
              clipId: clip.id,
              message: `排版片段 "${clip.label || clip.id}" 需要 ZIP 或目录模式才能光栅化导出 PNG。`,
            });
            continue;
          }
        }

        // 文档纯色背景板
        if (doc?.background?.kind === 'solid' && doc.background.color) {
          needsWhitePixel = true;
          const [br, bg, bb] = parseHexRgb(resolveThemeColorToken(doc.background.color, doc?.theme));
          const bgProj = projectDocPointToOsu(docW * 0.5, docH * 0.5, docW, docH, tf, pf, clip.fit || 'contain');
          const bgCmds = [
            ` C,0,${startMs},,${br},${bg},${bb}`,
            ` V,0,${startMs},,${fmtNum(docW * bgProj.scaleX, 4)},${fmtNum(docH * bgProj.scaleY, 4)}`,
          ];
          if (Math.abs(rot) > 0.0005) bgCmds.push(` R,0,${startMs},,${fmtNum(-rot, 4)}`);
          bgCmds.push(` F,0,${startMs},${endMs},${fmtNum(baseOpacity, 3)}`);
          if (clip.blend === 'add') bgCmds.push(` P,0,${startMs},${endMs},A`);
          sprites.push({
            kind: 'sprite',
            clipId: clip.id,
            layer,
            origin: 'Centre',
            path: PIXEL_REL_PATH,
            x: bgProj.x,
            y: bgProj.y,
            commands: bgCmds,
          });
        }

        const els = doc?.elements || [];
        const clipFit = clip.fit || 'contain';
        for (const w of cls.warnings || []) {
          warnings.push({ code: w.code, clipId: clip.id, message: w.message });
        }
        for (const el of els) {
          if (el.visible === false) continue;
          const fr = el.frame || el;
          const elW = Math.max(1, Number(fr.w) || 1);
          const elH = Math.max(1, Number(fr.h) || 1);
          const elCx = (Number(fr.x) || 0) + elW * 0.5;
          const elCy = (Number(fr.y) || 0) + elH * 0.5;
          const elBaseRot = Number(fr.rot) || 0;
          const elBaseOpacity = Number.isFinite(Number(el.opacity)) ? Math.max(0, Math.min(1, Number(el.opacity))) : 1;
          const tracks = fullyTranslatable ? (cls.elementMap.get(el.id) || []) : [];
          const lsTrack = fullyTranslatable ? cls.letterSpacingMap.get(el.id) : null;

          // letter-spacing 逐字符拆分为独立 Sprite + MX 动画（叠合元素自身变换与镜头采样）
          if (lsTrack && el.kind === 'text' && bundle) {
            const lines = extractStyledGlyphs(el);
            const lineHeightPx = (Number(el.style?.fontSize) || 48) * (Number(el.style?.lineHeight) || 1.2);
            const totalTextH = lines.length * lineHeightPx;
            const align = el.style?.align || 'left';
            const vAlign = el.style?.vAlign || 'top';
            const xTrackLs = tracks.find((t) => t.prop === 'x');
            const yTrackLs = tracks.find((t) => t.prop === 'y');
            const sxTrackLs = tracks.find((t) => t.prop === 'sx');
            const syTrackLs = tracks.find((t) => t.prop === 'sy');
            const rotTrackLs = tracks.find((t) => t.prop === 'rot');
            const opTrackLs = tracks.find((t) => t.prop === 'opacity');
            const hasElTransformAnim = Boolean(xTrackLs || yTrackLs || sxTrackLs || syTrackLs || rotTrackLs);
            const useCamLs = fullyTranslatable && cls.hasCameraAnim && evalApi && typeof evalApi.typographyAt === 'function';
            const needsFullSample = useCamLs || hasElTransformAnim;
            const baseYTop = vAlign === 'middle'
              ? (Number(fr.y) || 0) + (elH - totalTextH) * 0.5
              : vAlign === 'bottom'
                ? (Number(fr.y) || 0) + (elH - totalTextH)
                : (Number(fr.y) || 0);
            const lsSegs = buildTypoTrackSegments(lsTrack, startSec, endSec);
            const baseProjLs = projectDocPointToOsu(elCx, elCy, docW, docH, tf, pf, clipFit);
            const hasFlipXLs = Boolean(el.flipX) && !(sxTrackLs && sxTrackLs.keys.some((k) => k.v < 0));
            const hasFlipYLs = Boolean(el.flipY) && !(syTrackLs && syTrackLs.keys.some((k) => k.v < 0));
            let glyphIdx = 0;

            for (let li = 0; li < lines.length; li++) {
              const line = lines[li];
              const lineCy = baseYTop + (li + 0.5) * lineHeightPx;
              const canRefineX = !needsFullSample && Math.abs(elBaseRot) < 0.0005 && Math.abs(rot) < 0.0005;
              const groupChars = [];
              const charStartXAtLs = (lsVal) => {
                const totalW = line.reduce((s, g) => s + g.w, 0) + Math.max(0, line.length - 1) * lsVal;
                return align === 'center'
                  ? (Number(fr.x) || 0) + (elW - totalW) * 0.5
                  : align === 'right'
                    ? (Number(fr.x) || 0) + (elW - totalW)
                    : (Number(fr.x) || 0);
              };
              let prefixW = 0;
              for (let ci = 0; ci < line.length; ci++) {
                const g = line[ci];
                const curPrefix = prefixW;
                prefixW += g.w;
                if (g.isSpace) {
                  groupChars.push({ gPath: null, reqIndex: -1, w: g.w, isSpace: true });
                  continue;
                }

                const gPath = `sb/glyph_${safeFileStem(clip.id)}_${safeFileStem(el.id)}_${glyphIdx++}.png`;
                const gXAtLs = (lsVal) => charStartXAtLs(lsVal) + curPrefix + ci * lsVal + g.w * 0.5;
                const evalGlyphAt = (tAbs) => {
                  const localT = Math.max(0, Math.min(endSec - startSec, tAbs - startSec));
                  const lsVal = evalTrackListAtLocal([lsTrack], 'letter-spacing', localT, lsSegs[0]?.v0 ?? 0);
                  const dxEl = xTrackLs ? evalTrackListAtLocal(tracks, 'x', localT, 0) : 0;
                  const dyEl = yTrackLs ? evalTrackListAtLocal(tracks, 'y', localT, 0) : 0;
                  const sxEl = sxTrackLs ? evalTrackListAtLocal(tracks, 'sx', localT, 1) : 1;
                  const syEl = syTrackLs ? evalTrackListAtLocal(tracks, 'sy', localT, 1) : 1;
                  const dRotDeg = rotTrackLs ? evalTrackListAtLocal(tracks, 'rot', localT, 0) : 0;
                  const totalRotRad = elBaseRot + (dRotDeg * Math.PI) / 180;

                  // 绕元素中心施加缩放与旋转，再叠合位移与镜头视差
                  const ox = (gXAtLs(lsVal) - elCx) * sxEl;
                  const oy = (lineCy - elCy) * syEl;
                  const cosR = Math.cos(totalRotRad);
                  const sinR = Math.sin(totalRotRad);
                  let gx = elCx + ox * cosR - oy * sinR + dxEl;
                  let gy = elCy + ox * sinR + oy * cosR + dyEl;
                  let camSx = 1;
                  let camSy = 1;
                  if (useCamLs) {
                    const view = evalApi.typographyAt(clip.id, tAbs);
                    const ev = view?.elements?.find((item) => item.id === el.id);
                    if (ev && ev.frame) {
                      camSx = ev.frame.w / elW;
                      camSy = ev.frame.h / elH;
                      gx = ev.frame.x + (gx - (Number(fr.x) || 0)) * camSx;
                      gy = ev.frame.y + (gy - (Number(fr.y) || 0)) * camSy;
                    }
                  }
                  const p = projectDocPointToOsu(gx, gy, docW, docH, tf, pf, clipFit);
                  return {
                    x: p.x,
                    y: p.y,
                    sx: Math.abs(baseProjLs.scaleX * camSx * sxEl),
                    sy: Math.abs(baseProjLs.scaleY * camSy * syEl),
                    rot: totalRotRad - rot,
                  };
                };
                const initEval = evalGlyphAt(startSec);
                const gCmds = [];
                if (needsFullSample) {
                  const xSegsG = [];
                  const ySegsG = [];
                  const sxSegsG = [];
                  const sySegsG = [];
                  const rSegsG = [];
                  const stepsG = Math.min(8, Math.max(1, Math.ceil((endSec - startSec) * 4)));
                  for (let i = 0; i < stepsG; i++) {
                    const ta = startSec + ((endSec - startSec) * i) / stepsG;
                    const tb = startSec + ((endSec - startSec) * (i + 1)) / stepsG;
                    subdivideSegment(xSegsG, ta, tb, (t) => evalGlyphAt(t).x, 0.5, 3, 64);
                    subdivideSegment(ySegsG, ta, tb, (t) => evalGlyphAt(t).y, 0.5, 3, 64);
                    subdivideSegment(sxSegsG, ta, tb, (t) => evalGlyphAt(t).sx, 0.005, 3, 64);
                    subdivideSegment(sySegsG, ta, tb, (t) => evalGlyphAt(t).sy, 0.005, 3, 64);
                    subdivideSegment(rSegsG, ta, tb, (t) => evalGlyphAt(t).rot, 0.005, 3, 64);
                  }
                  for (const seg of xSegsG) {
                    gCmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 2)},${fmtNum(seg.v1, 2)}`);
                  }
                  for (const seg of ySegsG) {
                    gCmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 2)},${fmtNum(seg.v1, 2)}`);
                  }
                  const sSteps = Math.max(sxSegsG.length, sySegsG.length);
                  for (let i = 0; i < sSteps; i++) {
                    const xs = sxSegsG[Math.min(i, sxSegsG.length - 1)];
                    const ys = sySegsG[Math.min(i, sySegsG.length - 1)];
                    if (Math.abs(xs.v0 - ys.v0) < 0.0005 && Math.abs(xs.v1 - ys.v1) < 0.0005) {
                      gCmds.push(` S,${xs.easing},${fmtMs(xs.t0, offsetMs)},${fmtMs(xs.t1, offsetMs)},${fmtNum(xs.v0, 4)},${fmtNum(xs.v1, 4)}`);
                    } else {
                      gCmds.push(` V,${xs.easing},${fmtMs(xs.t0, offsetMs)},${fmtMs(xs.t1, offsetMs)},${fmtNum(xs.v0, 4)},${fmtNum(ys.v0, 4)},${fmtNum(xs.v1, 4)},${fmtNum(ys.v1, 4)}`);
                    }
                  }
                  if (rSegsG.some((s) => Math.abs(s.v0) > 0.0005 || Math.abs(s.v1) > 0.0005)) {
                    for (const seg of rSegsG) {
                      gCmds.push(` R,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 4)},${fmtNum(seg.v1, 4)}`);
                    }
                  }
                } else {
                  for (const seg of lsSegs) {
                    const p0 = projectDocPointToOsu(gXAtLs(seg.v0), lineCy, docW, docH, tf, pf, clipFit);
                    const p1 = projectDocPointToOsu(gXAtLs(seg.v1), lineCy, docW, docH, tf, pf, clipFit);
                    gCmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(p0.x, 2)},${fmtNum(p1.x, 2)}`);
                  }
                  if (Math.abs(baseProjLs.scaleX - baseProjLs.scaleY) < 0.0005) {
                    if (Math.abs(baseProjLs.scaleX - 1) > 0.0005) gCmds.push(` S,0,${startMs},,${fmtNum(baseProjLs.scaleX, 4)}`);
                  } else {
                    gCmds.push(` V,0,${startMs},,${fmtNum(baseProjLs.scaleX, 4)},${fmtNum(baseProjLs.scaleY, 4)}`);
                  }
                  const gRot = elBaseRot - rot;
                  if (Math.abs(gRot) > 0.0005) gCmds.push(` R,0,${startMs},,${fmtNum(gRot, 4)}`);
                }
                if (opTrackLs) {
                  const opMul = elBaseOpacity * baseOpacity;
                  for (const seg of buildTypoTrackSegments(opTrackLs, startSec, endSec)) {
                    gCmds.push(` F,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(Math.max(0, Math.min(1, seg.v0 * opMul)), 3)},${fmtNum(Math.max(0, Math.min(1, seg.v1 * opMul)), 3)}`);
                  }
                } else {
                  gCmds.push(` F,0,${startMs},${endMs},${fmtNum(elBaseOpacity * baseOpacity, 3)}`);
                }
                if (hasFlipXLs) gCmds.push(` P,0,${startMs},${endMs},H`);
                if (hasFlipYLs) gCmds.push(` P,0,${startMs},${endMs},V`);
                if (clip.blend === 'add') gCmds.push(` P,0,${startMs},${endMs},A`);
                const spriteObj = {
                  kind: 'sprite',
                  clipId: clip.id,
                  elementId: el.id,
                  layer,
                  origin: 'Centre',
                  path: gPath,
                  x: initEval.x,
                  y: initEval.y,
                  commands: gCmds,
                };
                sprites.push(spriteObj);
                const reqIndex = glyphRequests.length;
                glyphRequests.push({
                  path: gPath,
                  ch: g.ch,
                  color: g.color,
                  fontFamily: g.fontFamily,
                  fontSize: g.fontSize,
                  fontWeight: g.fontWeight,
                  fontStyle: g.fontStyle,
                  strokeColor: el.glyphStroke?.color || '',
                  strokeWidth: Number(el.glyphStroke?.width) || 0,
                });
                groupChars.push({ gPath, reqIndex, sprite: spriteObj, w: g.w, isSpace: false });
              }
              if (canRefineX && groupChars.some((c) => !c.isSpace)) {
                glyphGroups.push({
                  align,
                  frameX: Number(fr.x) || 0,
                  elW,
                  lineCy,
                  docW,
                  docH,
                  tf,
                  pf,
                  clipFit,
                  lsSegs,
                  offsetMs,
                  chars: groupChars,
                });
              }
            }
            continue;
          }

          if (el.blend && el.blend !== 'normal') {
            warnings.push({
              code: 'unsupported-element-blend',
              clipId: clip.id,
              message: `排版元素 "${el.name || el.id}" 使用混合模式 ${el.blend}，.osb 不支持该模式。`,
            });
          }

          const hasOpTrack = tracks.some((t) => t.prop === 'opacity');
          if (elBaseOpacity <= 1e-6 && !hasOpTrack) continue;

          const reusableImg = isReusableImageElement(el, project);
          const reusableSolid = !reusableImg && isReusableSolidRect(el);
          if (!reusableImg && !reusableSolid && !bundle) {
            warnings.push({
              code: 'typography-requires-bundle',
              clipId: clip.id,
              message: `排版元素 "${el.name || el.id}" 需要 ZIP 或目录模式才能光栅化导出 PNG。`,
            });
            continue;
          }

          const baseProj = projectDocPointToOsu(elCx, elCy, docW, docH, tf, pf, clipFit);
          let spritePath = '';
          let srcScaleX = baseProj.scaleX;
          let srcScaleY = baseProj.scaleY;
          let needsRaster = false;

          if (reusableImg) {
            const asset = project.assets[el.assetId];
            spritePath = `sb/${safeAssetName(asset.name, `${el.assetId}.png`)}`;
            mediaRequests.push({ assetId: asset.id, path: spritePath });
            const natW = asset.size?.w > 0 ? asset.size.w : elW;
            const natH = asset.size?.h > 0 ? asset.size.h : elH;
            let fitX = elW / natW;
            let fitY = elH / natH;
            if (el.fit === 'contain') {
              const u = Math.min(fitX, fitY);
              fitX = u;
              fitY = u;
            } else if (el.fit === 'cover') {
              const u = Math.max(fitX, fitY);
              fitX = u;
              fitY = u;
            } else if (el.fit === 'none') {
              fitX = 1;
              fitY = 1;
            }
            srcScaleX = fitX * baseProj.scaleX;
            srcScaleY = fitY * baseProj.scaleY;
          } else if (reusableSolid) {
            needsWhitePixel = true;
            spritePath = PIXEL_REL_PATH;
            srcScaleX = elW * baseProj.scaleX;
            srcScaleY = elH * baseProj.scaleY;
          } else {
            spritePath = `sb/typo_${safeFileStem(clip.id)}_${safeFileStem(el.id)}.png`;
            needsRaster = true;
          }

          const cmds = [];
          if (reusableSolid) {
            const [r, g, b] = parseHexRgb(resolveThemeColorToken(el.fill.color, doc?.theme));
            cmds.push(` C,0,${startMs},,${r},${g},${b}`);
          }

          const xTrack = tracks.find((t) => t.prop === 'x');
          const yTrack = tracks.find((t) => t.prop === 'y');
          const rotTrack = tracks.find((t) => t.prop === 'rot');
          const sxTrack = tracks.find((t) => t.prop === 'sx');
          const syTrack = tracks.find((t) => t.prop === 'sy');
          const opTrack = tracks.find((t) => t.prop === 'opacity');

          const useCamera = fullyTranslatable && cls.hasCameraAnim && evalApi && typeof evalApi.typographyAt === 'function';
          const evalElFrameAt = (tAbs) => {
            const localT = Math.max(0, Math.min(endSec - startSec, tAbs - startSec));
            let cx = elCx;
            let cy = elCy;
            let fw = elW;
            let fh = elH;
            let fRot = elBaseRot;
            if (useCamera) {
              const view = evalApi.typographyAt(clip.id, tAbs);
              const ev = view?.elements?.find((item) => item.id === el.id);
              if (ev && ev.frame) {
                cx = ev.frame.x + ev.frame.w * 0.5;
                cy = ev.frame.y + ev.frame.h * 0.5;
                fw = Math.max(1, ev.frame.w);
                fh = Math.max(1, ev.frame.h);
                fRot = Number(ev.frame.rot) || 0;
              }
            }
            const dx = xTrack ? evalTrackListAtLocal(tracks, 'x', localT, 0) : 0;
            const dy = yTrack ? evalTrackListAtLocal(tracks, 'y', localT, 0) : 0;
            const sxf = sxTrack ? evalTrackListAtLocal(tracks, 'sx', localT, 1) : 1;
            const syf = syTrack ? evalTrackListAtLocal(tracks, 'sy', localT, 1) : 1;
            const dRotDeg = rotTrack ? evalTrackListAtLocal(tracks, 'rot', localT, 0) : 0;
            const pOsu = projectDocPointToOsu(cx + dx, cy + dy, docW, docH, tf, pf, clipFit);
            return {
              x: pOsu.x,
              y: pOsu.y,
              sx: Math.abs(srcScaleX * (fw / elW) * sxf),
              sy: Math.abs(srcScaleY * (fh / elH) * syf),
              rot: fRot - rot + (dRotDeg * Math.PI) / 180,
            };
          };

          if (useCamera) {
            const xSegs = [];
            const ySegs = [];
            const sSegs = [];
            const sySegs = [];
            const rSegs = [];
            const initialSteps = Math.min(8, Math.max(1, Math.ceil((endSec - startSec) * 4)));
            for (let i = 0; i < initialSteps; i++) {
              const ta = startSec + ((endSec - startSec) * i) / initialSteps;
              const tb = startSec + ((endSec - startSec) * (i + 1)) / initialSteps;
              subdivideSegment(xSegs, ta, tb, (t) => evalElFrameAt(t).x, 0.5, 3, 64);
              subdivideSegment(ySegs, ta, tb, (t) => evalElFrameAt(t).y, 0.5, 3, 64);
              subdivideSegment(sSegs, ta, tb, (t) => evalElFrameAt(t).sx, 0.005, 3, 64);
              subdivideSegment(sySegs, ta, tb, (t) => evalElFrameAt(t).sy, 0.005, 3, 64);
              subdivideSegment(rSegs, ta, tb, (t) => evalElFrameAt(t).rot, 0.005, 3, 64);
            }
            for (const seg of xSegs) {
              cmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 2)},${fmtNum(seg.v1, 2)}`);
            }
            for (const seg of ySegs) {
              cmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 2)},${fmtNum(seg.v1, 2)}`);
            }
            const steps = Math.max(sSegs.length, sySegs.length);
            for (let i = 0; i < steps; i++) {
              const xs = sSegs[Math.min(i, sSegs.length - 1)];
              const ys = sySegs[Math.min(i, sySegs.length - 1)];
              cmds.push(` V,${xs.easing},${fmtMs(xs.t0, offsetMs)},${fmtMs(xs.t1, offsetMs)},${fmtNum(xs.v0, 4)},${fmtNum(ys.v0, 4)},${fmtNum(xs.v1, 4)},${fmtNum(ys.v1, 4)}`);
            }
            if (rSegs.some((s) => Math.abs(s.v0) > 0.0005 || Math.abs(s.v1) > 0.0005)) {
              for (const seg of rSegs) {
                cmds.push(` R,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(seg.v0, 4)},${fmtNum(seg.v1, 4)}`);
              }
            }
          } else {
            // 位移 MX / MY（若 clip.transform.rot 非零且存在位移轨道，按旋转投影后的坐标输出）
            if (xTrack && !yTrack && Math.abs(rot) < 0.0005) {
              for (const seg of buildTypoTrackSegments(xTrack, startSec, endSec)) {
                const px0 = projectDocPointToOsu(elCx + seg.v0, elCy, docW, docH, tf, pf, clipFit).x;
                const px1 = projectDocPointToOsu(elCx + seg.v1, elCy, docW, docH, tf, pf, clipFit).x;
                cmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(px0, 2)},${fmtNum(px1, 2)}`);
              }
            } else if (yTrack && !xTrack && Math.abs(rot) < 0.0005) {
              for (const seg of buildTypoTrackSegments(yTrack, startSec, endSec)) {
                const py0 = projectDocPointToOsu(elCx, elCy + seg.v0, docW, docH, tf, pf, clipFit).y;
                const py1 = projectDocPointToOsu(elCx, elCy + seg.v1, docW, docH, tf, pf, clipFit).y;
                cmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(py0, 2)},${fmtNum(py1, 2)}`);
              }
            } else if (xTrack || yTrack) {
              const xSegs = xTrack ? buildTypoTrackSegments(xTrack, startSec, endSec) : [];
              const ySegs = yTrack ? buildTypoTrackSegments(yTrack, startSec, endSec) : [];
              if (Math.abs(rot) < 0.0005) {
                for (const seg of xSegs) {
                  const px0 = projectDocPointToOsu(elCx + seg.v0, elCy, docW, docH, tf, pf, clipFit).x;
                  const px1 = projectDocPointToOsu(elCx + seg.v1, elCy, docW, docH, tf, pf, clipFit).x;
                  cmds.push(` MX,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(px0, 2)},${fmtNum(px1, 2)}`);
                }
                for (const seg of ySegs) {
                  const py0 = projectDocPointToOsu(elCx, elCy + seg.v0, docW, docH, tf, pf, clipFit).y;
                  const py1 = projectDocPointToOsu(elCx, elCy + seg.v1, docW, docH, tf, pf, clipFit).y;
                  cmds.push(` MY,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(py0, 2)},${fmtNum(py1, 2)}`);
                }
              } else {
                const steps = Math.max(xSegs.length, ySegs.length);
                for (let i = 0; i < steps; i++) {
                  const xs = xSegs[Math.min(i, xSegs.length - 1)];
                  const ys = ySegs[Math.min(i, ySegs.length - 1)];
                  const ref = xs || ys;
                  const p0 = projectDocPointToOsu(elCx + (xs ? xs.v0 : 0), elCy + (ys ? ys.v0 : 0), docW, docH, tf, pf, clipFit);
                  const p1 = projectDocPointToOsu(elCx + (xs ? xs.v1 : 0), elCy + (ys ? ys.v1 : 0), docW, docH, tf, pf, clipFit);
                  cmds.push(` M,${ref.easing},${fmtMs(ref.t0, offsetMs)},${fmtMs(ref.t1, offsetMs)},${fmtNum(p0.x, 2)},${fmtNum(p0.y, 2)},${fmtNum(p1.x, 2)},${fmtNum(p1.y, 2)}`);
                }
              }
            }

            // 缩放 S / V
            if (sxTrack || syTrack) {
              const sxSegs = sxTrack ? buildTypoTrackSegments(sxTrack, startSec, endSec) : [];
              const sySegs = syTrack ? buildTypoTrackSegments(syTrack, startSec, endSec) : [];
              const steps = Math.max(sxSegs.length, sySegs.length);
              for (let i = 0; i < steps; i++) {
                const xs = sxSegs[Math.min(i, sxSegs.length - 1)];
                const ys = sySegs[Math.min(i, sySegs.length - 1)];
                const ref = xs || ys;
                const vx0 = Math.abs(srcScaleX * (xs ? xs.v0 : 1));
                const vx1 = Math.abs(srcScaleX * (xs ? xs.v1 : 1));
                const vy0 = Math.abs(srcScaleY * (ys ? ys.v0 : 1));
                const vy1 = Math.abs(srcScaleY * (ys ? ys.v1 : 1));
                cmds.push(` V,${ref.easing},${fmtMs(ref.t0, offsetMs)},${fmtMs(ref.t1, offsetMs)},${fmtNum(vx0, 4)},${fmtNum(vy0, 4)},${fmtNum(vx1, 4)},${fmtNum(vy1, 4)}`);
              }
            } else if (Math.abs(srcScaleX - srcScaleY) < 0.0005 && !reusableSolid) {
              if (Math.abs(srcScaleX - 1) > 0.0005) cmds.push(` S,0,${startMs},,${fmtNum(srcScaleX, 4)}`);
            } else {
              cmds.push(` V,0,${startMs},,${fmtNum(srcScaleX, 4)},${fmtNum(srcScaleY, 4)}`);
            }

            // 旋转 R（fullyTranslatable 的静图已传 static:true 剥离旋转，须在此补回 elBaseRot）
            const staticRotRad = (needsRaster && !fullyTranslatable ? 0 : elBaseRot) - rot;
            if (rotTrack) {
              for (const seg of buildTypoTrackSegments(rotTrack, startSec, endSec)) {
                const r0 = elBaseRot - rot + (seg.v0 * Math.PI) / 180;
                const r1 = elBaseRot - rot + (seg.v1 * Math.PI) / 180;
                cmds.push(` R,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(r0, 4)},${fmtNum(r1, 4)}`);
              }
            } else if (Math.abs(staticRotRad) > 0.0005) {
              cmds.push(` R,0,${startMs},,${fmtNum(staticRotRad, 4)}`);
            }
          }

          // 不透明度 F（光栅化静图使用 static: true，opacity 已归 1，因此统一乘以 elBaseOpacity * baseOpacity）
          if (opTrack) {
            const opMul = elBaseOpacity * baseOpacity;
            for (const seg of buildTypoTrackSegments(opTrack, startSec, endSec)) {
              const o0 = Math.max(0, Math.min(1, seg.v0 * opMul));
              const o1 = Math.max(0, Math.min(1, seg.v1 * opMul));
              cmds.push(` F,${seg.easing},${fmtMs(seg.t0, offsetMs)},${fmtMs(seg.t1, offsetMs)},${fmtNum(o0, 3)},${fmtNum(o1, 3)}`);
            }
          } else {
            const effOp = needsRaster && !fullyTranslatable ? baseOpacity : elBaseOpacity * baseOpacity;
            cmds.push(` F,0,${startMs},${endMs},${fmtNum(effOp, 3)}`);
          }

          // 翻转 H / V 与加法混合 A
          const hasFlipX = Boolean(el.flipX) && !(sxTrack && sxTrack.keys.some((k) => k.v < 0));
          const hasFlipY = Boolean(el.flipY) && !(syTrack && syTrack.keys.some((k) => k.v < 0));
          if (hasFlipX) cmds.push(` P,0,${startMs},${endMs},H`);
          if (hasFlipY) cmds.push(` P,0,${startMs},${endMs},V`);
          if (clip.blend === 'add') cmds.push(` P,0,${startMs},${endMs},A`);

          sprites.push({
            kind: 'sprite',
            clipId: clip.id,
            elementId: el.id,
            layer,
            origin: 'Centre',
            path: spritePath,
            x: baseProj.x,
            y: baseProj.y,
            commands: cmds,
          });
          if (needsRaster) {
            typographyRequests.push({
              clipId: clip.id,
              elementId: el.id,
              docSize,
              transform: tf,
              fit: clipFit,
              pf,
              elCx,
              elCy,
              static: fullyTranslatable,
              path: spritePath,
            });
          }
        }
      } else if (srcType === 'subtitle') {
        if (!bundle) {
          warnings.push({
            code: 'subtitle-requires-bundle',
            clipId: clip.id,
            message: `字幕片段 "${clip.label || clip.id}" 需要 ZIP 或目录模式才能光栅化导出 PNG。`,
          });
          continue;
        }
        const subPath = `sb/sub_${safeFileStem(clip.id)}.png`;
        // 按故事版画布分辨率（854×480 / 640×480）光栅化字幕，无需再写缩放指令。
        const cmds = [` F,0,${startMs},${endMs},${fmtNum(baseOpacity, 3)}`];
        if (clip.blend === 'add') cmds.push(` P,0,${startMs},${endMs},A`);
        sprites.push({
          kind: 'sprite',
          clipId: clip.id,
          layer,
          origin: 'Centre',
          path: subPath,
          x: 320,
          y: 240,
          commands: cmds,
        });
        subtitleRequests.push({
          clipId: clip.id,
          trackId: tr.id,
          tMid: startSec + (endSec - startSec) * 0.5,
          size: { w: pf.width, h: pf.height },
          path: subPath,
        });
      }
    }
  });

  if (exportSamples) {
    for (const tr of audioTracks) {
      if (tr.enabled === false) continue;
      for (const clip of tr.clips || []) {
        if (clip.hidden === true || clip.kind !== 'audio') continue;
        const asset = project.assets ? project.assets[clip.assetId] : null;
        if (!asset) continue;
        const rel = `sb/${safeAssetName(asset.name, `${clip.assetId}.wav`)}`;
        mediaRequests.push({ assetId: asset.id, path: rel });
        samples.push({
          clipId: clip.id,
          timeMs: fmtMs(clip.start, offsetMs),
          layer: 0,
          path: rel,
          volume: gainDbToOsuVolume(clip.gainDb),
        });
      }
    }
  }

  return {
    playfield: pf.mode,
    needsWhitePixel,
    sprites,
    samples,
    mediaRequests,
    typographyRequests,
    glyphRequests,
    glyphGroups,
    fxRequests,
    subtitleRequests,
    stillRequests,
    animationRequests,
    warnings,
    stats: {
      spriteCount: sprites.length,
      sampleCount: samples.length,
      animationCount: animationRequests.length,
      warningCount: warnings.length,
    },
  };
}

/**
 * 第二阶段：将 `planOsb` 结果序列化为标准 `.osb` 文本。
 */
export function emitOsb(plan) {
  const lines = [
    '[Events]',
    '//Background and Video events',
  ];

  const layers = ['Background', 'Fail', 'Pass', 'Foreground', 'Overlay'];
  for (const layer of layers) {
    lines.push(`//Storyboard Layer ${layers.indexOf(layer)} (${layer})`);
    for (const sp of plan.sprites) {
      if (sp.layer !== layer) continue;
      if (sp.kind === 'animation') {
        lines.push(
          `Animation,${sp.layer},${sp.origin},"${sp.path}",${fmtNum(sp.x, 2)},${fmtNum(sp.y, 2)},${sp.frameCount},${sp.frameDelay},${sp.loopType || 'LoopOnce'}`
        );
      } else {
        lines.push(`Sprite,${sp.layer},${sp.origin},"${sp.path}",${fmtNum(sp.x, 2)},${fmtNum(sp.y, 2)}`);
      }
      for (const cmd of sp.commands) lines.push(cmd);
    }
  }

  lines.push('//Storyboard Sound Samples');
  for (const smp of plan.samples) {
    lines.push(`Sample,${smp.timeMs},${smp.layer},"${smp.path}",${smp.volume}`);
  }
  lines.push('');
  return lines.join('\r\n');
}

/* ----------------------------------------------------- 浮动面板 UI */

function renderOsuPanel(host, api) {
  const style = document.createElement('style');
  style.textContent = `
    :host { font-family: var(--font-ui, system-ui, sans-serif); font-size: var(--fs-sm, 11px); line-height: 1.4; color: var(--text-primary); }
    .wrap { padding: var(--sp-4, 8px); display: flex; flex-direction: column; gap: var(--sp-3, 6px); height: 100%; box-sizing: border-box; }
    .card { border: 1px solid var(--border); border-radius: var(--radius-sm, 4px); background: var(--surface-2); padding: var(--sp-3, 6px) var(--sp-4, 8px); display: flex; flex-direction: column; gap: var(--sp-2, 4px); }
    .row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3, 6px); }
    .title { font-weight: 600; font-size: var(--fs-sm, 11px); color: var(--text-primary); }
    .muted { color: var(--text-muted); font-size: var(--fs-xs, 10px); }
    .mono { font-family: var(--font-mono, monospace); font-size: var(--fs-xs, 10px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .list { display: flex; flex-direction: column; gap: var(--sp-2, 4px); max-height: 140px; overflow: auto; }
    .item { display: flex; flex-direction: column; gap: var(--sp-1, 2px); padding-top: var(--sp-2, 4px); border-top: 1px solid var(--border); }
    .controls { display: flex; align-items: center; gap: var(--sp-2, 4px); }
    select, button { font-family: inherit; font-size: var(--fs-sm, 11px); height: var(--control-h, 22px); box-sizing: border-box; border-radius: var(--radius-sm, 4px); }
    select { flex: 1; min-width: 0; border: 1px solid var(--border-control, var(--border)); background: var(--surface-1); color: var(--text-primary); padding: 0 var(--sp-2, 4px); }
    button { border: 1px solid var(--border-control, var(--border)); background: var(--surface-1); color: var(--text-secondary); padding: 0 var(--sp-4, 8px); cursor: pointer; flex-shrink: 0; }
    button:hover:not(:disabled) { background: var(--surface-hover); color: var(--text-primary); }
    button:disabled { opacity: .45; cursor: default; }
    button.primary { background: var(--accent); border-color: var(--accent-border, var(--accent)); color: var(--accent-on); }
    button.primary:hover:not(:disabled) { filter: brightness(1.06); color: var(--accent-on); }
  `;
  const wrap = document.createElement('div');
  wrap.className = 'wrap';
  host.append(style, wrap);

  const render = () => {
    const snap = api.project.snapshot();
    const rawPending = api.state.get(RELINK_STATE_KEY);
    const pending = Array.isArray(rawPending) ? rawPending : [];
    const assets = api.assets.list();
    const matcher = createAssetMatcher(api);
    const plan = snap ? planOsb(snap, { playfield: 'widescreen', bakeMode: 'skip', bundle: true }) : null;

    wrap.innerHTML = '';

    const gridCard = document.createElement('div');
    gridCard.className = 'card';
    gridCard.innerHTML = `
      <div class="row"><span class="title">节拍网格</span><span class="muted">${snap ? `${snap.beatGrid?.bpm ?? 120} BPM` : '-'}</span></div>
      <div class="muted">${snap ? `偏移 ${snap.beatGrid?.offset ?? 0}s · 标记 ${snap.beatMarks?.length ?? 0} · 分段 ${snap.sections?.length ?? 0}` : '无工程'}</div>
    `;
    wrap.append(gridCard);

    const planCard = document.createElement('div');
    planCard.className = 'card';
    planCard.innerHTML = `
      <div class="row"><span class="title">.osb 预估</span><span class="muted">${plan ? `${plan.stats.spriteCount} Sprite` : '-'}</span></div>
      <div class="muted">${plan ? `告警 ${plan.stats.warningCount} 条` : ''}</div>
    `;
    wrap.append(planCard);

    const relinkCard = document.createElement('div');
    relinkCard.className = 'card';
    const header = document.createElement('div');
    header.className = 'row';
    header.innerHTML = `<span class="title">待重连素材</span><span class="muted">${pending.length} 项</span>`;
    const btn = document.createElement('button');
    btn.className = 'primary';
    btn.textContent = '重连';
    btn.disabled = pending.length === 0;
    btn.addEventListener('click', async () => {
      try {
        const res = await relinkPending(api);
        api.ui.notify(`已重连 ${res.relinked} 项，剩余 ${res.remaining} 项`, res.relinked > 0 ? 'success' : 'info');
        render();
      } catch (err) {
        api.ui.notify(String(err), 'error');
      }
    });
    header.append(btn);
    relinkCard.append(header);

    if (pending.length > 0) {
      const groups = new Map();
      for (const item of pending) {
        const key = item.refName || '';
        if (!groups.has(key)) groups.set(key, { refName: key, type: item.type, count: 0 });
        groups.get(key).count++;
      }
      const listEl = document.createElement('div');
      listEl.className = 'list';
      for (const g of groups.values()) {
        const row = document.createElement('div');
        row.className = 'item';
        const label = document.createElement('div');
        label.className = 'row';
        label.innerHTML = `<span class="mono" title="${g.refName.replace(/"/g, '&quot;')}">${g.refName.replace(/[<>&]/g, '')}</span><span class="muted">${g.type === 'audio' ? '音频' : '图片'} ×${g.count}</span>`;
        const ctrl = document.createElement('div');
        ctrl.className = 'controls';
        const sel = document.createElement('select');
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '选择素材池条目…';
        sel.append(emptyOpt);
        const autoHit = matcher.find(g.refName);
        for (const a of assets) {
          const ok = g.type === 'audio'
            ? (a.kind === 'audio' || (a.kind === 'video' && a.hasAudio !== false))
            : a.kind === 'image';
          if (!ok) continue;
          const opt = document.createElement('option');
          opt.value = a.id;
          opt.textContent = a.name;
          if (autoHit && autoHit.id === a.id) opt.selected = true;
          sel.append(opt);
        }
        const oneBtn = document.createElement('button');
        oneBtn.textContent = '替换';
        oneBtn.addEventListener('click', async () => {
          if (!sel.value) return;
          try {
            const res = await relinkPending(api, { [g.refName]: sel.value });
            api.ui.notify(`已重连 ${res.relinked} 项，剩余 ${res.remaining} 项`, res.relinked > 0 ? 'success' : 'info');
            render();
          } catch (err) {
            api.ui.notify(String(err), 'error');
          }
        });
        ctrl.append(sel, oneBtn);
        row.append(label, ctrl);
        listEl.append(row);
      }
      relinkCard.append(listEl);
    }
    wrap.append(relinkCard);
  };

  render();
  const offProj = api.on('project', render);
  const offTheme = api.on('theme', render);
  return () => {
    offProj();
    offTheme();
  };
}

/* ----------------------------------------------------- 插件清单导出 */

export const plugin = {
  format: 'artmatic-plugin',
  apiVersion: 5,
  id: 'example-osu-storyboard',
  name: 'osu! 谱面与故事版',
  version: '1.0.0',
  author: 'Artmatic Examples',
  description: '导入 .osu 谱面时间轴并导出 .osb 故事版与素材包。',
  permissions: ['timeline:write', 'typography:write', 'export:fs', 'import:file'],

  panels: [
    {
      id: 'osu-panel',
      name: 'osu! 故事版',
      icon: 'music',
      kind: 'float',
      width: 300,
      height: 320,
      render: renderOsuPanel,
    },
  ],

  actions: [
    {
      id: 'plan-osb',
      name: '规划 .osb 导出',
      desc: '返回 Sprite 数量、告警与预计文件数。',
      params: [
        {
          key: 'playfield',
          labelKey: '坐标系',
          type: 'select',
          defaultValue: 'widescreen',
          options: [
            { value: 'widescreen', labelKey: '宽屏 854×480' },
            { value: 'standard', labelKey: '标准 640×480' },
          ],
        },
        {
          key: 'bakeMode',
          labelKey: '生成式/视频片段',
          type: 'select',
          defaultValue: 'skip',
          options: [
            { value: 'skip', labelKey: '跳过并告警' },
            { value: 'animation', labelKey: '烘焙 Animation' },
          ],
        },
      ],
      run(api, args) {
        const snap = api.project.snapshot();
        if (!snap) throw new Error('No active project');
        const plan = planOsb(snap, {
          playfield: args.playfield,
          bakeMode: args.bakeMode,
          bundle: true,
          evalApi: api.eval,
        });
        return {
          playfield: plan.playfield,
          stats: plan.stats,
          warnings: plan.warnings,
          needsWhitePixel: plan.needsWhitePixel,
        };
      },
    },
    {
      id: 'parse-osu',
      name: '解析 .osu 文本',
      desc: '预览 BPM、书签、Kiai 与 Break 区间。',
      params: [
        {
          key: 'text',
          labelKey: '.osu 内容',
          type: 'text',
          defaultValue: '',
        },
      ],
      run(_api, args) {
        const parsed = parseOsuBeatmap(String(args.text || ''));
        return {
          metadata: parsed.metadata,
          primaryBeatGrid: parsed.primaryBeatGrid,
          background: parsed.background,
          audioFilename: parsed.general.audioFilename,
          bookmarksCount: parsed.bookmarksMs.length,
          kiaiRanges: parsed.kiaiRanges,
          breaks: parsed.breaks,
          hitObjectsCount: parsed.hitObjects.length,
        };
      },
    },
    {
      id: 'parse-osb',
      name: '解析 .osb 文本',
      desc: '预览变量、精灵、循环展开与触发器告警。',
      params: [
        {
          key: 'text',
          labelKey: '.osb 内容',
          type: 'text',
          defaultValue: '',
        },
      ],
      run(_api, args) {
        const parsed = parseOsb(String(args.text || ''));
        return {
          variables: parsed.variables,
          stats: parsed.stats,
          warnings: parsed.warnings,
        };
      },
    },
    {
      id: 'relink',
      name: '重连缺失素材',
      desc: '按文件名匹配素材池并恢复占位背景或音频。',
      params: [],
      async run(api) {
        return relinkPending(api);
      },
    },
  ],

  exporters: [
    {
      id: 'export-osb',
      name: 'osu! Storyboard (.osb)',
      desc: '导出 .osb 脚本及配套 sb/ 素材。',
      extensions: ['.osb'],
      outputModes: ['file', 'zip', 'directory'],
      params: [
        {
          key: 'playfield',
          labelKey: '坐标系',
          type: 'select',
          defaultValue: 'widescreen',
          options: [
            { value: 'widescreen', labelKey: '宽屏 854×480' },
            { value: 'standard', labelKey: '标准 640×480' },
          ],
        },
        {
          key: 'audioOffsetMs',
          labelKey: '音频偏移 (ms)',
          type: 'range',
          defaultValue: 0,
          min: -5000,
          max: 5000,
          step: 1,
        },
        {
          key: 'bakeMode',
          labelKey: '生成式/视频片段',
          type: 'select',
          defaultValue: 'skip',
          options: [
            { value: 'skip', labelKey: '跳过并告警' },
            { value: 'animation', labelKey: '烘焙 Animation' },
          ],
        },
        {
          key: 'bakeFps',
          labelKey: '烘焙帧率',
          type: 'select',
          defaultValue: '8',
          options: [
            { value: '4', labelKey: '4 fps' },
            { value: '8', labelKey: '8 fps' },
            { value: '12', labelKey: '12 fps' },
            { value: '15', labelKey: '15 fps' },
          ],
        },
        {
          key: 'bakeSize',
          labelKey: '烘焙分辨率',
          type: 'select',
          defaultValue: '480x270',
          options: [
            { value: '320x180', labelKey: '320×180' },
            { value: '480x270', labelKey: '480×270' },
            { value: '640x360', labelKey: '640×360' },
            { value: '854x480', labelKey: '854×480' },
          ],
        },
        {
          key: 'exportSamples',
          labelKey: '导出音频 Sample',
          type: 'checkbox',
          defaultValue: 0,
        },
      ],
      preflight(api, args) {
        const snap = api.project.snapshot();
        if (!snap) return { warnings: [{ code: 'no-project', message: '无当前工程' }], estimatedFiles: 0 };
        const plan = planOsb(snap, {
          playfield: args.playfield,
          audioOffsetMs: args.audioOffsetMs,
          bakeMode: args.bakeMode,
          bakeFps: args.bakeFps,
          bakeSize: args.bakeSize,
          exportSamples: Boolean(args.exportSamples),
          bundle: true,
          evalApi: api.eval,
        });
        const animFrames = plan.animationRequests.reduce((sum, r) => sum + r.frameTimes.length, 0);
        const estimatedFiles =
          1 +
          (plan.needsWhitePixel ? 1 : 0) +
          new Set(plan.mediaRequests.map((m) => m.path)).size +
          plan.typographyRequests.length +
          plan.subtitleRequests.length +
          plan.stillRequests.length +
          animFrames;
        return {
          warnings: plan.warnings,
          estimatedFiles,
        };
      },
      async run(api, args, ctx) {
        const snap = api.project.snapshot();
        if (!snap) throw new Error('No active project');
        const bundle = ctx.output.mode !== 'file';
        const stem = safeFileStem(snap.name);
        const plan = planOsb(snap, {
          playfield: args.playfield,
          audioOffsetMs: args.audioOffsetMs,
          bakeMode: args.bakeMode,
          bakeFps: args.bakeFps,
          bakeSize: args.bakeSize,
          exportSamples: Boolean(args.exportSamples),
          bundle,
          evalApi: ctx.eval,
        });

        const entries = [];
        const writtenPaths = new Set();
        const pushEntry = (path, data) => {
          if (writtenPaths.has(path)) return;
          writtenPaths.add(path);
          entries.push({ path, data });
        };

        const totalSteps =
          1 +
          (bundle && plan.needsWhitePixel ? 1 : 0) +
          (bundle ? plan.mediaRequests.length : 0) +
          (bundle ? plan.fxRequests.length : 0) +
          (bundle ? plan.glyphRequests.length : 0) +
          (bundle ? plan.typographyRequests.length : 0) +
          (bundle ? plan.subtitleRequests.length : 0) +
          (bundle ? plan.stillRequests.length : 0) +
          (bundle ? plan.animationRequests.reduce((s, r) => s + r.frameTimes.length, 0) : 0);
        let step = 0;

        if (bundle) {
          if (plan.needsWhitePixel) {
            pushEntry(PIXEL_REL_PATH, buildWhitePixelPng());
            ctx.reportProgress(++step / totalSteps);
          }

          for (const req of plan.mediaRequests) {
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const blob = await ctx.assets.readBlob(req.assetId);
            if (blob) pushEntry(req.path, blob);
            ctx.reportProgress(++step / totalSteps);
          }

          for (const req of plan.fxRequests) {
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            pushEntry(req.path, buildFxOverlayPng(req.kind, req.w, req.h, req.params));
            ctx.reportProgress(++step / totalSteps);
          }

          // 单字符字形渲染与哈希去重（letter-spacing 动画拆分）并按实测 advanceW 回写 MX
          const glyphHashToPath = new Map();
          const glyphPathRewrite = new Map();
          const measuredAdvance = new Array(plan.glyphRequests.length);
          for (let gi = 0; gi < plan.glyphRequests.length; gi++) {
            const req = plan.glyphRequests[gi];
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const { bytes, advanceW } = await renderGlyphPng(req);
            measuredAdvance[gi] = advanceW;
            const hash = fnv1aHex(bytes);
            let finalPath = glyphHashToPath.get(hash);
            if (!finalPath) {
              finalPath = `sb/glyph_${hash}.png`;
              glyphHashToPath.set(hash, finalPath);
              pushEntry(finalPath, bytes);
            }
            glyphPathRewrite.set(req.path, finalPath);
            ctx.reportProgress(++step / totalSteps);
          }
          for (const grp of plan.glyphGroups || []) {
            const widths = grp.chars.map((c) => (c.reqIndex >= 0 && measuredAdvance[c.reqIndex] > 0 ? measuredAdvance[c.reqIndex] : c.w));
            const totalGlyphW = widths.reduce((s, w) => s + w, 0);
            const charStartXAtLs = (lsVal) => {
              const totalW = totalGlyphW + Math.max(0, widths.length - 1) * lsVal;
              return grp.align === 'center'
                ? grp.frameX + (grp.elW - totalW) * 0.5
                : grp.align === 'right'
                  ? grp.frameX + (grp.elW - totalW)
                  : grp.frameX;
            };
            let prefixW = 0;
            for (let ci = 0; ci < grp.chars.length; ci++) {
              const c = grp.chars[ci];
              const w = widths[ci];
              const curPrefix = prefixW;
              prefixW += w;
              if (c.isSpace || !c.sprite) continue;
              const gXAtLs = (lsVal) => charStartXAtLs(lsVal) + curPrefix + ci * lsVal + w * 0.5;
              const initP = projectDocPointToOsu(gXAtLs(grp.lsSegs[0]?.v0 ?? 0), grp.lineCy, grp.docW, grp.docH, grp.tf, grp.pf, grp.clipFit);
              c.sprite.x = initP.x;
              let segIdx = 0;
              c.sprite.commands = c.sprite.commands.map((cmd) => {
                if (!cmd.startsWith(' MX,') || segIdx >= grp.lsSegs.length) return cmd;
                const seg = grp.lsSegs[segIdx++];
                const p0 = projectDocPointToOsu(gXAtLs(seg.v0), grp.lineCy, grp.docW, grp.docH, grp.tf, grp.pf, grp.clipFit);
                const p1 = projectDocPointToOsu(gXAtLs(seg.v1), grp.lineCy, grp.docW, grp.docH, grp.tf, grp.pf, grp.clipFit);
                return ` MX,${seg.easing},${fmtMs(seg.t0, grp.offsetMs)},${fmtMs(seg.t1, grp.offsetMs)},${fmtNum(p0.x, 2)},${fmtNum(p1.x, 2)}`;
              });
            }
          }
          if (glyphPathRewrite.size > 0) {
            for (const sp of plan.sprites) {
              if (glyphPathRewrite.has(sp.path)) sp.path = glyphPathRewrite.get(sp.path);
            }
          }

          // 内容哈希去重（排版元素），失败/空图条目剔除避免悬空 Sprite
          const hashToPath = new Map();
          const pathRewrite = new Map();
          const droppedPaths = new Set();
          for (const req of plan.typographyRequests) {
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const res = await ctx.typography.rasterizeElement(req.clipId, req.elementId, {
              t: 0,
              scale: 1,
              ...(req.static ? { static: true } : {}),
            });
            if (res && res.blob) {
              const buf = new Uint8Array(await res.blob.arrayBuffer());
              const hash = fnv1aHex(buf);
              let finalPath = hashToPath.get(hash);
              if (!finalPath) {
                finalPath = `sb/typo_${hash}.png`;
                hashToPath.set(hash, finalPath);
                pushEntry(finalPath, buf);
              }
              pathRewrite.set(req.path, finalPath);
              if (res.box && Number.isFinite(res.box.w) && Number.isFinite(res.box.h)) {
                const bx = (Number(res.box.x) || 0) + res.box.w * 0.5;
                const by = (Number(res.box.y) || 0) + res.box.h * 0.5;
                const proj = projectDocPointToOsu(bx, by, req.docSize?.w, req.docSize?.h, req.transform, req.pf, req.fit);
                const sp = plan.sprites.find((s) => s.path === req.path);
                if (sp) {
                  const dxOsu = proj.x - sp.x;
                  const dyOsu = proj.y - sp.y;
                  sp.x = proj.x;
                  sp.y = proj.y;
                  // 同步平移 MX/MY/M 指令以保持与 res.box 重算后的中心一致。
                  if (Math.abs(dxOsu) > 0.01 || Math.abs(dyOsu) > 0.01) {
                    sp.commands = sp.commands.map((cmd) => {
                      const mx = /^( MX,[^,]+,[^,]+,[^,]+,)([^,]+),([^,]+)$/.exec(cmd);
                      if (mx) return `${mx[1]}${fmtNum(Number(mx[2]) + dxOsu, 2)},${fmtNum(Number(mx[3]) + dxOsu, 2)}`;
                      const my = /^( MY,[^,]+,[^,]+,[^,]+,)([^,]+),([^,]+)$/.exec(cmd);
                      if (my) return `${my[1]}${fmtNum(Number(my[2]) + dyOsu, 2)},${fmtNum(Number(my[3]) + dyOsu, 2)}`;
                      const mm = /^( M,[^,]+,[^,]+,[^,]+,)([^,]+),([^,]+),([^,]+),([^,]+)$/.exec(cmd);
                      if (mm) return `${mm[1]}${fmtNum(Number(mm[2]) + dxOsu, 2)},${fmtNum(Number(mm[3]) + dyOsu, 2)},${fmtNum(Number(mm[4]) + dxOsu, 2)},${fmtNum(Number(mm[5]) + dyOsu, 2)}`;
                      return cmd;
                    });
                  }
                }
              }
            } else {
              droppedPaths.add(req.path);
            }
            ctx.reportProgress(++step / totalSteps);
          }
          if (droppedPaths.size > 0) {
            plan.sprites = plan.sprites.filter((sp) => !droppedPaths.has(sp.path));
          }
          if (pathRewrite.size > 0) {
            for (const sp of plan.sprites) {
              if (pathRewrite.has(sp.path)) sp.path = pathRewrite.get(sp.path);
            }
          }

          const subHashToPath = new Map();
          const subPathRewrite = new Map();
          for (const req of plan.subtitleRequests) {
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            let blob = null;
            if (ctx.typography && typeof ctx.typography.rasterizeElement === 'function') {
              const subRes = await ctx.typography.rasterizeElement(req.clipId, '__subtitle__', {
                t: 0,
                scale: 1,
                size: req.size,
              });
              if (subRes && subRes.blob) blob = subRes.blob;
            }
            if (!blob) {
              blob = await ctx.renderFrame(req.tMid, {
                onlyTrackId: req.trackId,
                size: req.size,
                format: 'png',
              });
            }
            if (blob) {
              const buf = new Uint8Array(await blob.arrayBuffer());
              const hash = fnv1aHex(buf);
              let finalPath = subHashToPath.get(hash);
              if (!finalPath) {
                finalPath = `sb/sub_${hash}.png`;
                subHashToPath.set(hash, finalPath);
                pushEntry(finalPath, buf);
              }
              subPathRewrite.set(req.path, finalPath);
            }
            ctx.reportProgress(++step / totalSteps);
          }
          if (subPathRewrite.size > 0) {
            for (const sp of plan.sprites) {
              if (subPathRewrite.has(sp.path)) sp.path = subPathRewrite.get(sp.path);
            }
          }

          const stillHashToPath = new Map();
          const stillPathRewrite = new Map();
          for (const req of plan.stillRequests || []) {
            if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const blob = await ctx.renderFrame(req.tMid, {
              onlyTrackId: req.trackId,
              size: req.size,
              replay: false,
              format: 'png',
            });
            if (blob) {
              const buf = new Uint8Array(await blob.arrayBuffer());
              const hash = fnv1aHex(buf);
              let finalPath = stillHashToPath.get(hash);
              if (!finalPath) {
                finalPath = `sb/still_${hash}.png`;
                stillHashToPath.set(hash, finalPath);
                pushEntry(finalPath, buf);
              }
              stillPathRewrite.set(req.path, finalPath);
            }
            ctx.reportProgress(++step / totalSteps);
          }
          if (stillPathRewrite.size > 0) {
            for (const sp of plan.sprites) {
              if (stillPathRewrite.has(sp.path)) sp.path = stillPathRewrite.get(sp.path);
            }
          }

          for (const req of plan.animationRequests) {
            for (let i = 0; i < req.frameTimes.length; i++) {
              if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
              const renderOpts = {
                size: req.size,
                replay: i === 0,
                format: 'png',
              };
              if (req.trackId) renderOpts.onlyTrackId = req.trackId;
              const blob = await ctx.renderFrame(req.frameTimes[i], renderOpts);
              pushEntry(`${req.dir}/frame${i}.png`, blob);
              ctx.reportProgress(++step / totalSteps);
            }
          }
        }

        const osbText = emitOsb(plan);
        const osbBytes = new TextEncoder().encode(osbText);
        const mainPath = `${stem}.osb`;

        if (ctx.output.mode === 'file') {
          await ctx.output.writeFile(mainPath, osbBytes);
          ctx.reportProgress(1);
          return { files: 1, bytes: osbBytes.byteLength };
        }

        pushEntry(mainPath, osbBytes);
        if (ctx.output.mode === 'zip') {
          await ctx.output.writeZip(`${stem}.zip`, entries);
        } else {
          await ctx.output.writeDirectory(entries);
        }
        ctx.reportProgress(1);
        return { files: entries.length, bytes: osbBytes.byteLength };
      },
    },
  ],

  importers: [
    {
      id: 'import-osu',
      name: 'osu! Beatmap (.osu)',
      desc: '导入 .osu 谱面 BPM、书签、Kiai、Break、背景与音频。',
      extensions: ['.osu'],
      targetProject: true,
      params: [
        {
          key: 'beatMarksSource',
          labelKey: '节拍标记来源',
          type: 'select',
          defaultValue: 'bookmarks-timing',
          options: [
            { value: 'bookmarks-timing', labelKey: '书签 + 红线' },
            { value: 'new-combos', labelKey: '新 Combo' },
            { value: 'all-hits', labelKey: '全部物件' },
            { value: 'none', labelKey: '不导入' },
          ],
        },
        {
          key: 'importKiaiSections',
          labelKey: '导入 Kiai 分段',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'bindAudioAndBg',
          labelKey: '绑定音频与背景',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importEmbeddedStoryboard',
          labelKey: '导入内嵌故事版',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importMode',
          labelKey: '故事版导入模式',
          type: 'select',
          defaultValue: 'typography',
          options: [
            { value: 'typography', labelKey: '排版合成（低轨道）' },
            { value: 'clips', labelKey: '逐精灵片段（高轨道）' },
          ],
        },
      ],
      async run(api, file, args) {
        const rawText = await file.text();
        const parsed = parseOsuBeatmap(rawText);
        const result = await importOsuIntoProject(api, parsed, args);
        const importEmbedded = args.importEmbeddedStoryboard === undefined ? true : Boolean(args.importEmbeddedStoryboard);
        if (importEmbedded) {
          const embedded = parseOsb(rawText);
          if (embedded.sprites.length > 0 || embedded.samples.length > 0) {
            result.storyboard = await importOsbIntoProject(api, embedded, args);
          }
        }
        return result;
      },
    },
    {
      id: 'import-osb',
      name: 'osu! Storyboard (.osb)',
      desc: '导入 .osb 精灵、动画、曲线与音效事件。',
      extensions: ['.osb'],
      targetProject: true,
      params: [
        {
          key: 'playfield',
          labelKey: '坐标系',
          type: 'select',
          defaultValue: 'widescreen',
          options: [
            { value: 'widescreen', labelKey: '宽屏 854×480' },
            { value: 'standard', labelKey: '标准 640×480' },
          ],
        },
        {
          key: 'audioOffsetMs',
          labelKey: '音频偏移 (ms)',
          type: 'range',
          defaultValue: 0,
          min: -5000,
          max: 5000,
          step: 1,
        },
        {
          key: 'importSamples',
          labelKey: '导入音效 Sample',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importMode',
          labelKey: '故事版导入模式',
          type: 'select',
          defaultValue: 'typography',
          options: [
            { value: 'typography', labelKey: '排版合成（低轨道）' },
            { value: 'clips', labelKey: '逐精灵片段（高轨道）' },
          ],
        },
        {
          key: 'maxSprites',
          labelKey: '精灵上限',
          type: 'range',
          defaultValue: 2000,
          min: 10,
          max: 5000,
          step: 50,
        },
      ],
      async run(api, file, args) {
        const parsed = parseOsb(await file.text());
        return importOsbIntoProject(api, parsed, args);
      },
    },
    {
      id: 'import-osz',
      name: 'osu! Beatmap Package (.osz)',
      desc: '解包 .osz 并自动导入引用到的音频、背景与故事版素材。',
      extensions: ['.osz'],
      targetProject: true,
      params: [
        {
          key: 'difficulty',
          labelKey: '难度筛选',
          type: 'text',
          defaultValue: '',
          placeholderKey: '留空默认首份 .osu',
        },
        {
          key: 'beatMarksSource',
          labelKey: '节拍标记来源',
          type: 'select',
          defaultValue: 'bookmarks-timing',
          options: [
            { value: 'bookmarks-timing', labelKey: '书签 + 红线' },
            { value: 'new-combos', labelKey: '新 Combo' },
            { value: 'all-hits', labelKey: '全部物件' },
            { value: 'none', labelKey: '不导入' },
          ],
        },
        {
          key: 'importKiaiSections',
          labelKey: '导入 Kiai 分段',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importStoryboard',
          labelKey: '导入故事版',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importReferencedMedia',
          labelKey: '导入引用素材到素材池',
          type: 'checkbox',
          defaultValue: 1,
        },
        {
          key: 'importMode',
          labelKey: '故事版导入模式',
          type: 'select',
          defaultValue: 'typography',
          options: [
            { value: 'typography', labelKey: '排版合成（低轨道）' },
            { value: 'clips', labelKey: '逐精灵片段（高轨道）' },
          ],
        },
        {
          key: 'maxSprites',
          labelKey: '精灵上限',
          type: 'range',
          defaultValue: 2000,
          min: 10,
          max: 5000,
          step: 50,
        },
      ],
      async run(api, file, args) {
        return importOszIntoProject(api, file, args);
      },
    },
  ],
};
