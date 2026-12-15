/**
 * design-tokens.ts — 工程级 Design Token（纯数据 + 纯函数，可单测）。
 *
 * 与工程色板同级的**资产对象**：字号阶梯、边距、缓动、强调时长、密度。
 * 它不自动改写已有元素 —— 它是给 Agent 与用户共用的「这一部片子的规格」，
 * 随笔记 / 计划在轮首注入，让不同回合、不同子代理写出来的东西保持同一套尺度。
 *
 * 所有 px 值以 1080 高的参考画布为口径（与字幕样式 `SUBTITLE_REF_HEIGHT`
 * 同一条约定），放到别的分辨率按高度等比换算。
 */

export type DesignDensity = 'compact' | 'normal' | 'airy';

export interface DesignTokens {
  typeScale: {
    display: number;
    title: number;
    body: number;
    caption: number;
  };
  spacing: {
    margin: number;
    gap: number;
  };
  motion: {
    easing: string;
    accentDuration: number;
  };
  density: DesignDensity;
}

export const DESIGN_TOKEN_DEFAULTS: DesignTokens = {
  typeScale: { display: 64, title: 44, body: 24, caption: 16 },
  spacing: { margin: 64, gap: 16 },
  motion: { easing: 'ease-out', accentDuration: 0.25 },
  density: 'normal',
};

export const DESIGN_DENSITIES: readonly DesignDensity[] = ['compact', 'normal', 'airy'];

export const DESIGN_EASING_PRESETS = ['ease-out', 'ease-in-out', 'ease-in', 'linear'] as const;

/** 宽松的缓动字符串：关键字或 cubic-bezier(...)（长度有上限，防止粘贴大段 CSS）。 */
export function isEasingString(v: string): boolean {
  const s = v.trim();
  if (s.length < 2 || s.length > 96) return false;
  if ((DESIGN_EASING_PRESETS as readonly string[]).includes(s)) return true;
  if (s === 'ease' || s === 'step-start' || s === 'step-end') return true;
  return /^cubic-bezier\(\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*\)$/.test(s);
}

const clampNum = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** 容清洗（打开工程 / 读旧数据）：坏字段回落默认值，绝不抛错。 */
export function sanitizeDesignTokens(raw: unknown): DesignTokens {
  const base: DesignTokens = {
    typeScale: { ...DESIGN_TOKEN_DEFAULTS.typeScale },
    spacing: { ...DESIGN_TOKEN_DEFAULTS.spacing },
    motion: { ...DESIGN_TOKEN_DEFAULTS.motion },
    density: DESIGN_TOKEN_DEFAULTS.density,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;
  const ts = r.typeScale && typeof r.typeScale === 'object' ? (r.typeScale as Record<string, unknown>) : {};
  const sp = r.spacing && typeof r.spacing === 'object' ? (r.spacing as Record<string, unknown>) : {};
  const mo = r.motion && typeof r.motion === 'object' ? (r.motion as Record<string, unknown>) : {};
  base.typeScale.display = clampNum(ts.display, 4, 400, base.typeScale.display);
  base.typeScale.title = clampNum(ts.title, 4, 400, base.typeScale.title);
  base.typeScale.body = clampNum(ts.body, 4, 400, base.typeScale.body);
  base.typeScale.caption = clampNum(ts.caption, 4, 400, base.typeScale.caption);
  base.spacing.margin = clampNum(sp.margin, 0, 400, base.spacing.margin);
  base.spacing.gap = clampNum(sp.gap, 0, 400, base.spacing.gap);
  if (typeof mo.easing === 'string' && isEasingString(mo.easing)) base.motion.easing = mo.easing.trim();
  base.motion.accentDuration = clampNum(mo.accentDuration, 0.02, 5, base.motion.accentDuration);
  if (typeof r.density === 'string' && (DESIGN_DENSITIES as readonly string[]).includes(r.density)) {
    base.density = r.density as DesignDensity;
  }
  return base;
}

export interface DesignTokensPatch {
  typeScale?: Partial<DesignTokens['typeScale']>;
  spacing?: Partial<DesignTokens['spacing']>;
  motion?: Partial<DesignTokens['motion']>;
  density?: DesignDensity;
}

const PATCH_KEYS: Record<keyof DesignTokensPatch, readonly string[]> = {
  typeScale: ['display', 'title', 'body', 'caption'],
  spacing: ['margin', 'gap'],
  motion: ['easing', 'accentDuration'],
  density: [],
};

/**
 * 严格合并补丁（写入路径用）：未知键 / 越界 / 非有限数一律返回 null，
 * 由调用方在改动之前报错。
 */
export function mergeDesignTokens(base: DesignTokens, patch: unknown): DesignTokens | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const p = patch as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    if (!(key in PATCH_KEYS)) return null;
  }
  const next: DesignTokens = {
    typeScale: { ...base.typeScale },
    spacing: { ...base.spacing },
    motion: { ...base.motion },
    density: base.density,
  };
  for (const group of ['typeScale', 'spacing', 'motion'] as const) {
    const raw = p[group];
    if (raw === undefined) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      if (!PATCH_KEYS[group].includes(key)) return null;
    }
    if (group === 'typeScale') {
      for (const key of ['display', 'title', 'body', 'caption'] as const) {
        if (obj[key] === undefined) continue;
        const n = Number(obj[key]);
        if (!Number.isFinite(n) || n < 4 || n > 400) return null;
        next.typeScale[key] = n;
      }
    } else if (group === 'spacing') {
      for (const key of ['margin', 'gap'] as const) {
        if (obj[key] === undefined) continue;
        const n = Number(obj[key]);
        if (!Number.isFinite(n) || n < 0 || n > 400) return null;
        next.spacing[key] = n;
      }
    } else {
      if (obj.easing !== undefined) {
        if (typeof obj.easing !== 'string' || !isEasingString(obj.easing)) return null;
        next.motion.easing = obj.easing.trim();
      }
      if (obj.accentDuration !== undefined) {
        const n = Number(obj.accentDuration);
        if (!Number.isFinite(n) || n < 0.02 || n > 5) return null;
        next.motion.accentDuration = n;
      }
    }
  }
  if (p.density !== undefined) {
    if (typeof p.density !== 'string' || !(DESIGN_DENSITIES as readonly string[]).includes(p.density)) {
      return null;
    }
    next.density = p.density as DesignDensity;
  }
  return next;
}

/** 当前工程生效的 Design Token（缺省 = 默认值）。 */
export function projectDesignTokens(project: { designTokens?: DesignTokens }): DesignTokens {
  return project.designTokens ? sanitizeDesignTokens(project.designTokens) : sanitizeDesignTokens(null);
}

export function designTokensEqual(a: DesignTokens, b: DesignTokens): boolean {
  return (
    a.typeScale.display === b.typeScale.display &&
    a.typeScale.title === b.typeScale.title &&
    a.typeScale.body === b.typeScale.body &&
    a.typeScale.caption === b.typeScale.caption &&
    a.spacing.margin === b.spacing.margin &&
    a.spacing.gap === b.spacing.gap &&
    a.motion.easing === b.motion.easing &&
    a.motion.accentDuration === b.motion.accentDuration &&
    a.density === b.density
  );
}
