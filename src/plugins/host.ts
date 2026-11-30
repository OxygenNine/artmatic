/**
 * host.ts — 插件的**运行期宿主**：加载、注册、编译校验、引用计数、卸载。
 *
 * 它是插件系统里唯一持有可变状态的地方，所以职责边界要划清楚：
 *
 *   `project/plugins.ts`   字节怎么进出工程目录
 *   `plugins/manifest.ts`  一个导出物是不是合法的插件清单
 *   `plugins/loader.ts`    字节 → ES 模块
 *   **`plugins/host.ts`**  把上面三件事接起来，并决定**谁在什么时候被卸载**
 *
 * ## 引用计数：为什么必须有
 *
 * 顶栏选项卡就是工程（AGENTS §5.2），一个页面可以同时开多份工程，而插件是
 * **工程级**的。注册表却是**进程级单例**。于是：
 *
 *   工程 A 打开 → 挂上 my-plugin      （注册表：有）
 *   工程 B 打开 → 也挂 my-plugin      （注册表：已经有，什么都不用做）
 *   工程 A 关闭 → **不能卸载**         （B 还在用）
 *   工程 B 关闭 → 这时候才能卸载
 *
 * 按 pluginId 记账而不是按工程整体记账：两个工程可以各自带一份插件集，
 * 交集部分共用同一份注册。
 *
 * ## 编译校验：错误必须落在「加载」这一刻
 *
 * 着色器是惰性编译的 —— 语法错误在你点到它之前不报（见 `compile-all.ts` 的
 * 文件头）。对内置特效那只意味着「晚一点发现」，对插件却**不可接受**：
 * 用户装了一个坏插件，表现会是「这个特效没反应」，而他没有任何线索指向插件。
 * 所以挂载时就用**与运行期同名**的 `Kit.quad` 编一遍，编不过的 def
 * **直接从注册表里撤掉** —— 渲染层的既有降级（passthrough / null）会自动接管，
 * 画面不会崩，而问题清清楚楚落在插件面板上。
 *
 * **校验在后台队列里跑，不是挂载的一部分。** 一个 SDF 生成器的同步 `linkProgram`
 * 在 D3D11 上实测 4–7 s（`kit.ts` 的 `Program` 注释记着同一条），五个插件就是
 * 三十秒；它以前整段压在 `openAt` 的同步栈上，症状是「打开工程时整个浏览器冻住、
 * 和死了一样」。现在走 `async: true` 的异步链接：编译在驱动线程上跑，主线程每帧
 * 只查一次状态，缺的 def 由渲染层「这一帧缺席」的既有语义兜住，校验完再剔除。
 * 所以 `mountFromDirectory` 返回时 `verified` 还是 false 是**正常状态**。
 *
 * Kit 是预览时才有的（`appState.attachPreview` 惰性装配），所以校验分两段：
 * 挂载时若还没有 Kit 就标成「待校验」，`attachKit()` 时补做。
 */

import {
  registerPluginGenerators,
  unregisterPluginGenerators,
  type PluginGeneratorInput,
} from '../algos/registry';
import {
  registerPluginEffects,
  unregisterPlugin,
  type PluginEffectInput,
} from '../effects/registry';
import { compileAlgoShaderAsync, compileEffectAsync } from '../effects/compile-all';
import { effectProgramName } from '../effects/shader-def';
import { algoProgramName, algoTintProgramName } from '../algos/shader-lib';
import { pluginDefId } from '../core/plugin-id';
import type { Kit } from '../engine/kit';
import type { Project } from '../core/schema';
import type { PluginThreeDef } from './manifest';
import {
  pluginIdFromFileName,
  pluginsDir,
  readPluginFileByName,
  readPluginFiles,
  removePluginFile,
  removePluginFileByName,
  renamePluginFile,
  writePluginFile,
} from '../project/plugins';
import { pluginFileName } from '../project/layout';
import { removePluginState } from '../project/plugin-state';
import type { FsDirHandle } from '../project/fs';
import {
  frozenHookInput,
  registerPluginTypoHooks,
  unregisterPluginTypoHooks,
} from '../typography/hook-registry';
import { createTextElement, createTypographyDocument } from '../typography/document';
import type { TypoHookDef } from '../typography/hook-types';
import { importPluginModule } from './loader';
import { findMissingPlugins, type MissingPluginRef } from './missing';
import {
  manifestFromModule,
  validateManifest,
  type PluginIssue,
  type PluginManifest,
} from './manifest';
import { formatActionResult, resolveActionArgs } from './action-args';
import type {
  PluginActionDef,
  PluginActivate,
  PluginApi,
  PluginApiHandle,
  PluginPanelDef,
  PluginRuntime,
} from './api-types';

/** 停用的插件文件后缀。与 `project/plugins.ts` 的 `PLUGIN_DISABLED_EXT` 一致。 */
export const DISABLED_EXT = '.disabled';

export interface PluginFailure {
  code: 'import-failed' | 'timeout' | 'not-a-plugin' | 'invalid-manifest' | 'read-failed';
  /** 非文案的细节（错误名、超时毫秒数、字段名）。句子由 UI 按 code 拼。 */
  detail: string;
}

export type PluginStatus = 'ok' | 'partial' | 'failed' | 'disabled';

export interface LoadedPlugin {
  id: string;
  /** 清单里的展示名。加载失败 / 停用时为 null（那时没有清单可读）。 */
  name: string | null;
  author: string | null;
  version: string | null;
  license: string | null;
  /**
   * **磁盘上的**文件名（含扩展名）。
   *
   * `null` = 还没有写进磁盘（内存导入、还没保存过工程）。
   *
   * ⚠️ 停用 / 启用 / 移除**必须按它来寻址**，不能按 `${id}.js` 拼：
   * 磁盘上的文件名可以与插件 id 不同（外部放进去的文件、用户改过名、
   * 我们自己写进去时用的是 id 而用户选的文件叫别的）。按 id 拼的表现是
   * 「点了停用，文件没改名，重开工程又回来了」—— 而且没有任何报错。
   * 见 `findFile`。
   */
  fileName: string | null;
  enabled: boolean;
  status: PluginStatus;
  /** 真正进了注册表的条目数（编译失败的已剔除）。 */
  effectCount: number;
  generatorCount: number;
  /** 真正进了注册表的排版文档钩子数（校验失败的已剔除）。 */
  hookCount: number;
  /**
   * three 代码池（API v4）。**不进注册表**：片段按 `{ plugin, name }` 反查，
   * 查的就是这份数组。改插件 → 数组换一份 → 引用它的片段下一帧就是新代码。
   */
  three: PluginThreeDef[];
  /**
   * 面板与动作（API v3）。面板带 `render`，UI 那一层要直接用它。
   *
   * 它们**不进任何注册表**：面板是 UI 消费的，动作是 `run()` 直接调的，
   * 都不需要在渲染路径上按 id 反查。少一张注册表就少一处「卸载时漏清」。
   */
  panels: PluginPanelDef[];
  actions: PluginActionDef[];
  /** 有没有至少一个 (插件, 工程) 实例真的激活成功（Rail 图标灰显的判据）。 */
  activated: boolean;
  /** 被降级 / 被丢掉的条目，以及加载失败的原因。 */
  issues: PluginIssue[];
  failure: PluginFailure | null;
  /** 有没有跑过着色器编译校验（没有 Kit 时会推迟到 `attachKit`）。 */
  verified: boolean;
}

/** 一份 (插件, 工程) 运行期实例。 */
interface PluginInstance {
  handle: PluginApiHandle;
  /** `activate(api)` 的返回值（如果它是函数）。 */
  dispose: (() => void) | null;
}

export interface PluginImportOutcome {
  /** 失败时也会给一个 id（由文件名推出来），好让面板上有一行可看。 */
  pluginId: string;
  ok: boolean;
  issues: PluginIssue[];
}

/** 一次动作调用的结果。失败也**不抛** —— 面板与 Agent 都要一句可展示的原因。 */
export type PluginActionOutcome =
  | { ok: true; value: unknown; truncated: boolean }
  | { ok: false; detail: string };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 内部记录：比 `LoadedPlugin` 多出「重放注册需要的东西」。 */
interface PluginRecord {
  info: LoadedPlugin;
  /**
   * 源码指纹（`sourceFingerprint`）。同一个 id 再导入时靠它区分
   * 「两个工程带了同一份插件」与「作者改了源码，要重载」。
   *
   * 加载失败 / 停用的记录没有源码，给 `null`（永远不会命中）。
   */
  sourceKey: number | null;
  /** 实际进了注册表的那部分。停用 / 重新启用时用它重放。 */
  registeredEffects: PluginEffectInput[];
  registeredGenerators: PluginGeneratorInput[];
  registeredHooks: TypoHookDef[];
  panels: PluginPanelDef[];
  actions: PluginActionDef[];
  activate: PluginActivate | null;
  /**
   * 引用计数。值 = `true` 表示**临时键**（打开工程时为了让 `open` 钩子生效
   * 先挂的那一次，键形如 `open:<n>`）—— 临时键不激活插件，只共享注册表。
   */
  holders: Map<string, boolean>;
  /** 每个真实工程一份运行期实例（`activate` 只在这些键上跑）。 */
  instances: Map<string, PluginInstance>;
  /** 激活失败过的工程键：不反复重试（同一份源码会以同样的方式再失败）。 */
  activationFailed: Set<string>;
  /** 图标白名单校验过没有（`setRuntime` 晚于安装时要补一次）。 */
  iconsChecked: boolean;
}

/**
 * 源码指纹（FNV-1a 32 位）。
 *
 * 不能用引用比较：`mountFromDirectory` 每次读盘、`importBytes` 每次编码
 * 都是新的 `Uint8Array`。只用来回答「是不是同一份源码」，碰撞概率够了。
 */
function sourceFingerprint(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class PluginHost {
  private readonly records = new Map<string, PluginRecord>();
  private kit: Kit | null = null;
  private runtime: PluginRuntime | null = null;
  private listeners = new Set<() => void>();
  private rev = 0;

  /* --------------------------------------------------------- 订阅 */

  /** 版本号。UI 把它镜像进 `$state` 即可获得响应式（见 `ui/registry-revision`）。 */
  revision(): number {
    return this.rev;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private bump(): void {
    this.rev++;
    for (const fn of [...this.listeners]) fn();
  }

  /* --------------------------------------------------------- 查询 */

  list(): LoadedPlugin[] {
    return [...this.records.values()]
      .map((r) => r.info)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get(pluginId: string): LoadedPlugin | null {
    return this.records.get(pluginId)?.info ?? null;
  }

  /**
   * 插件提供的 three 代码（片段引用的解析口）。
   *
   * 停用 / 加载失败 / 没这个程序都返回 null —— 调用方（渲染侧、检查器、控制平面）
   * 拿到 null 时按「这一层没有画面」处理。**停用的插件不提供代码**：three 程序
   * 是会被执行的 JS，停用就该真的停。
   */
  threeCode(pluginId: string, name: string): string | null {
    const info = this.records.get(pluginId)?.info;
    if (!info || !info.enabled) return null;
    return info.three.find((p) => p.name === name)?.code ?? null;
  }

  /**
   * 已**安装**的插件 id（含加载失败与停用的）。
   *
   * 与「已注册进注册表」是两件事，别混：缺失提示问的是「用户装没装这个插件」。
   * 装了一个坏插件不该提示「请导入插件」—— 那会把人引到完全错误的方向。
   */
  installedIds(): Set<string> {
    return new Set(this.records.keys());
  }

  /** 某个工程引用了、但没装的插件。 */
  missing(project: Project): MissingPluginRef[] {
    return findMissingPlugins(project, this.installedIds());
  }

  /* --------------------------------------------------------- 校验 */

  /**
   * 接上渲染上下文。装配完预览后调用一次；此后挂载的插件立即校验，
   * 之前挂载过的补做。
   *
   * 传 `null` 表示预览被销毁：已校验的状态保留，之后的挂载重新变成「待校验」。
   */
  attachKit(kit: Kit | null): void {
    /*
     * 换了一台 Kit：旧上下文里的 program 已经随它一起没了，之前校验通过的状态
     * 不再成立，得重编一遍。实践中几乎不会发生（Kit 与 canvas 同生共死，
     * 而主界面的 canvas 不卸载），但把判据写在这里比「相信它不会发生」便宜。
     *
     * 之前**被剔除**的 def 不在这里复位：同一份源码在同一个实现上还会编不过，
     * 重试只会让它们重新污染注册表。
     */
    const swapped = kit !== null && this.kit !== null && kit !== this.kit;
    this.kit = kit;
    if (!kit) return;
    if (swapped) {
      for (const rec of this.records.values()) {
        if (rec.info.enabled) rec.info.verified = false;
      }
    }
    let changed = false;
    for (const rec of this.records.values()) {
      if (rec.info.verified || !rec.info.enabled) continue;
      this.scheduleVerify(rec);
      changed = true;
    }
    if (changed) this.bump();
  }

  /**
   * 排一次着色器校验。**立即返回** —— 结果体现为 `verified` / `status` /
   * 注册表剔除，UI 靠 `bump()` 之后的 `revision` 重算。
   *
   * 串行：一个 def 一次链接，前一个没好不排下一个。并行会把驱动的编译线程
   * 塞满，而收益只是让本来就不挡人的活早几秒做完。
   */
  private scheduleVerify(rec: PluginRecord): void {
    const kit = this.kit;
    if (!kit || rec.info.verified || !rec.info.enabled || rec.info.failure) return;
    // 已经排过一次就别重复排（`verifyNow` 与 `install` 可能都调它）。
    if (this.verifyJobs.has(rec)) return;
    const job = this.verifyChain
      .then(() => this.verify(rec, kit))
      .catch((e) => {
        // 队列不能被一次异常毒死：后面的插件还要校验。
        console.error('[plugins] shader verify failed', e);
      })
      /*
       * 跑完就摘掉登记：留着它，`disable` → `enable` 那条路（`replay` 会把
       * `verified` 复位并要求重验）会被这个残留挡住，插件从此永远停在「待校验」。
       */
      .finally(() => this.verifyJobs.delete(rec));
    this.verifyJobs.set(rec, job);
    this.verifyChain = job;
  }

  /**
   * 等到这个插件的着色器校验跑完。**只有「必须当场拿到一句真话」的调用方用它**：
   * Agent 的 `plugin_try` / `plugin_install` 要把编译结果写进回执，模型据此决定
   * 下一步改哪一行。工程打开那条路**绝对不许**等 —— 那份等待正是过去「打开工程
   * 三十秒白屏」的来源。
   */
  async verifyNow(pluginId: string): Promise<void> {
    const rec = this.records.get(pluginId);
    if (!rec || !this.kit) return;
    this.scheduleVerify(rec);
    await this.verifyJobs.get(rec);
  }

  /** 排队中的校验链（串行）。见 `scheduleVerify`。 */
  private verifyChain: Promise<void> = Promise.resolve();
  /** 每个记录在飞的那一次校验（去重 + `verifyNow` 的等待点）。 */
  private readonly verifyJobs = new WeakMap<PluginRecord, Promise<void>>();

  /**
   * 记录还是不是「原来那一个」：校验期间可能被热重载 / 停用 / 卸载，
   * 那时把结果写回去会污染新记录（甚至把它标成 verified、剔掉新 def）。
   */
  private stillCurrent(rec: PluginRecord, kit: Kit): boolean {
    return (
      this.records.get(rec.info.id) === rec &&
      this.kit === kit &&
      rec.info.enabled &&
      !rec.info.failure
    );
  }

  /**
   * 用真 GL 编译这个插件带来的每一个 def。
   *
   * 名字走 `effectProgramName` / `algoProgramName`（与运行期同源），所以这里
   * 编好的就是运行期要用的那一份 program —— 不是「另编一份看看」。
   *
   * 每一步之间都让出主线程（`compileXxxAsync` 内部轮询），所以一个 6 s 的
   * SDF 链接不会把这一帧卡住。
   */
  private async verify(rec: PluginRecord, kit: Kit): Promise<void> {
    if (!this.stillCurrent(rec, kit)) return;

    const okEffects: PluginEffectInput[] = [];
    const okGenerators: PluginGeneratorInput[] = [];

    for (const def of rec.registeredEffects) {
      const id = pluginDefId(rec.info.id, def.id);
      const r = await compileEffectAsync(kit, id);
      if (!this.stillCurrent(rec, kit)) return;
      if (r.ok) {
        okEffects.push(def);
        for (const d of r.dropped ?? []) {
          rec.info.issues.push({ code: 'dropped-uniform', path: `effects:${def.id}`, detail: d });
        }
      } else {
        rec.info.issues.push({ code: 'compile-failed', path: `effects:${def.id}`, detail: r.error ?? '' });
      }
    }

    for (const def of rec.registeredGenerators) {
      const id = pluginDefId(rec.info.id, def.id);
      const r = await compileAlgoShaderAsync(kit, id);
      if (!this.stillCurrent(rec, kit)) return;
      if (r.ok) {
        okGenerators.push(def);
        /*
         * `dropped` 是「声明了但被链接器丢掉」的 uniform。**只报参数对应的那些**。
         *
         * `compileAlgoShaderAsync` 原本把 head 自己提供的 `u_time` / `u_delta` /
         * `u_seed` / `u_resolution` / `u_aspect` 也算进去，那对**内置**生成器是有
         * 意义的（它们总会读其中几个，一个都没读说明写错了）。但一个插件生成器
         * 完全可以合法地什么都不读（比如纯色、纯程序化图案）—— 那样会凭空得到
         * 5 条「参数不会有反应」，把状态打成「部分可用」。
         *
         * 这条检查的本意是「**参数**拨了没反应」，所以判据就是参数名。
         */
        const paramUniforms = new Set(def.params.map((p) => `u_${p.key}`));
        for (const d of r.dropped ?? []) {
          if (!paramUniforms.has(d)) continue;
          rec.info.issues.push({ code: 'dropped-uniform', path: `generators:${def.id}`, detail: d });
        }
      } else {
        rec.info.issues.push({ code: 'compile-failed', path: `generators:${def.id}`, detail: r.error ?? '' });
      }
    }

    rec.info.verified = true;
    // 有 def 被剔除 ⇒ 重新灌一遍（注册表是「整插件替换」语义）。
    if (okEffects.length !== rec.registeredEffects.length) {
      registerPluginEffects(rec.info.id, okEffects);
    }
    if (okGenerators.length !== rec.registeredGenerators.length) {
      registerPluginGenerators(rec.info.id, okGenerators);
    }
    rec.registeredEffects = okEffects;
    rec.registeredGenerators = okGenerators;
    rec.info.effectCount = okEffects.length;
    rec.info.generatorCount = okGenerators.length;
    rec.info.status = this.statusOf(rec);
    this.bump();
  }

  /**
   * 文档钩子校验：在一份**合成小文档**上真跑一次，抛错 / 返回不是对象的
   * 直接剔除（与 `compile-failed` 同口径）。
   *
   * 它不需要 GL，所以不像着色器那样等 `attachKit`：插件一挂上就能给出结论。
   * 输入用 `frozenHookInput`，与运行期完全一致 —— 只读输入下会抛的钩子
   * 必须在**挂载时**就暴露，而不是等用户打开某个工程时才炸。
   */
  private verifyHooks(rec: PluginRecord): void {
    const ok: TypoHookDef[] = [];
    if (rec.registeredHooks.length) {
      const sample = createTypographyDocument({ w: 640, h: 360 });
      sample.elements.push(createTextElement(sample.size, { text: 'Hook check' }));
      for (const hook of rec.registeredHooks) {
        try {
          const out = hook.run(frozenHookInput(sample), { phase: hook.phase });
          if (
            out !== undefined &&
            out !== null &&
            (typeof out !== 'object' ||
              Array.isArray(out) ||
              typeof (out as { then?: unknown }).then === 'function')
          ) {
            throw new Error('hook must return a document object or undefined');
          }
          ok.push(hook);
        } catch (err) {
          rec.info.issues.push({
            code: 'hook-failed',
            path: `typography:${hook.id}`,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    registerPluginTypoHooks(rec.info.id, ok);
    rec.registeredHooks = ok;
    rec.info.hookCount = ok.length;
    rec.info.status = this.statusOf(rec);
  }

  private statusOf(rec: PluginRecord): PluginStatus {
    if (!rec.info.enabled) return 'disabled';
    if (rec.info.failure) return 'failed';
    /*
     * 「有东西」的判据把面板 / 动作 / activate 也算上：只有面板的插件是合法的
     * （它的可见产出就是那个窗口），不能因为特效与生成器都是 0 就打成 failed。
     *
     * **`three` 代码池必须一起算**：它不进注册表，所以 `effectCount` /
     * `generatorCount` 对只带代码池的插件恒为 0；漏算的表现是这条插件被判定成
     * `failed` —— 而 `importBytes` 的 `ok` 从这个 status 派生，于是「加载失败、
     * issues 是空数组」，`plugin_install` 拒收、UI 也不写盘。磁盘上的插件文件
     * 反而是好的，同一段代码写进内联片段也照常出图，所以症状看起来像「插件
     * 永远解析不了」。
     */
    const defs =
      rec.info.effectCount +
      rec.info.generatorCount +
      rec.info.hookCount +
      rec.info.three.length +
      rec.info.panels.length +
      rec.info.actions.length;
    if (defs === 0 && !rec.activate) return 'failed';
    return rec.info.issues.length > 0 ? 'partial' : 'ok';
  }

  /* --------------------------------------------- 运行期 API（v3） */

  /**
   * 接上 UI 那一侧的实现（`ui/plugins/plugin-bridge.ts`）。
   *
   * 与 `attachKit` 同构：装配晚于插件安装是常态（先读工程、后接 UI），所以
   * 这里对**已经挂着的**插件补做一次激活。传 `null` 表示 UI 拆了 —— 所有实例
   * 先 dispose 再摘掉引用（插件的 dispose 里可能有 DOM / 定时器）。
   */
  async attachRuntime(runtime: PluginRuntime): Promise<void> {
    this.runtime = runtime;
    let changed = false;
    for (const rec of this.records.values()) {
      if (this.checkIcons(rec)) changed = true;
      if (await this.activateHolders(rec)) changed = true;
    }
    if (changed) this.bump();
  }

  /** UI 拆了：所有实例先 dispose（插件的收尾里可能有 DOM / 定时器），再摘引用。 */
  detachRuntime(): void {
    for (const rec of this.records.values()) {
      for (const key of [...rec.instances.keys()]) this.deactivate(rec, key);
    }
    this.runtime = null;
  }

  /**
   * 面板 / 动作拿 API 的入口（同步）。
   *
   * 只返回**已经激活**的实例；没激活时返回 null，调用方走 `ensureActive()`。
   * 不在这里顺手激活是因为 `createApi` 是异步的（要读插件状态）。
   */
  apiFor(pluginId: string, projectKey: string): PluginApi | null {
    return this.records.get(pluginId)?.instances.get(projectKey)?.handle.api ?? null;
  }

  /** 确保 (plugin, project) 已激活。面板第一次打开时用。 */
  async ensureActive(pluginId: string, projectKey: string): Promise<boolean> {
    const rec = this.records.get(pluginId);
    if (!rec) return false;
    if (rec.instances.has(projectKey)) return true;
    if (!rec.holders.has(projectKey)) return false;
    const created = await this.activate(rec, projectKey);
    if (created) this.bump();
    return rec.instances.has(projectKey);
  }

  /** 这个工程能用的全局面板（Rail 与面板层都读它）。 */
  panelsFor(projectKey: string): { pluginId: string; panel: PluginPanelDef }[] {
    const out: { pluginId: string; panel: PluginPanelDef }[] = [];
    for (const rec of this.records.values()) {
      if (!rec.info.enabled || !rec.holders.has(projectKey)) continue;
      for (const panel of rec.panels) out.push({ pluginId: rec.info.id, panel });
    }
    return out.sort((a, b) =>
      `${a.pluginId}/${a.panel.id}` < `${b.pluginId}/${b.panel.id}` ? -1 : 1,
    );
  }

  /**
   * 执行一个动作（面板与 Agent 共用）。
   *
   * 参数在这里补齐 / 拒绝未知键 / 校验类型（`resolveActionArgs`），
   * 失败**不抛**：调用方要拿到一句可展示的原因，而不是一个异常。
   */
  async invokeAction(
    pluginId: string,
    actionId: string,
    rawArgs: unknown,
    projectKey: string,
  ): Promise<PluginActionOutcome> {
    const rec = this.records.get(pluginId);
    if (!rec || !rec.info.enabled) return { ok: false, detail: 'not-installed' };
    const def = rec.actions.find((a) => a.id === actionId);
    if (!def) return { ok: false, detail: `unknown-action:${actionId}` };
    await this.ensureActive(pluginId, projectKey);
    const api = this.apiFor(pluginId, projectKey);
    if (!api) return { ok: false, detail: 'not-active' };
    const resolved = resolveActionArgs(def, rawArgs);
    if (!resolved.ok) return { ok: false, detail: resolved.detail };
    try {
      const value = await def.run(api, resolved.args);
      return { ok: true, ...formatActionResult(value) };
    } catch (err) {
      const detail = errText(err);
      this.noteIssue(rec, { code: 'action-failed', path: `actions:${actionId}`, detail });
      this.bump();
      return { ok: false, detail };
    }
  }

  /** 面板渲染抛错时由 UI 调一次（面板体内还会显示同一句话）。 */
  reportPanelFailure(pluginId: string, panelId: string, detail: string): void {
    const rec = this.records.get(pluginId);
    if (!rec) return;
    this.noteIssue(rec, { code: 'panel-failed', path: `panels:${panelId}`, detail });
    this.bump();
  }

  private async activateHolders(rec: PluginRecord): Promise<boolean> {
    let changed = false;
    for (const [key, transient] of rec.holders) {
      if (transient) continue;
      if (await this.activate(rec, key)) changed = true;
    }
    return changed;
  }

  /**
   * 激活一个 (插件, 工程) 实例。
   *
   * 失败**不重试**：同一份源码在同一个宿主上会以同样的方式再失败，反复重试
   * 只会让 Rail 图标一直在灰与不灰之间跳。想重来就重新导入 / 改源码。
   */
  private async activate(rec: PluginRecord, projectKey: string): Promise<boolean> {
    if (rec.instances.has(projectKey) || rec.activationFailed.has(projectKey)) return false;
    if (!rec.info.enabled || rec.info.failure) return false;
    const runtime = this.runtime;
    if (!runtime) return false;
    const handle = await runtime.createApi(rec.info.id, projectKey);
    if (!handle) return false;
    /*
     * `await` 期间可能有人把这条记录换掉（热重载 / 停用）：实例挂到一个已经
     * 不在表里的 record 上是**永远不会被 dispose** 的泄漏，还会让新的那版
     * 插件拿到一个指向旧源码的 API。所以这里再确认一次。
     */
    if (this.records.get(rec.info.id) !== rec) {
      try {
        handle.dispose();
      } catch {
        /* 见下：卸载路径不抛 */
      }
      return false;
    }

    let dispose: (() => void) | null = null;
    try {
      const out = rec.activate ? rec.activate(handle.api) : undefined;
      if (typeof out === 'function') dispose = out as () => void;
    } catch (err) {
      rec.activationFailed.add(projectKey);
      try {
        handle.dispose();
      } catch {
        /* 卸载期的失败只能吞掉：这里已经在报告第一条了 */
      }
      this.noteIssue(rec, { code: 'activate-failed', path: 'activate', detail: errText(err) });
      return true;
    }

    rec.instances.set(projectKey, { handle, dispose });
    rec.info.activated = true;
    rec.info.status = this.statusOf(rec);
    return true;
  }

  /** 拆一个实例：**先让插件自己收尾，再退订 API**（顺序反了会调已失效的订阅）。 */
  private deactivate(rec: PluginRecord, projectKey: string): boolean {
    const inst = rec.instances.get(projectKey);
    if (!inst) return false;
    rec.instances.delete(projectKey);
    try {
      inst.dispose?.();
    } catch (err) {
      this.noteIssue(rec, { code: 'activate-failed', path: 'dispose', detail: errText(err) });
    }
    try {
      inst.handle.dispose();
    } catch {
      /* 同上：卸载路径不抛 */
    }
    rec.info.activated = rec.instances.size > 0;
    rec.info.status = this.statusOf(rec);
    return true;
  }

  /** 未知图标降级成一条警告（白名单在 `ui/icons.ts`，走注入的 runtime 问）。 */
  private checkIcons(rec: PluginRecord): boolean {
    if (rec.iconsChecked || !this.runtime) return false;
    rec.iconsChecked = true;
    let changed = false;
    for (const panel of rec.panels) {
      if (!panel.icon || this.runtime.hasIcon(panel.icon)) continue;
      rec.info.issues.push({
        code: 'unknown-meta',
        path: `panels:${panel.id}`,
        detail: `icon:${panel.icon}`,
      });
      changed = true;
    }
    if (changed) rec.info.status = this.statusOf(rec);
    return changed;
  }

  /**
   * 运行期问题去重后落进 `issues`。
   *
   * 必须去重：一个每次变化都重渲染的面板 / 一个被 Agent 反复调的动作，
   * 能把 issue 数组撑到几万条（面板会因此卡死）。计数走 `PluginIssue.repeats`。
   */
  private noteIssue(rec: PluginRecord, issue: PluginIssue): void {
    const prev = rec.info.issues.find(
      (i) => i.code === issue.code && i.path === issue.path && i.detail === issue.detail,
    );
    if (prev) {
      prev.repeats = (prev.repeats ?? 1) + 1;
      return;
    }
    rec.info.issues.push(issue);
    rec.info.status = this.statusOf(rec);
  }

  /* ----------------------------------------------------- 挂载 / 卸载 */

  /**
   * 把 `plugins/` 下的全部插件挂到一个工程上。
   *
   * **不抛**：单个文件失败只记在那个 id 上（见 `readPluginFiles` 的注释），
   * 打开工程这条路上不允许出现「一个坏插件毁掉一次打开」。
   */
  async mountFromDirectory(
    dir: FsDirHandle,
    projectKey: string,
    opts: { transient?: boolean } = {},
  ): Promise<void> {
    const res = await readPluginFiles(dir);
    const transient = opts.transient === true;

    for (const f of res.files) {
      const rec = await this.importRecord(f.name, f.bytes, true);
      await this.hold(rec, projectKey, transient);
    }
    for (const f of res.failed) {
      const rec = this.recordFailure(pluginIdFromFileName(f.name), f.name, {
        code: 'read-failed',
        detail: f.detail,
      });
      await this.hold(rec, projectKey, transient);
    }
    for (const name of res.disabled) {
      const rec = this.recordDisabled(pluginIdFromFileName(name), name);
      await this.hold(rec, projectKey, transient);
    }
    if (res.files.length + res.failed.length + res.disabled.length > 0) this.bump();
  }

  /**
   * 记一个持有者。**临时键不激活**：`open:<n>` 那一次挂载只是为了 `open`
   * 钩子能跑（见 `ui/project-actions.ts`），此时工程还没进 store，
   * 插件的 `activate` 拿不到任何可用的 API。
   */
  private async hold(rec: PluginRecord, projectKey: string, transient: boolean): Promise<void> {
    rec.holders.set(projectKey, transient);
    if (!transient) await this.activate(rec, projectKey);
  }

  /**
   * 导入一个插件文件（用户从本地选的）。**只加载，不落盘** ——
   * 落盘由调用方决定（`ui/plugin-actions.ts`），因为「有没有工程目录」
   * 只有 UI 知道，而「先挂到内存里看看它是不是好的」在任何情况下都成立。
   */
  async importBytes(
    fileName: string,
    bytes: Uint8Array,
    projectKey: string | null,
  ): Promise<PluginImportOutcome> {
    // `onDisk: false` —— 此刻磁盘上还没有它。文件名只用来在**加载失败**时
    // 给面板一行可看的 id（那时读不到清单里的 id）。
    const rec = await this.importRecord(fileName, bytes, false);
    if (projectKey) await this.hold(rec, projectKey, false);
    this.bump();
    const ok = rec.info.status === 'ok' || rec.info.status === 'partial';
    return { pluginId: rec.info.id, ok, issues: rec.info.issues };
  }

  /**
   * 告诉宿主「这个插件刚被写进磁盘，叫这个名字」。
   *
   * 调用点在 `ui/plugin-actions.ts::confirmImport`：那里才知道磁盘名
   * （`plugins/<清单 id>.js`，而用户选的文件可能叫别的）。不调这一下的后果
   * 不是「插件不能用」，而是**停用 / 移除找不到文件** —— 见 `fileName` 的注释。
   */
  markPersisted(pluginId: string, fileName: string): void {
    const rec = this.records.get(pluginId);
    if (rec) rec.info.fileName = fileName;
  }

  /**
   * 释放一个工程持有的全部插件；没人再持有时真正卸载。
   *
   * 关闭工程时调用。**不删磁盘上的文件** —— 插件属于工程，关掉工程不等于
   * 卸载插件。
   */
  release(projectKey: string): void {
    let changed = false;
    for (const [id, rec] of [...this.records]) {
      if (!rec.holders.delete(projectKey)) continue;
      changed = true;
      // 先收实例（插件的 dispose 里可能还在读这个工程），再决定要不要整条卸载。
      this.deactivate(rec, projectKey);
      rec.activationFailed.delete(projectKey);
      if (rec.holders.size > 0) continue;
      this.unregister(id);
      this.records.delete(id);
    }
    if (changed) this.bump();
  }

  /**
   * 把一个插件彻底移除：注册表 + 记录 + （有目录时）磁盘上的文件。
   *
   * 顺序是刻意的：**先摘注册表再删文件**。反过来的话，删文件失败会留下
   * 「记录还在、文件没了」的状态 —— 下次打开工程时它要么又冒出来，
   * 要么更糟：记录还在注册表里，而用户以为删掉了。先摘注册表的话，
   * 最坏结果是磁盘上留一个孤儿文件（无害，下次打开会照常加载，用户可再删）。
   */
  async remove(pluginId: string, dir: FsDirHandle | null): Promise<void> {
    const rec = this.records.get(pluginId);
    this.unregister(pluginId);
    this.records.delete(pluginId);
    if (dir) {
      /*
       * 删**所有可能的**名字：记录里那个（外部放进来 / 用户改过名）、
       * `<id>.js` 与 `<id>.js.disabled`（我们自己写的两种形态）。
       * 多试几个名字的代价是一次多余的 NotFound，而漏掉一个的代价是
       * 「点了移除，重开工程它又回来了」—— 后者会被当成「移除坏了」。
       */
      const names = new Set<string>([pluginFileName(pluginId)]);
      if (rec?.info.fileName) names.add(rec.info.fileName);
      for (const n of names) {
        await removePluginFileByName(dir, n).catch(() => {});
        await removePluginFileByName(dir, n + DISABLED_EXT).catch(() => {});
      }
      // 插件自己的状态一起删：它只对这份插件有意义，留着就是孤儿文件。
      await removePluginState(dir, pluginId);
    }
    this.bump();
  }

  /**
   * 停用一个插件（保留文件）。
   *
   * **实现方式是把文件改名成 `<id>.js.disabled`**，而不是在工程 json 里记一份
   * 停用清单。理由：停用是「这个工程用哪些扩展」的一部分，而工程目录里已经
   * 有一个天然的真源 —— 文件在不在。另记一份 json 会立刻带来「两边不一致时
   * 听谁的」的问题，那正是最难查的一类 bug。
   *
   * 代价（面板上要写明）：停用后再打开工程，那一行只剩 id —— 因为**不导入**
   * 它就读不到它的名字。这是刻意的：用户停用插件，本来就不该再执行它的代码。
   */
  async disable(pluginId: string, dir: FsDirHandle | null): Promise<void> {
    const rec = this.records.get(pluginId);
    if (!rec) return;
    // 按**记录里的**磁盘名寻址；没有（内存导入）就退回 `<id>.js` 猜一次。
    const from = rec.info.fileName ?? pluginFileName(pluginId);
    // 先改盘、成功后才改内存；失败时不能留下「界面已停用、文件还是 .js」。
    if (dir && (await this.hasFile(dir, from))) {
      await renamePluginFile(dir, from, from + DISABLED_EXT);
    }
    this.unregister(pluginId);
    rec.info.fileName = from + DISABLED_EXT;
    rec.info.enabled = false;
    rec.info.status = 'disabled';
    this.bump();
  }

  /**
   * 重新启用。
   *
   * 停用期间被改过的文件**不会**被重新导入（我们手上只有当初那份清单）——
   * 想换版本就走「移除 + 重新导入」。理由：重新导入要再执行一次插件代码，
   * 而用户没要求重新加载。
   */
  async enable(pluginId: string, dir: FsDirHandle | null): Promise<void> {
    const rec = this.records.get(pluginId);
    if (!rec || rec.info.enabled) return;
    const current = rec.info.fileName ?? pluginFileName(pluginId) + DISABLED_EXT;
    const target = current.endsWith(DISABLED_EXT) ? current.slice(0, -DISABLED_EXT.length) : current;
    // 同 disable：磁盘先成功，内存后改。
    if (dir && (await this.hasFile(dir, current))) {
      await renamePluginFile(dir, current, target);
    }
    rec.info.fileName = target;
    rec.info.enabled = true;
    rec.info.failure = null;
    rec.info.issues = rec.info.issues.filter(
      (i) => i.code !== 'compile-failed' && i.code !== 'dropped-uniform',
    );
    rec.info.verified = false;
    this.replay(rec);
    // 停用期间实例已经被拆掉了；重新启用后按现有的持有者重来一遍。
    await this.activateHolders(rec);
    this.bump();
  }

  /** 把（已校验的）清单重新灌进注册表。 */
  private replay(rec: PluginRecord): void {
    const id = rec.info.id;
    registerPluginEffects(id, rec.registeredEffects);
    registerPluginGenerators(id, rec.registeredGenerators);
    registerPluginTypoHooks(id, rec.registeredHooks);
    this.scheduleVerify(rec);
    rec.info.status = this.statusOf(rec);
  }

  /**
   * 卸载的唯一入口（install / remove / disable / release / 失败记录都经过它）。
   *
   * 顺序刻意如此：**先让插件自己收尾（实例 dispose）→ 再摘 def 注册表 →
   * 最后丢 program**。反过来会留下「面板还在、def 已经没了」的中间态，
   * 而画面只是某一层静默透传。
   */
  private unregister(pluginId: string): void {
    const rec = this.records.get(pluginId);
    if (rec) {
      for (const key of [...rec.instances.keys()]) this.deactivate(rec, key);
    }
    this.dropPluginPrograms(pluginId);
    unregisterPlugin(pluginId);
    unregisterPluginGenerators(pluginId);
    unregisterPluginTypoHooks(pluginId);
  }

  /**
   * 丢掉这个插件在 `Kit` 里留下的 program。
   *
   * **必须由卸载路径调**，否则同一个 plugin id 重新挂载时命中的是上一版
   * 编出来的 program：`Kit.quad` 只按名字缓存，而插件 def 的名字只由
   * `${pluginId}/${localId}` 决定 —— 换了源码、名字不变，`compileEffect`
   * 直接返回 `ok`，画面却还是旧的（换一个新的 plugin id 才会重编）。
   *
   * 按**前缀**扫而不是按 def 记名单：`prePasses` 的 `:preN`、以及旧版本里
   * 存在而新版本没有的 def 都要一起清掉（留着就是显存泄漏）。前缀用
   * `effectProgramName` 等命名函数加一个以 `/` 结尾的命名空间拼出来 ——
   * 不要把 `fx-${pluginId}` 写死，否则 `foo` 会误伤 `foobar`。
   */
  private dropPluginPrograms(pluginId: string): void {
    const kit = this.kit;
    if (!kit) return;
    const ns = pluginDefId(pluginId, '');
    kit.dropProgramsByPrefix(effectProgramName(ns));
    kit.dropProgramsByPrefix(algoProgramName(ns));
    kit.dropProgramsByPrefix(algoTintProgramName(ns));
  }

  /* --------------------------------------------------------- 内部 */

  /**
   * @param onDisk 这个文件此刻**已经在工程目录里**了吗。
   *   挂载时有（`mountFromDirectory`），用户在文件选择器里挑的没有 ——
   *   后者要等 `confirmImport` 写盘成功之后调 `markPersisted` 才知道磁盘名。
   */
  private async importRecord(fileName: string, bytes: Uint8Array, onDisk: boolean): Promise<PluginRecord> {
    const fallbackId = pluginIdFromFileName(fileName);
    const diskName = onDisk ? fileName : null;
    const sourceKey = sourceFingerprint(bytes);

    /*
     * 同一个 id + **同一份源码**：只挂到新工程上，不重新导入。
     * 两个工程带了同一份插件时走的就是这条路。重新注册虽然结果相同，
     * 但会白白让注册表 revision 增长一次（所有选择器重算一遍），
     * 还会把用户正在用的那份 program 丢掉重编。
     *
     * **源码变了就必须重导**（`plugin_try` 改一版再试、外部编辑插件文件后
     * 重开工程都走这里）。只看 id 的短路会让新源码永远进不来：返回的是旧
     * 记录、旧 def、旧 program，而调用方看到的还是 `status: ok`。
     *
     * 失败记录**重试**：上一次失败可能是「预览还没装配、Kit 还没接上」之外的
     * 偶发原因（比如文件正被写到一半），重开工程时再试一次是划算的。
     */
    const existing = this.records.get(fallbackId);
    if (existing && existing.info.status !== 'failed' && existing.sourceKey === sourceKey) return existing;

    const imported = await importPluginModule(bytes);
    if (!imported.ok) {
      return this.recordFailure(fallbackId, diskName, { code: imported.code, detail: imported.detail });
    }

    const raw = manifestFromModule(imported.mod);
    if (raw === null) {
      return this.recordFailure(fallbackId, diskName, { code: 'not-a-plugin', detail: 'plugin|default' });
    }

    const validated = validateManifest(raw);
    if (!validated.ok) {
      const rec = this.recordFailure(fallbackId, diskName, {
        code: 'invalid-manifest',
        detail: String(validated.issues[0]?.code ?? ''),
      });
      rec.info.issues = validated.issues;
      return rec;
    }

    return await this.install(validated.manifest, diskName, validated.warnings, sourceKey);
  }

  /** 清单合法：注册 + 校验 + 建档。 */
  private async install(
    manifest: PluginManifest,
    fileName: string | null,
    warnings: PluginIssue[],
    sourceKey: number,
  ): Promise<PluginRecord> {
    const id = manifest.id;
    /*
     * 重载 / 重试时继承引用计数：两个工程都挂着它，其中一个重新导入了一版，
     * holders 被清空的话，关掉另一个工程时 `release` 找不到持有者 ——
     * 插件会在还有人用的时候被卸掉（或者反过来，永远不卸载）。
     */
    const holders = new Map(this.records.get(id)?.holders ?? []);
    this.unregister(id);

    const eff = registerPluginEffects(id, manifest.effects);
    const gen = registerPluginGenerators(id, manifest.generators);

    const rec: PluginRecord = {
      info: {
        id,
        name: manifest.name,
        author: manifest.author,
        version: manifest.version,
        license: manifest.license,
        fileName,
        enabled: true,
        status: 'ok',
        effectCount: eff.added.length,
        generatorCount: gen.added.length,
        hookCount: 0,
        three: manifest.three,
        panels: manifest.panels,
        actions: manifest.actions,
        activated: false,
        issues: [
          ...warnings,
          ...eff.issues.map((i) => ({ code: 'bad-def' as const, path: `effects:${i.id}`, detail: i.code })),
          ...gen.issues.map((i) => ({ code: 'bad-def' as const, path: `generators:${i.id}`, detail: i.code })),
        ],
        failure: null,
        verified: false,
      },
      sourceKey,
      registeredEffects: manifest.effects,
      registeredGenerators: manifest.generators,
      registeredHooks: manifest.hooks,
      panels: manifest.panels,
      actions: manifest.actions,
      activate: manifest.activate,
      holders,
      instances: new Map(),
      activationFailed: new Set(),
      iconsChecked: false,
    };
    this.records.set(id, rec);

    // 文档钩子不依赖 GL：挂载时就在合成文档上跑一次，坏钩子直接剔除。
    this.verifyHooks(rec);
    // 着色器校验排进后台队列（有 Kit 的话）；没有就留给 `attachKit` 补做。
    this.scheduleVerify(rec);
    this.checkIcons(rec);
    // 热重载：老实例已经在 `unregister` 里 dispose 了，这里给现有的持有者重建一份。
    await this.activateHolders(rec);
    rec.info.status = this.statusOf(rec);
    return rec;
  }

  private recordFailure(id: string, fileName: string | null, failure: PluginFailure): PluginRecord {
    this.unregister(id);
    const rec = this.record(id, fileName, { enabled: true, failure });
    this.records.set(id, rec);
    return rec;
  }

  private recordDisabled(id: string, fileName: string | null): PluginRecord {
    const rec = this.record(id, fileName, { enabled: false, failure: null });
    this.records.set(id, rec);
    return rec;
  }

  private record(
    id: string,
    fileName: string | null,
    opts: { enabled: boolean; failure: PluginFailure | null },
  ): PluginRecord {
    return {
      info: {
        id,
        name: null,
        author: null,
        version: null,
        license: null,
        fileName,
        enabled: opts.enabled,
        status: opts.failure ? 'failed' : 'disabled',
        effectCount: 0,
        generatorCount: 0,
        hookCount: 0,
        three: [],
        panels: [],
        actions: [],
        activated: false,
        issues: [],
        failure: opts.failure,
        verified: true,
      },
      sourceKey: null,
      registeredEffects: [],
      registeredGenerators: [],
      registeredHooks: [],
      panels: [],
      actions: [],
      activate: null,
      holders: new Map(),
      instances: new Map(),
      activationFailed: new Set(),
      iconsChecked: true,
    };
  }

  /* --------------------------------------------------- 磁盘（薄封装） */

  /**
   * 读一个已安装插件的源码（Agent 的 `plugin_view` / `plugin_edit` 用）。
   *
   * 按**记录里的磁盘名**寻址，不按 `${id}.js` 拼 —— 与停用 / 移除同一条纪律。
   * 返回 null 覆盖三种情况：没有这条记录、没有磁盘名（纯内存导入）、读不到。
   * 读源码**不执行**任何插件代码，所以不需要确认门。
   */
  async readSource(pluginId: string, dir: FsDirHandle | null): Promise<string | null> {
    if (!dir) return null;
    const fileName = this.records.get(pluginId)?.info.fileName;
    if (!fileName) return null;
    try {
      const bytes = await readPluginFileByName(dir, fileName);
      return bytes ? new TextDecoder().decode(bytes) : null;
    } catch {
      return null;
    }
  }

  /** `plugins/` 下有没有这个文件（停用/启用时判断用，避免无谓报错）。 */
  async hasFile(dir: FsDirHandle, fileName: string): Promise<boolean> {
    const pdir = await pluginsDir(dir, false);
    if (!pdir) return false;
    try {
      const items = await pdir.list();
      return items.some((i) => i.name === fileName && i.kind === 'file');
    } catch {
      return false;
    }
  }
}

/** 复导出：UI 侧写盘时要用（避免它再 import 一次 `project/plugins`）。 */
export { writePluginFile };
