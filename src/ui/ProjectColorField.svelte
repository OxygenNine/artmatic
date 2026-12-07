<script lang="ts">
  /**
   * ProjectColorField — 非排版入口的取色卡（检查器 / 粒子编辑器 / 3D 草稿）。
   *
   * 与 `controls/ColorField` 只差两件事：
   *  1. 配色方案固定读**工程级**（`Project.typographyTheme` + `customThemes`），
   *     不由调用方逐个传 —— 传漏一处的表现是「色卡画着 Office、写入按 Office
   *     解析」，而且只在工程换过方案之后才看得出来，不报任何错；
   *  2. 取色卡里多一个「选择配色方案」，选中即换**工程默认方案**——它决定
   *     接下来挑的 `@accent` 按哪套解析、以及之后新建排版的默认。**不写各文本
   *     片段的 `doc.theme`**：那些方案归片段自己，全工程换色是排版 Ribbon 上
   *     「应用到整个项目」那颗按钮（`applyProjectTheme`）的事。
   *
   * 排版编辑器不用它：那里的方案属于当前文档（`doc.theme`），换方案在图库上。
   */
  import ColorField from './controls/ColorField.svelte';
  import { schemeOptions } from './controls/scheme-options';
  import { projectTheme, projectThemes, setProjectDefaultTheme } from './project-theme';

  interface Props {
    /** 存的值（可能是 `@accent1` 这样的主题引用；空 = 无颜色）。 */
    value: string;
    /** 无障碍名（色块没有文字，必须给）。 */
    label: string;
    /** 允许「无颜色」（高亮 / 填充这类可以没有的颜色）。 */
    allowNone?: boolean;
    /** 宿主想加在按钮上的类（尺寸微调）。 */
    class?: string;
    testid?: string;
    onchange: (v: string) => void;
  }
  const {
    value,
    label,
    allowNone = false,
    class: className = '',
    testid,
    onchange,
  }: Props = $props();

  const palette = $derived(projectTheme());
  const schemes = $derived(schemeOptions(projectThemes()));
</script>

<ColorField
  {value}
  {label}
  {allowNone}
  class={className}
  {testid}
  theme={palette}
  {schemes}
  themeId={palette.id}
  onpicktheme={setProjectDefaultTheme}
  {onchange}
/>
