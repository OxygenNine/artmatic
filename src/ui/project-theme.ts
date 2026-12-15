/**
 * 工程级配色方案（`Project.typographyTheme`）的**唯一读取与切换口径**。
 *
 * 与 `ui/theme.svelte.ts` 完全是两件事：那个是界面 chrome（亮暗 / 强调色），
 * 这里是排版与取色卡用的**配色方案**（Office 那 23 套 + 工程自定义）。
 *
 * 为什么要收口：检查器、粒子编辑器、3D 草稿都不属于某一份排版文档，它们的取色卡
 * 必须读**工程级**方案（`doc.theme` 是每个文本片段自己的）。各处各写一遍
 * `themeById(...)` 的那段时期，粒子与 3D 干脆没传主题 —— 于是工程换过方案之后，
 * 它们的色卡还画着 Office，而且写入时按 Office 解析，静默钉成旧色。
 */

import { appState } from './app-state.svelte';
import { tr } from '../i18n/index.svelte';
import { clipPaletteTheme, projectPaletteTheme } from '../core/palette';
import type { AnyClip, Project } from '../core/schema';
import {
  BUILTIN_THEMES,
  isKnownTheme,
  resolveThemeColor,
  type TypographyTheme,
} from '../typography/theme';

/**
 * 当前工程的配色方案（自定义 → 内置 → 默认，`themeById` 负责回落）。
 *
 * 读的是 `appState.version` 这个**响应式**计数：`store.project` 是原地改的普通
 * 对象，不显式订阅的话派生不会重跑（色卡停在旧方案 —— 用户报的正是这个）。
 */
export function projectTheme(): TypographyTheme {
  void appState.version;
  return projectPaletteTheme(appState.project);
}

/**
 * 某个片段实际生效的配色方案（私有色板 → 工程色板 → 默认）。
 *
 * 取色卡和写入解析都用它：同一片段里的颜色字段与它自己的私有色板一致。
 */
export function clipTheme(clipId: string): TypographyTheme {
  void appState.version;
  const found = appState.store.findClip(clipId);
  return clipPaletteTheme(appState.project, found?.clip ?? null);
}

/** 片段当前显式挂的私有色板 id（没挂 = null / undefined）。 */
export function clipPrivatePaletteId(clip: Pick<AnyClip, 'id'> | AnyClip): string | null {
  void appState.version;
  const found = appState.store.findClip(clip.id);
  const c = found?.clip ?? null;
  if (!c) return null;
  if (c.kind === 'source' && c.source.type === 'text') return c.source.doc.theme ?? null;
  return c.palette ?? null;
}

/**
 * 设置 / 清除某个片段的私有配色方案（`null` = 跟随工程色板）。
 *
 * 文本片段的私有方案继续写 `doc.theme`（排版编辑器图库读同一份数据），
 * 非排版的视觉片段写 `ClipBase.palette`。一笔撤销，不碰工程默认方案。
 */
export function setClipPalette(clipId: string, paletteId: string | null): void {
  if (paletteId !== null && !isKnownTheme(paletteId, appState.project.customThemes ?? [])) return;
  appState.store.commit(tr('insp.changePalette'), (p: Project) => {
    for (const track of p.tracks) {
      for (const clip of track.clips) {
        if (clip.id !== clipId) continue;
        if (clip.kind === 'source' && clip.source.type === 'text') {
          if (paletteId) clip.source.doc.theme = paletteId;
          else delete clip.source.doc.theme;
        } else if (clip.kind === 'source' || clip.kind === 'effect') {
          if (paletteId) clip.palette = paletteId;
          else delete clip.palette;
        }
        return;
      }
    }
  });
}

/** 工程可选的**全部**方案：内置 + 工程自定义（自定义排后面，id 不冲突）。 */
export function projectThemes(): TypographyTheme[] {
  void appState.version;
  return [...BUILTIN_THEMES, ...(appState.project.customThemes ?? [])];
}

/**
 * 非排版颜色字段的写入口径：取色卡给的是槽位引用（`@accent1`），而算法参数 /
 * 特效参数 / 3D 材质只认 hex —— 必须在这里按**当前工程方案**解析。
 */
export function resolveProjectColor(color: string): string {
  return resolveThemeColor(color, projectTheme());
}

/** 某个片段色板下的颜色解析（取色卡写入前 / UI 展示用）。 */
export function resolveClipColor(clipId: string, color: string): string {
  return resolveThemeColor(color, clipTheme(clipId));
}

/**
 * 只换**工程默认方案**（`Project.typographyTheme`），**不动任何已有文本片段**。
 *
 * 这是非排版入口（检查器 / 粒子 / 3D 草稿）取色卡里那颗「选择配色方案」的口径：
 * 它回答的是「我接下来挑的 `@accent` 按哪套方案解析」，顺带成为之后新建排版的
 * 默认。把各片段的 `doc.theme` 一起写掉是另一件事（用户报的「在检查器里换个
 * 方案，全工程的标题都变了色」正是那个越权分支）。
 *
 * **每个片段的方案归它自己**：要全工程换色请去排版页按「应用到整个项目」
 * （`applyProjectTheme`），或在 Agent 侧用 `typo_set_theme({ scope: 'project' })`。
 */
export function setProjectDefaultTheme(id: string): void {
  appState.store.commit(tr('typo.undo.themeProject'), (p) => {
    p.typographyTheme = id;
  });
}

/**
 * 「应用到整个项目」：**一笔撤销**换掉整份工程的配色方案。
 *
 * 写两处：`Project.typographyTheme`（新片段 / 新文档的默认）与每个文本片段的
 * `doc.theme`（已在时间轴上的那些）。只写前者的话，已有的文本片段继续用旧方案，
 * 「应用到整个项目」就名不副实；只写后者的话，之后新建的片段又回落到默认方案。
 *
 * **只有排版 Ribbon 上那颗按钮走这里**（非排版取色卡换方案只写默认，
 * 见 `setProjectDefaultTheme`）。
 *
 * 反向依赖提醒：`agent/typography.ts` 里有一份等价实现（Agent 控制平面不许
 * import `ui/`），改这里的语义时那份要一起改。
 */
export function applyProjectTheme(id: string): void {
  appState.store.commit(tr('typo.undo.themeProject'), (p) => {
    p.typographyTheme = id;
    for (const track of p.tracks) {
      for (const clip of track.clips) {
        if (clip.kind === 'source' && clip.source.type === 'text') clip.source.doc.theme = id;
        else if (clip.palette !== undefined) delete clip.palette;
      }
    }
  });
}
