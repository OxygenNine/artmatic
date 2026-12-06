/**
 * registry.ts — 算法生成器注册表。
 *
 * 新增一个**内置**生成器 = 一个 def 文件 + 这里一行 import。
 * bake 型额外要在 bake.worker.ts 的 BAKERS 里登记（那里有注释提醒）。
 *
 * ## 双层结构（内置 + 插件）
 *
 * 与 `effects/registry.ts` 同构（那边的文件头有完整理由）：内置层在模块加载时
 * 冻结，插件层运行期可写；插件 def 的对外 id 是 `${pluginId}/${局部id}`。
 *
 * ## 插件只支持 realtime
 *
 * `bake` 跑在 Worker 里、`sim` 要满足「seek(f) ≡ 从 0 顺序 step f 次」的
 * 确定性契约 —— 两者都把实现函数交给宿主去另一个上下文里跑。插件的函数对象
 * 没法被结构化克隆进 Worker，而 sim 的确定性契约也无法在加载时自动校验。
 * 所以本期只开放 `realtime`（一段不含头的 fragment + `setUniforms`），
 * 它与内置 realtime 生成器走**完全相同**的编译与派发路径。
 */

import { rule110Def } from './rule110';
import { gameOfLifeDef } from './game-of-life';
import { mandelbrotDef } from './mandelbrot';
import { bifurcationDef } from './bifurcation';
import { langtonsAntDef } from './langtons-ant';
import { lsystemDef } from './lsystem';
import { mengerDef } from './menger';
import { tunnel3dDef } from './tunnel3d';
import { mandelbulbDef } from './mandelbulb';
import { apollonianDef } from './apollonian';
// 多物体 3D 场景：2..4 个几何体共享一个镜头与一套距离场（互相遮挡）
import { scene3dDef } from './scene3d';
import { newtonDef } from './newton';
import { kleinianDef } from './kleinian';
import { lyapunovDef } from './lyapunov';
import { buddhabrotDef } from './buddhabrot';
import { chaosGameDef } from './chaos-game';
import { dlaDef } from './dla';
import { briansBrainDef } from './brians-brain';
import { cyclicCaDef } from './cyclic-ca';
import { snowflakeDef } from './snowflake';
import { leniaDef } from './lenia';
import { wireworldDef } from './wireworld';
import { sandpileDef } from './sandpile';
import { reactionDiffusionDef } from './reaction-diffusion';
import { sceneDefs } from './scenes';
import { smokeDef } from './smoke';
// 引力透镜黑洞：逐像素做光子测地线积分，薄盘穿越 + 多普勒增亮（realtime）
import { blackHoleDef } from './black-hole';
// 同一个黑洞的 three 版：全屏着色器走 `kind:'three'`，代码即实现（见 three-generator.ts）
import { blackHoleThreeDef } from './black-hole-three';
// 闪回：`recall` 型 —— 内容来自时间轴上更早的那一帧，不是算法（见 flashback.ts）
import { flashbackDef } from './flashback';
import { barsDef } from './bars';
// 音频可视化：频谱（条 / 折线 / 环 / 轮廓）与原始波形（示波器）的同一份实现
import { audioVisDef } from './audio-vis';
import { gridDef } from './grid';
import { gradientDef } from './gradient';
// 黑边：四条边各给一个百分比，压在画面之上改画幅（realtime）
import { letterboxDef } from './letterbox';
// 噪声场：value / gradient / voronoi 三族 × 2D/3D，输出灰度，可直接当蒙版源
import { noiseFieldDef } from './noise-field';
import { streamlinesDef } from './streamlines';
// 正多面体：顶点/棱表在 polyhedra.ts，三维与四维共用同一套投影
import { polyhedronDef } from './polyhedron';
// 二维码：文本 → 七种机器可读符号的模块图（sim 型但**没有步进状态**，见文件头）
import { qrCodeDef } from './qr-code';
// 跃动几何：满屏几何形按各自的相位进出场（realtime，全闭式）
import { kineticShapesDef } from './kinetic-shapes';
// 体积云：水平云板 + 3D 噪声的射线累积（realtime，可留透明底）
import { volumetricCloudDef } from './volumetric-cloud';
// 地平线：SDF 地形 + 水面 + 掠飞镜头，五种风格是参数组合（realtime）
import { horizonDef } from './horizon';
// 3D 格式化：位图 → CPU 距离场 → 挤出 + 倒角 + 材质（realtime，吃 asset 参数）
import { extrudeMaterialDef } from './extrude-material';
// 同一个「3D 格式化」的 three 版：真挤出几何 + PBR（见 three-programs/extrude-three.js）
import { extrudeThreeDef } from './extrude-three';
// 3D 隧道的 three 版：拓扑建一次，七个维度由种子驱动（见 three-programs/tunnel/）
import { tunnelThreeDef } from './tunnel-three';
// 粒子：gpu-sim 型，内核在 particles/，后续生成器走 createParticleGenerator 复用
import { particlesDef } from './particles';
// 流体：gpu-sim 型的第二个使用者，八张 RGBA16F 跑 PavelDoGreat 那套 pass 链
import { fluidDef } from './fluid';
import { defaultValues } from '../effects/types';
import { pluginDefId, pluginIdOf, type PluginDefIssue } from '../core/plugin-id';
import type { AlgoAuxRef, GeneratorDef } from './types';
import type { ParamDef } from '../effects/types';
import type { AlgoSetUniforms } from './shader-lib';
import type { Label } from '../i18n/label';

const DEFS = new Map<string, GeneratorDef>(
  [
    rule110Def,
    gameOfLifeDef,
    mandelbrotDef,
    bifurcationDef,
    langtonsAntDef,
    lsystemDef,
    mengerDef,
    // 3D 隧道：以 z 为参数的管体 + 按单元哈希布置的构件（走 sdfKernelMaterial）
    tunnel3dDef,
    mandelbulbDef,
    apollonianDef,
    // 3D 场景：几何体从上面三个里挑，拼进同一个距离场（P4 的落地形态）
    scene3dDef,
    newtonDef,
    kleinianDef,
    lyapunovDef,
    buddhabrotDef,
    chaosGameDef,
    dlaDef,
    reactionDiffusionDef,
    briansBrainDef,
    cyclicCaDef,
    sandpileDef,
    snowflakeDef,
    leniaDef,
    wireworldDef,
    // 基础图案（彩条 / 网格 / 渐变）：从试炼场的测试图产品化而来
    barsDef,
    gridDef,
    gradientDef,
    // 音频可视化：五种样式共用一份 fragment，数据来自 u_spectrum / u_wave
    audioVisDef,
    // 黑边：不是图案而是画幅遮罩，压在别的轨上把画面裁成别的比例
    letterboxDef,
    // 噪声场：三族 × 2D/3D 的灰度噪声，噪声库在 noise-lib.ts
    noiseFieldDef,
    // 流线：发射点 → 接受点的成束曲线（realtime，无状态）
    streamlinesDef,
    // 正多面体：五个柏拉图立体 + 四维正多胞体的线框（realtime，线段解析光栅）
    polyhedronDef,
    // 二维码：文本 → 机器可读符号的模块图（sim 型、无步进状态）
    qrCodeDef,
    // 跃动几何：几何形按各自相位进出场，进出方式可组合（realtime）
    kineticShapesDef,
    // 体积云：射线在水平云板里累积（realtime，支持透明底）
    volumetricCloudDef,
    // 地平线：地形高度场 + 水面平面，五种渲染风格由一组参数给出
    horizonDef,
    // 3D 格式化（three 版）：一张图的轮廓挤出成真几何体，配影棚 PBR 材质。
    extrudeThreeDef,
    // 3D 隧道（three 版）：固定拓扑 + GPU 形变，七个维度由种子驱动。
    tunnelThreeDef,
    // 3D 格式化（SDF 版）：已归档 —— 老工程仍在用，新片段请用 extrude-material-three。
    extrudeMaterialDef,
    // 程序化场景家族（angel-echo scenes.js）—— 一个文件，五个 def
    ...sceneDefs,
    // 体积烟雾：全家族第一个会写 a < 1 的生成器（可压到别的轨道上）
    smokeDef,
    // 黑洞 · 引力透镜（three 版）。SDF 那一版留在下面归档。
    blackHoleThreeDef,
    // 黑洞（SDF 版）：已归档 —— 老工程仍在用，新片段请用 black-hole-three。
    blackHoleDef,
    // 闪回：把片段之前的画面倒着放回来（唯一的 `recall` 型）
    flashbackDef,
    // 粒子：GPU 状态纹理（`gpu-sim`），双击片段进全屏编辑器
    particlesDef,
    // 流体：半拉格朗日平流 + 压力投影 + 涡量约束，染料由喷嘴/mask 注入
    fluidDef,
  ].map((d) => [d.id, d]),
);

const PLUGIN = new Map<string, GeneratorDef>();
const PLUGIN_OWNED = new Map<string, Set<string>>();

/* --------------------------------------------------------- 变更通知 */

let revision = 0;
const listeners = new Set<() => void>();

/** 注册表版本号。只在插件挂载/卸载时增长。见 `effects/registry.ts` 的同名函数。 */
export function algoRegistryRevision(): number {
  return revision;
}

export function onAlgoRegistryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function bump(): void {
  revision++;
  for (const fn of [...listeners]) fn();
}

/* ------------------------------------------------------------- 查询 */

export function getGenerator(id: string): GeneratorDef | null {
  return PLUGIN.get(id) ?? DEFS.get(id) ?? null;
}

export interface GeneratorListEntry {
  id: string;
  nameKey: Label;
  kind: GeneratorDef['kind'];
  /** 一句话说明。内置为 undefined（在 `ALGO_CATALOG` 里），插件写在自己身上。 */
  desc?: Label;
  pluginId: string | null;
  /**
   * 已归档（不再维护，只为老工程保留）。见 `GeneratorDef.archived`。
   *
   * 恒为布尔而不是 `boolean | undefined`：三个消费方（选择器、能力清单、
   * 时间轴最近项）都要判它，让它们各写一次 `=== true` 只是多三处可以写错。
   */
  archived: boolean;
}

export function listGenerators(): GeneratorListEntry[] {
  return [
    ...[...DEFS.values()].map((d) => ({
      id: d.id,
      nameKey: d.nameKey,
      kind: d.kind,
      desc: d.desc,
      pluginId: null,
      archived: d.archived === true,
    })),
    ...[...PLUGIN.values()].map((d) => ({
      id: d.id,
      nameKey: d.nameKey,
      kind: d.kind,
      desc: d.desc,
      pluginId: pluginIdOf(d.id),
      archived: d.archived === true,
    })),
  ];
}

/** 只要内置层。守卫类测试与「批量导出内置缩略图」用。 */
export function listBuiltinGenerators(): {
  id: string;
  nameKey: Label;
  kind: GeneratorDef['kind'];
  archived: boolean;
}[] {
  return [...DEFS.values()].map((d) => ({
    id: d.id,
    nameKey: d.nameKey,
    kind: d.kind,
    archived: d.archived === true,
  }));
}

export function defaultParams(id: string): Record<string, number | string> {
  const def = getGenerator(id);
  return def ? defaultValues(def.params) : {};
}

/**
 * 所有已注册生成器声明过的 **`asset` 型参数键**（内置 + 插件，按需实时扫）。
 *
 * 给 `core/asset-params.ts` 的引用修复用：删素材 / 打开工程时要把指向它的参数
 * 置空，而 `core/` 不认识注册表 —— 由 `app-boot.ts` 把本函数注进去当「额外键来源」。
 *
 * **必须在调用时扫，不能在装配时快照**：插件是在打开工程之后才挂上来的，
 * 快照会让插件的 asset 参数永远修不到（表现是删了素材之后引用还挂着）。
 */
export function listAssetParamKeys(): string[] {
  const out = new Set<string>();
  for (const d of [...DEFS.values(), ...PLUGIN.values()]) {
    for (const p of d.params) {
      if (p.type === 'asset') out.add(p.key);
    }
  }
  return [...out];
}

/** 当前已挂载的插件 id。 */
export function listPluginIds(): string[] {
  return [...PLUGIN_OWNED.keys()];
}

/* ----------------------------------------------------------- 插件层 */

/**
 * 插件注册一个生成器时给的数据。
 *
 * 只收 `realtime` 的那几项（见文件头）：`fragment` **不含头**，运行时会拼
 * `ALGO_HEAD`；`setUniforms` 负责把参数派发到 `u_<key>`。
 */
export interface PluginGeneratorInput {
  id: string;
  name: Label;
  desc?: Label | null;
  params: ParamDef[];
  fragment: string;
  setUniforms: AlgoSetUniforms;
  /** 宿主替插件绑定的内部纹理（媒体池素材 / 字形图集），见 `AlgoAuxRef`。 */
  auxTextures?: AlgoAuxRef[];
}

/**
 * 挂载一个插件的全部生成器。重复调用同一 pluginId 先卸载旧的（热重载语义）。
 * 语义与 `effects/registry.ts::registerPluginEffects` 完全一致。
 */
export function registerPluginGenerators(
  pluginId: string,
  defs: readonly PluginGeneratorInput[],
): { added: string[]; issues: PluginDefIssue[] } {
  unregisterPluginGenerators(pluginId);

  const issues: PluginDefIssue[] = [];
  const added: string[] = [];
  const owned = new Set<string>();

  for (const def of defs) {
    const local = String(def?.id ?? '');
    if (!local) {
      issues.push({ code: 'missing-id', id: '' });
      continue;
    }
    const id = pluginDefId(pluginId, local);
    if (owned.has(id)) {
      issues.push({ code: 'duplicate-id', id: local });
      continue;
    }
    if (DEFS.has(id)) {
      issues.push({ code: 'builtin-conflict', id: local });
      continue;
    }
    owned.add(id);
    PLUGIN.set(id, {
      id,
      nameKey: def.name,
      desc: def.desc ?? undefined,
      params: def.params ?? [],
      kind: 'realtime',
      fragment: def.fragment,
      setUniforms: def.setUniforms,
      ...(def.auxTextures && def.auxTextures.length > 0
        ? { auxTextures: def.auxTextures }
        : {}),
    });
    added.push(id);
  }

  if (owned.size > 0) PLUGIN_OWNED.set(pluginId, owned);
  bump();
  return { added, issues };
}

export function unregisterPluginGenerators(pluginId: string): void {
  const owned = PLUGIN_OWNED.get(pluginId);
  if (!owned) return;
  PLUGIN_OWNED.delete(pluginId);
  for (const id of owned) PLUGIN.delete(id);
  bump();
}
