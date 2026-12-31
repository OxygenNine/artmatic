/**
 * theme-apply.ts — 全项目**唯一**写 CSS 自定义属性的地方。
 *
 * 单独成文件有两个理由：
 *   1. 单测只测纯函数，不能碰 DOM。tokens.ts 保持纯数据，
 *      所有 DOM 写入集中在这里，于是「token 解析」可以被单测完整覆盖。
 *   2. 想换注入方式（内联 style → CSSStyleSheet → style-src 头）只需改这里。
 */

import {
  DENSITY,
  paperScopeRule,
  resolveMotionTokens,
  resolveTokens,
  themeFamily,
  type MotionSpeed,
  type ThemeSpec,
} from './tokens';

export function applyTokens(vars: Record<string, string>, el: HTMLElement | SVGElement): void {
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
}

/**
 * 把一套主题装到元素上（默认 `:root`）。
 *
 * 同时写 `color-scheme`，让原生滚动条、`<input type=color>` 弹层、选区高亮
 * 这些浏览器自己画的东西也跟着亮/暗——否则亮色主题里会突然冒出一块深色。
 * 值取**族**而不是 mode：`gray` / `contrast` 都是深底，浏览器那边只认 light/dark。
 */
const themeListeners = new Set<(spec: ThemeSpec) => void>();

/** 订阅主题模式/品牌色变更（供插件 `api.on('theme')` 使用）。返回退订函数。 */
export function onThemeInstalled(fn: (spec: ThemeSpec) => void): () => void {
  themeListeners.add(fn);
  return () => {
    themeListeners.delete(fn);
  };
}

export function installTheme(spec: ThemeSpec, el?: HTMLElement): void {
  const target = el ?? document.documentElement;
  applyTokens(resolveTokens(spec), target);
  target.style.colorScheme = themeFamily(spec.mode);
  target.dataset.theme = spec.mode;
  installPaperScope();
  for (const fn of [...themeListeners]) {
    try {
      fn(spec);
    } catch {
      /* 监听器异常不阻断主题切换 */
    }
  }
}

/**
 * 纸面作用域规则（`[data-paper] { … }`）只在文档里存在一份。
 *
 * 为什么不做成 `app.css` 里的一段：那条规则要列出**全部** semantic / component
 * 变量，手写清单在加 token 时必然漏，而漏掉的表现是「弹窗里有一个控件还是深色」。
 * 规则文本由 `tokens.paperScopeRule()` 从同一张表生成，物理上不可能不同步。
 *
 * 各套模式的 `--paper-*` 值由 `installTheme` 每次写到 :root 上，所以这条规则
 * 本身与模式无关，注入一次即可。
 */
const PAPER_SCOPE_ID = 'artmatic-paper-scope';

function installPaperScope(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PAPER_SCOPE_ID)) return;
  const style = document.createElement('style');
  style.id = PAPER_SCOPE_ID;
  style.textContent = paperScopeRule();
  document.head.appendChild(style);
}

/** 跟着字号一起缩的基准值（与 tokens.ts 的 STATIC / DENSITY 一致）。 */
const FONT_BASE = { 'fs-xs': 10, 'fs-sm': 11, 'fs-md': 12 } as const;
const SPACE_BASE = { 'sp-1': 2, 'sp-2': 4, 'sp-3': 6, 'sp-4': 8, 'sp-5': 12, 'sp-6': 16 } as const;
const ICON_BASE = { 'icon-sm': 13, 'icon-md': 15 } as const;
const BOX_BASE = {
  'control-h': DENSITY.controlH,
  'topbar-h': DENSITY.topbarH,
  'statusbar-h': DENSITY.statusbarH,
  'rail-w': DENSITY.railW,
  'tl-side-w': DENSITY.tlSideW,
  'ribbon-tab-h': DENSITY.ribbonTabH,
  'ribbon-body-h': DENSITY.ribbonBodyH,
  'ribbon-h': DENSITY.ribbonTabH + DENSITY.ribbonBodyH,
} as const;

/**
 * 界面字号缩放。
 *
 * 只放字号是不够的：按钮的 padding / gap / 最小宽度与容器高度都是 px 常量，
 * 字放大到 1.25× 之后会溢出或被挤成两行。这里把**跟着文字一起读**的那一组
 * 尺寸一并按同一比例缩放：
 *   · 三档字号 + 六个间距 + 图标；
 *   · 控件高、顶栏 / 底栏 / Rail / 轨道侧栏、Ribbon 的两条高度。
 *
 * **不缩** `--row-h` / `--ruler-h`：时间轴的轨道行高由 Canvas2D 用 DENSITY
 * 现算，CSS 变量只是给 DOM 层看的；两处比例一旦不同，片段与网格就会错位。
 */
export function applyFontScale(scale: number, el?: HTMLElement): void {
  const target = el ?? document.documentElement;
  target.style.setProperty('--ui-scale', String(scale));
  const px1 = (base: number): string => `${Math.round(base * scale * 10) / 10}px`;
  for (const [k, base] of Object.entries(FONT_BASE)) target.style.setProperty(`--${k}`, px1(base));
  for (const [k, base] of Object.entries(SPACE_BASE)) target.style.setProperty(`--${k}`, px1(base));
  for (const [k, base] of Object.entries(ICON_BASE)) target.style.setProperty(`--${k}`, px1(base));
  for (const [k, base] of Object.entries(BOX_BASE)) target.style.setProperty(`--${k}`, px1(base));
}

/**
 * 界面微动效偏好。
 *
 * 与 applyFontScale 同一个理由单独成函数：基准时长留在 tokens.ts 的纯函数里，
 * 这里只负责把解析结果写到根节点。关闭时也保留变量（值为 0），因此组件不需要
 * 再判一次开关。
 */
export function applyMotion(enabled: boolean, speed: MotionSpeed, el?: HTMLElement): void {
  const target = el ?? document.documentElement;
  applyTokens(resolveMotionTokens(enabled, speed), target);
}
