<script lang="ts">
  /**
   * ProjectColorField — 非排版入口的取色卡（检查器 / 粒子编辑器 / 3D 草稿 / 批注）。
   *
   * 与 `controls/ColorField` 只差一件事：配色方案不是调用方逐个传，而是读
   * **片段/工程生效的色板**（`clipTheme(clipId)` / `projectTheme()`）。
   * 传漏一处的表现是「色卡画着 Office、写入按 Office 解析」，而且只在工程换过
   * 方案之后才看得出来，不报任何错。
   *
   * 取色卡里**不再有「选择配色方案」**：工程的色板在「设置 → 当前工程」里选，
   * 片段的私有色板在检查器顶部的显式入口里选。取色卡只负责在这个色板里挑色，
   * 写回的值保持引用（`@accent1` / `@bg`）或裸 hex，由渲染栈按片段色板解析。
   *
   * 排版编辑器不用它：那里的方案属于当前文档（`doc.theme`），换方案在图库上。
   */
  import ColorField from './controls/ColorField.svelte';
  import { projectTheme, clipTheme } from './project-theme';

  interface Props {
    /** 存的值（可能是 `@accent1` 这样的色板引用；空 = 无颜色）。 */
    value: string;
    /** 所属片段 id：传了就按该片段生效的色板显示（私有色板 → 工程色板）。 */
    clipId?: string;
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
    clipId,
    label,
    allowNone = false,
    class: className = '',
    testid,
    onchange,
  }: Props = $props();

  const palette = $derived(clipId ? clipTheme(clipId) : projectTheme());
</script>

<ColorField {value} {label} {allowNone} class={className} {testid} theme={palette} {onchange} />
