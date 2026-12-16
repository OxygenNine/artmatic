/**
 * theme.svelte.ts — 主题运行时态（runes）+ 持久化。
 *
 * 主题是纯 UI 状态，放 localStorage 合规：要求「工程真相只在磁盘」，
 * 而主题偏好跟工程内容无关，丢了也只是回到默认值，属于可丢弃的一类。
 *
 * 默认 **亮色**。
 */

import {
  ACCENT_PRESETS,
  BRAND_IDS,
  MOTION_SPEEDS,
  THEME_MODES,
  accentRampOf,
  themeFamily,
  type AccentSource,
  type AccentRamp,
  type BrandId,
  type MotionSpeed,
  type ThemeFamily,
  type ThemeMode,
  type ThemeSpec,
} from './tokens';
import { tr } from '../i18n/index.svelte';

const STORAGE_KEY = 'artmatic.theme';

/**
 * 界面字号档位。
 *
 * 缩放**同时**作用于 `--fs-*`、间距、控件高度与 Ribbon 尺寸（见
 * `theme-apply.ts::applyFontScale`）。只缩字号会让按钮文字溢出 / 被迫换行 ——
 * 那些 padding 与最小宽度是 px 常量，不会跟着字走。
 */
export const FONT_SCALE_STEPS = [0.9, 1, 1.1, 1.25] as const;
export type FontScale = (typeof FONT_SCALE_STEPS)[number];

interface Persisted {
  mode: ThemeMode;
  accent: AccentSource;
  fontScale: FontScale;
  motionEnabled: boolean;
  motionSpeed: MotionSpeed;
  showDetails: boolean;
}

function isHex(v: unknown): v is string {
  return typeof v === 'string' && /^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(v.trim());
}

function normalizeFontScale(v: unknown): FontScale {
  const n = Number(v);
  return (FONT_SCALE_STEPS as readonly number[]).includes(n) ? (n as FontScale) : 1;
}

function normalizeMotionSpeed(v: unknown): MotionSpeed {
  return (MOTION_SPEEDS as readonly unknown[]).includes(v) ? (v as MotionSpeed) : 'normal';
}

function normalizeMode(v: unknown): ThemeMode {
  return (THEME_MODES as readonly unknown[]).includes(v) ? (v as ThemeMode) : 'light';
}

function normalizeAccent(raw: unknown): AccentSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as { kind?: unknown; id?: unknown; hex?: unknown };
  if (a.kind === 'preset' && BRAND_IDS.includes(a.id as BrandId)) {
    return { kind: 'preset', id: a.id as BrandId };
  }
  if (a.kind === 'custom' && isHex(a.hex)) {
    return { kind: 'custom', hex: String(a.hex).trim() };
  }
  return null;
}

function load(): Persisted {
  const fallback: Persisted = {
    mode: 'light',
    accent: { kind: 'preset', id: 'violet' },
    fontScale: 1,
    motionEnabled: true,
    motionSpeed: 'normal',
    showDetails: false,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as {
      mode?: unknown;
      accent?: unknown;
      fontScale?: unknown;
      motionEnabled?: unknown;
      motionSpeed?: unknown;
      showDetails?: unknown;
    };
    return {
      mode: normalizeMode(parsed.mode),
      accent: normalizeAccent(parsed.accent) ?? fallback.accent,
      fontScale: normalizeFontScale(parsed.fontScale),
      motionEnabled:
        typeof parsed.motionEnabled === 'boolean' ? parsed.motionEnabled : fallback.motionEnabled,
      motionSpeed: normalizeMotionSpeed(parsed.motionSpeed),
      showDetails: typeof parsed.showDetails === 'boolean' ? parsed.showDetails : fallback.showDetails,
    };
  } catch {
    // 隐私模式 / 配额满 / JSON 损坏：都不该让应用起不来。
    return fallback;
  }
}

class ThemeState {
  mode = $state<ThemeMode>('light');
  accent = $state<AccentSource>({ kind: 'preset', id: 'violet' });
  fontScale = $state<FontScale>(1);
  motionEnabled = $state(true);
  motionSpeed = $state<MotionSpeed>('normal');
  /** 设置 → 外观：「详细信息显示」（Agent 的响应时间 / token / 每秒 token）。 */
  showDetails = $state(false);

  constructor() {
    const p = load();
    this.mode = p.mode;
    this.accent = p.accent;
    this.fontScale = p.fontScale;
    this.motionEnabled = p.motionEnabled;
    this.motionSpeed = p.motionSpeed;
    this.showDetails = p.showDetails;
  }

  /** 给 installTheme / canvasPalette 用。每次返回新对象，供 $effect 判等传播。 */
  get spec(): ThemeSpec {
    return { mode: this.mode, accent: this.accent };
  }

  /**
   * 亮 / 暗族。rail 的切换按钮、logo 墨色、原生 color-scheme 都读它 ——
   * 灰模式与高对比度都是深底，不该各自再判一次 `mode === 'light'`。
   */
  get family(): ThemeFamily {
    return themeFamily(this.mode);
  }

  /** 当前生效的色阶（设置面板画色块用）。 */
  get ramp(): AccentRamp {
    return accentRampOf(this.accent, this.mode);
  }

  /** 当前品牌的展示名。自定义色时直接显示 hex（它本身就是给人看的）。 */
  get accentLabel(): string {
    const a = this.accent;
    if (a.kind === 'preset') return tr(ACCENT_PRESETS[a.id].labelKey);
    return a.hex;
  }

  get isCustom(): boolean {
    return this.accent.kind === 'custom';
  }

  setMode(mode: ThemeMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.persist();
  }

  setFontScale(scale: FontScale): void {
    if (this.fontScale === scale) return;
    this.fontScale = normalizeFontScale(scale);
    this.persist();
  }

  setMotionEnabled(enabled: boolean): void {
    if (this.motionEnabled === enabled) return;
    this.motionEnabled = enabled;
    this.persist();
  }

  setMotionSpeed(speed: MotionSpeed): void {
    if (this.motionSpeed === speed) return;
    this.motionSpeed = normalizeMotionSpeed(speed);
    this.persist();
  }

  setShowDetails(enabled: boolean): void {
    if (this.showDetails === enabled) return;
    this.showDetails = enabled;
    this.persist();
  }

  /**
   * rail 的二态切换：**只认亮/暗两档**。
   *
   * 灰色与高对比度**只能**从设置→外观里选（它们是「另一套观感」，不是明暗的
   * 第三、第四档）。所以从这两套里按切换键等于「回到标准模式」：灰/高对比度
   * 都是深底，点它就去亮色 —— 与图标（此刻显示太阳）一致，不会出现「点了太阳
   * 反而更暗」。
   */
  toggleMode(): void {
    this.setMode(this.family === 'light' ? 'dark' : 'light');
  }

  setPreset(id: BrandId): void {
    this.accent = { kind: 'preset', id };
    this.persist();
  }

  /** 传非法 hex 会被静默忽略，不进入一个渲染不出来的状态。 */
  setCustomAccent(hex: string): void {
    if (!isHex(hex)) return;
    const normalized = hex.trim().startsWith('#') ? hex.trim() : `#${hex.trim()}`;
    this.accent = { kind: 'custom', hex: normalized };
    this.persist();
  }

  reset(): void {
    this.mode = 'light';
    this.accent = { kind: 'preset', id: 'violet' };
    this.fontScale = 1;
    this.motionEnabled = true;
    this.motionSpeed = 'normal';
    this.showDetails = false;
    this.persist();
  }

  private persist(): void {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          mode: this.mode,
          accent: this.accent,
          fontScale: this.fontScale,
          motionEnabled: this.motionEnabled,
          motionSpeed: this.motionSpeed,
          showDetails: this.showDetails,
        }),
      );
    } catch {
      /* 存不下就算了，主题不值得中断操作 */
    }
  }
}

export const theme = new ThemeState();
