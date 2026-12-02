/**
 * 取色卡「选择配色方案」列表的数据形状与构造。
 *
 * 与「设计」选项卡的图库（`RibbonThemes`）同源：一排色带 + 方案名。
 * 配色方案靠名字挑不出来（「蓝色暖调」到底多暖只能看），所以色带是必需的。
 */

import { tr } from '../../i18n/index.svelte';
import { themeBands, type TypographyTheme } from '../../typography/theme';

/** 方案列表的一项（纯展示数据：取色卡只管画，不认识工程）。 */
export interface SchemeOption {
  id: string;
  label: string;
  /** 色带（深色 2 / 浅色 2 / 六个强调色），见 `themeBands`。 */
  colors: string[];
}

/**
 * 方案表 → 方案列表。标签规则与图库一致：自定义方案用用户命名，内置方案走文案键。
 */
export function schemeOptions(themes: readonly TypographyTheme[]): SchemeOption[] {
  return themes.map((t) => ({
    id: t.id,
    label: t.name ?? (t.labelKey ? tr(t.labelKey) : t.id),
    colors: themeBands(t),
  }));
}
