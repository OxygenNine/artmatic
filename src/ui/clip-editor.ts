/**
 * clip-editor.ts — 「双击这个片段会进哪个子界面」的**唯一判据**。
 *
 * 四个地方要同一份答案，各写一份的下场是「片段上画着 palette 图标、双击却只
 * 打开了抽屉」——不报错，只在用户点下去时才暴露：
 *
 *   · 双击分派       `ui/app-state.svelte.ts::openClipEditor`
 *   · 时间轴片段角标 `timeline/ClipView.svelte`
 *   · 检查器入口按钮 `ui/Inspector.svelte`
 *   · 底栏提示       `timeline/Timeline.svelte` 解析 → `ui/hints.ts` 出文案
 *
 * 判据刻意放在 `ui/`（而不是 `core/`）：它描述的是**界面分派**，不是工程数据。
 * 但它不依赖任何 UI 状态，只读片段本身，所以能单测、也能被纯逻辑的 hints 引用。
 */
import { isGradeDef } from '../core/grade';
import { getGenerator } from '../algos/registry';
import type { AnyClip } from '../core/schema';

/**
 * 片段自己的独立编辑页。
 *
 * `particles` 是**粒子编辑器**这个具体界面，不是「任何 gpu-sim」。判据读
 * `def.fullscreenEditor`（生成器自报有没有配界面），**不读 `kind`**：
 * 流体复用了粒子的内核，但它的参数在检查器里放得下，而 `ParticleEditor`
 * 的版面是照粒子写的 —— 按 kind 判会让它双击进到一页大半控件与它无关，
 * 看起来像「复用的时候忘删了」。
 */
export type ClipEditorKind = 'grade' | 'typography' | 'particles' | 'layout3d' | 'three';

/** 这个生成器有没有配好全屏编辑页（缺省没有）。 */
export function hasFullscreenEditor(generatorId: string): boolean {
  const def = getGenerator(generatorId);
  return def?.kind === 'gpu-sim' && def.fullscreenEditor === true;
}

/**
 * 片段能进的编辑页；`null` = 没有独立页面（双击只打开检查器抽屉）。
 *
 * - 排版：`source` 且来源是 `text`（工程里就是排版文档）。
 * - 调色：`effect` 且链上**真有 `grade-*`** —— 不看片段名、不看标签。
 *   即便这条 grade 被停用也照样算：用户要能进去把它重新打开。
 * - 粒子：`source` 且生成器**声明了** `fullscreenEditor` —— 参数表几十项 +
 *   预设 + 发射器形状，检查器的一列平铺放不下。共内核不等于共界面：流体是
 *   `gpu-sim` 但没这个字段，双击只开检查器。
 */
export function clipEditorOf(clip: AnyClip): ClipEditorKind | null {
  if (clip.kind === 'source' && clip.source.type === 'text') return 'typography';
  // 3D 草稿：判据就是源类型。它没有「参数表」可放到检查器里 ——
  // 场景本身只能在三列页面里编辑。
  if (clip.kind === 'source' && clip.source.type === 'layout') return 'layout3d';
  // three 片段：参数由代码声明、控件由 controls() 声明，操控页是它们的高频投影。
  if (clip.kind === 'source' && clip.source.type === 'three') return 'three';
  if (clip.kind === 'effect' && clip.chain.some((i) => isGradeDef(i.defId))) return 'grade';
  if (clip.kind === 'source' && clip.source.type === 'algo' && hasFullscreenEditor(clip.source.generator)) {
    return 'particles';
  }
  return null;
}
