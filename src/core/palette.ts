/**
 * palette.ts — 工程色板 / 片段私有色板的**解析口径**（纯函数，无 DOM / WebGL）。
 *
 * 工程色板是继承基线（`Project.typographyTheme` + `customThemes`），片段可以用
 * `ClipBase.palette` 挂一份私有方案（排版片段的私有方案仍是 `doc.theme`，
 * 与编辑器图库同一份数据）。非排版颜色字段（纯色片段、生成器参数、特效参数、
 * 字幕样式、3D 材质 / 灯光、抠图键色）里可以存 `@accent1` / `@bg` 这类引用，
 * 渲染栈在 `buildStack` 里按片段色板解析成具体 hex —— 所以：
 *   - 换工程色板，没有私有色板的片段跟着变；
 *   - 换片段私有色板，只重绘那一段；
 *   - 排版文档的 `doc.theme` / `customThemes` 仍由排版渲染层自己解析。
 *
 * 为什么在渲染栈而不是写入时解析：写入时解析会把引用偷偷钉成 hex，
 * 「换色板自动重绘」就只剩排版能用；渲染时解析才让全链路共用同一份数据。
 */

import { contrastRatio, hexToRgb } from './color';
import { fnv1a } from './stable-json';
import {
  DEFAULT_THEME_ID,
  PALETTE_ROLES,
  PALETTE_ROLE_SLOTS,
  isKnownTheme,
  paletteRoleColors,
  parseThemeRef,
  resolveThemeColor,
  themeById,
  type PaletteRole,
  type TypographyTheme,
} from '../typography/theme';
import type { AnyClip, Project, SourceClip } from './schema';

/** 一个片段实际使用的配色方案 id（文本片段由 `doc.theme ?? 工程色板` 决定）。 */
export function clipPaletteId(
  project: Pick<Project, 'typographyTheme'>,
  clip: AnyClip,
): string {
  if (clip.kind === 'source' && clip.source.type === 'text') {
    return clip.source.doc.theme ?? project.typographyTheme ?? DEFAULT_THEME_ID;
  }
  return clip.palette ?? project.typographyTheme ?? DEFAULT_THEME_ID;
}

export function clipPaletteTheme(
  project: Pick<Project, 'typographyTheme' | 'customThemes'>,
  clip: AnyClip | null | undefined,
): TypographyTheme {
  if (!clip) return themeById(project.typographyTheme, project.customThemes);
  return themeById(clipPaletteId(project, clip), project.customThemes);
}

export function projectPaletteTheme(
  project: Pick<Project, 'typographyTheme' | 'customThemes'>,
): TypographyTheme {
  return themeById(project.typographyTheme, project.customThemes);
}

/** 单个片段色板上的语义角色色值（给 UI / Agent 摘要用）。 */
export function clipPaletteRoles(
  project: Pick<Project, 'typographyTheme' | 'customThemes'>,
  clip: AnyClip | null | undefined,
): Record<PaletteRole, string> {
  return paletteRoleColors(clipPaletteTheme(project, clip));
}

/** 片段是否显式挂了私有色板（文本片段看 `doc.theme`）。 */
export function hasPrivatePalette(clip: AnyClip): boolean {
  if (clip.kind === 'source' && clip.source.type === 'text') return Boolean(clip.source.doc.theme);
  return Boolean(clip.palette);
}

/** 某份方案被多少条片段使用（任意类型，排除 exceptClipId）。 */
export function countClipsUsingPalette(
  project: Pick<Project, 'tracks'>,
  themeId: string,
  exceptClipId?: string | null,
): number {
  let n = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === exceptClipId) continue;
      if (clip.kind === 'source' && clip.source.type === 'text' && clip.source.doc.theme === themeId) n += 1;
      else if (clip.palette === themeId) n += 1;
    }
  }
  return n;
}

/* ------------------------------------------------------- 引用解析 */

function isRefString(v: unknown): v is string {
  return typeof v === 'string' && v.charCodeAt(0) === 64 && parseThemeRef(v) !== null;
}

function resolveMaybeRef(v: unknown, resolve: (s: string) => string): unknown {
  return isRefString(v) ? resolve(v) : v;
}

/** 快速扫出片段里所有可能按色板解析的引用串（同时用作缓存签名）。 */
function paletteRefStrings(clip: AnyClip): string[] {
  const out: string[] = [];
  const take = (v: unknown): void => {
    if (isRefString(v)) out.push(v);
  };
  if (clip.kind === 'effect') {
    for (const inst of clip.chain) {
      for (const v of Object.values(inst.values)) take(v);
    }
    return out;
  }
  if (clip.kind !== 'source') return out;
  const src = clip.source;
  take(clip.key?.color);
  if (src.type === 'solid') take(src.color);
  else if (src.type === 'algo' || src.type === 'three') {
    for (const v of Object.values(src.params ?? {})) take(v);
  } else if (src.type === 'subtitle') {
    take(src.style.color);
    take(src.style.strokeColor);
  } else if (src.type === 'layout') {
    const doc = src.doc as unknown as Record<string, unknown>;
    const scene = doc.scene as Record<string, unknown> | undefined;
    if (scene) {
      take(scene.sky);
      take(scene.ambientColor);
      const sun = scene.sun as Record<string, unknown> | undefined;
      if (sun) take(sun.color);
    }
    const walk = (nodes: unknown): void => {
      if (!Array.isArray(nodes)) return;
      for (const raw of nodes) {
        if (!raw || typeof raw !== 'object') continue;
        const n = raw as Record<string, unknown>;
        const mat = n.material as Record<string, unknown> | undefined;
        if (mat) {
          take(mat.color);
          take(mat.emissive);
        }
        const light = n.light as Record<string, unknown> | undefined;
        if (light) take(light.color);
        walk(n.children);
      }
    };
    walk(doc.nodes);
  }
  return out;
}

function resolveSourceRefs(src: SourceClip['source'], resolve: (s: string) => string): SourceClip['source'] {
  if (src.type === 'solid') {
    const color = resolveMaybeRef(src.color, resolve) as string;
    return color === src.color ? src : { ...src, color };
  }
  if (src.type === 'algo' || src.type === 'three') {
    const params = src.params;
    if (!params) return src;
    let changed = false;
    const next: Record<string, number | string> = { ...params };
    for (const [k, v] of Object.entries(params)) {
      const r = resolveMaybeRef(v, resolve) as number | string;
      if (r !== v) {
        next[k] = r;
        changed = true;
      }
    }
    return changed ? { ...src, params: next } : src;
  }
  if (src.type === 'subtitle') {
    const color = resolveMaybeRef(src.style.color, resolve) as string;
    const strokeColor = resolveMaybeRef(src.style.strokeColor, resolve) as string;
    if (color === src.style.color && strokeColor === src.style.strokeColor) return src;
    return { ...src, style: { ...src.style, color, strokeColor } };
  }
  if (src.type === 'layout') {
    const doc = src.doc as unknown as Record<string, unknown>;
    const scene = doc.scene as Record<string, unknown> | undefined;
    const nextScene: Record<string, unknown> | null = scene
      ? (() => {
          const s: Record<string, unknown> = { ...scene };
          let changed = false;
          for (const key of ['sky', 'ambientColor'] as const) {
            if (s[key] === undefined) continue;
            const r = resolveMaybeRef(s[key], resolve);
            if (r !== s[key]) {
              s[key] = r;
              changed = true;
            }
          }
          const sun = scene.sun as Record<string, unknown> | undefined;
          if (sun) {
            const c = resolveMaybeRef(sun.color, resolve);
            if (c !== sun.color) {
              s.sun = { ...sun, color: c };
              changed = true;
            }
          }
          return changed ? s : null;
        })()
      : null;
    const walk = (nodes: unknown): unknown => {
      if (!Array.isArray(nodes)) return nodes;
      let changed = false;
      const next = nodes.map((raw) => {
        if (!raw || typeof raw !== 'object') return raw;
        const n = raw as Record<string, unknown>;
        let nn: Record<string, unknown> | null = null;
        const mat = n.material as Record<string, unknown> | undefined;
        if (mat) {
          const color = mat.color === undefined ? undefined : resolveMaybeRef(mat.color, resolve);
          const emissive = mat.emissive === undefined ? undefined : resolveMaybeRef(mat.emissive, resolve);
          if (color !== mat.color || emissive !== mat.emissive) {
            nn = { ...n, material: { ...mat, ...(color !== undefined ? { color } : {}), ...(emissive !== undefined ? { emissive } : {}) } };
          }
        }
        const light = n.light as Record<string, unknown> | undefined;
        if (light) {
          const color = light.color === undefined ? undefined : resolveMaybeRef(light.color, resolve);
          if (color !== light.color) {
            nn = { ...(nn ?? n), light: { ...light, color } };
          }
        }
        if (n.children) {
          const children = walk(n.children);
          if (children !== n.children) nn = { ...(nn ?? n), children };
        }
        if (nn) changed = true;
        return nn ?? n;
      });
      return changed ? next : nodes;
    };
    const nextNodes = walk(doc.nodes);
    if (!nextScene && nextNodes === doc.nodes) return src;
    const nextDoc = { ...doc, ...(nextScene ? { scene: nextScene } : {}), nodes: nextNodes };
    return { ...src, doc: nextDoc } as unknown as SourceClip['source'];
  }
  return src;
}

const resolvedCache = new WeakMap<object, { sig: string; clip: AnyClip }>();

/**
 * 按片段色板解析非排版颜色引用。没有引用的片段**原样返回**（零分配）；
 * 有引用时结果按 (片段对象, 色板内容, 引用串) 缓存，保证同一帧的重复求值
 * （以及字幕文档缓存按源对象身份命中）不会每帧新建对象。
 */
export function resolveClipPaletteColors<T extends AnyClip>(
  project: Pick<Project, 'typographyTheme' | 'customThemes'>,
  clip: T,
): T {
  if (clip.kind === 'source' && clip.source.type === 'text') return clip;
  const refs = paletteRefStrings(clip);
  if (refs.length === 0) return clip;
  const paletteId = clipPaletteId(project, clip);
  const theme = clipPaletteTheme(project, clip);
  /*
   * 签名必须覆盖**片段本身的内容**，不能只有「色板 + 引用串」：
   * 解析结果是一份整片段的拷贝（`resolveSourceRefs` 会把有引用的 source 换成
   * 新对象，缓存它让下游按源对象身份命中的缓存 —— 比如 `subtitleDocument` ——
   * 不必每帧重建）。片段是**原地改**的：只校验引用串时，改一个非颜色字段
   * （字幕字号、three 参数…）仍会命中旧拷贝，表现是「改了参数画面不动，
   * 点一下片段（事务回滚重新 parse 出新的片段对象）才生效」。
   * 内容不变时同一片段对象算出的哈希逐字相同 → 缓存仍然命中、对象身份稳定。
   */
  const clipSig = fnv1a(JSON.stringify(clip));
  const sig = `${paletteId}|${JSON.stringify(theme.colors)}|${refs.join('\u0000')}|${clipSig}`;
  const hit = resolvedCache.get(clip);
  if (hit && hit.sig === sig) return hit.clip as T;

  const resolve = (s: string): string => resolveThemeColor(s, theme);
  let next: AnyClip = clip;
  if (clip.kind === 'effect') {
    let chainChanged = false;
    const chain = clip.chain.map((inst) => {
      let valuesChanged = false;
      const values: Record<string, number | string> = { ...inst.values };
      for (const [k, v] of Object.entries(inst.values)) {
        const r = resolveMaybeRef(v, resolve) as number | string;
        if (r !== v) {
          values[k] = r;
          valuesChanged = true;
        }
      }
      if (!valuesChanged) return inst;
      chainChanged = true;
      return { ...inst, values };
    });
    if (chainChanged) next = { ...clip, chain };
  } else if (clip.kind === 'source') {
    const source = resolveSourceRefs(clip.source, resolve);
    if (source !== clip.source) next = { ...clip, source };
  }
  if (clip.kind === 'source' && clip.key) {
    const color = resolveMaybeRef(clip.key.color, resolve) as string;
    if (color !== clip.key.color) {
      next = { ...(next as SourceClip), key: { ...clip.key, color } };
    }
  }
  resolvedCache.set(clip, { sig, clip: next });
  return next as T;
}

/* ------------------------------------------------------- 色板校验 / 对比度 */

/** 校验一套角色色值（palette_sheet 的临时色板 / 自定义方案补丁共用）。 */
export function coerceRoleColors(
  base: Record<string, string>,
  patch: unknown,
): Record<string, string> | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const slot = (PALETTE_ROLES as readonly string[]).includes(k)
      ? PALETTE_ROLE_SLOTS[k as PaletteRole]
      : k;
    if (!(slot in base) || typeof v !== 'string' || !hexToRgb(v)) return null;
    out[slot] = v;
  }
  return out;
}

/** 两个颜色之间的 WCAG 对比度（0 = 解析失败）。 */
export function paletteContrast(a: string, b: string): number {
  return contrastRatio(a, b);
}

export { isKnownTheme };
export type { PaletteRole };
