/**
 * host.ts — 插件的**运行期宿主**：双层池（全局 + 工程覆盖）、注册投影、编译校验、引用计数与卸载。
 *
 *   `project/plugins.ts`        字节怎么进出插件目录（工程 `plugins/` 或全局目录）
 *   `project/global-plugins.ts` 应用级全局插件目录解析
 *   `plugins/manifest.ts`       一个导出物是不是合法的插件清单
 *   `plugins/loader.ts`         字节 → ES 模块
 *   **`plugins/host.ts`**       把上面接起来，并维护「当前激活工程」的生效视图
 *
 * ## 双层池与冲突投影（v5）
 *
 * - `globalRecords`：应用级全局插件（跨工程复用）。
 * - `projectRecords`：按 `projectKey` 隔离的工程级副本（`open:<n>` 或工程 id）。
 * - 同 id 共存时**工程副本优先**（保证旧工程渲染逐帧稳定）。
 * - 全局渲染注册表（effects / algos / hooks）是进程级单例，因此始终投影
 *   `activeProjectKey` 的生效视图（`projected`）；切标签页时仅对同 id 生效记录
 *   发生变化的插件执行「先按前缀清 Kit program → 摘表 → 重放新记录」。
 *
 * ## 编译校验
 *
 * 校验在后台串行队列里跑（不阻塞工程打开）。需要当场读 `status` 的调用方
 * （如 Agent `plugin_try` / `plugin_install`）必须 `await host.verifyNow(id)`。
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
  readPluginFileInDir,
  readPluginFiles,
  readPluginFilesFromDir,
  removePluginFileByName,
  removePluginFileInDir,
  renamePluginFile,
  renamePluginFileInDir,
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
  PluginExporterDef,
  PluginExportPreflight,
  PluginImporterDef,
  PluginPanelDef,
  PluginPermission,
  PluginRuntime,
} from './api-types';

/** 停用的插件文件后缀。与 `project/plugins.ts` 的 `PLUGIN_DISABLED_EXT` 一致。 */
export const DISABLED_EXT = '.disabled';

export type PluginScope = 'global' | 'project';

export interface PluginFailure {
  code: 'import-failed' | 'timeout' | 'not-a-plugin' | 'invalid-manifest' | 'read-failed';
  detail: string;
}

export type PluginStatus = 'ok' | 'partial' | 'failed' | 'disabled';

export interface PluginGlobalUpdate {
  version: string | null;
  sourceKey: number;
}

export interface LoadedPlugin {
  id: string;
  scope: PluginScope;
  apiVersion: number;
  permissions: PluginPermission[];
  /** 源码指纹（失败/停用为 null）。用于热重载与全局更新比对。 */
  sourceKey: number | null;
  /** 工程副本与全局同 id 版本/指纹不同时给出提示。 */
  globalUpdateAvailable?: PluginGlobalUpdate;
  name: string | null;
  author: string | null;
  version: string | null;
  license: string | null;
  /** 磁盘上的真实文件名（含扩展名）。停用/启用/移除/读源码按它寻址。 */
  fileName: string | null;
  enabled: boolean;
  status: PluginStatus;
  effectCount: number;
  generatorCount: number;
  hookCount: number;
  exporterCount: number;
  importerCount: number;
  three: PluginThreeDef[];
  panels: PluginPanelDef[];
  actions: PluginActionDef[];
  exporters: PluginExporterDef[];
  importers: PluginImporterDef[];
  activated: boolean;
  issues: PluginIssue[];
  failure: PluginFailure | null;
  verified: boolean;
}

interface PluginInstance {
  handle: PluginApiHandle;
  dispose: (() => void) | null;
}

export interface PluginImportOutcome {
  pluginId: string;
  ok: boolean;
  issues: PluginIssue[];
}

export type PluginActionOutcome =
  | { ok: true; value: unknown; truncated: boolean }
  | { ok: false; detail: string };

export type PluginPreflightOutcome =
  | { ok: true; preflight: PluginExportPreflight }
  | { ok: false; detail: string };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface PluginRecord {
  info: LoadedPlugin;
  scope: PluginScope;
  /** 若为工程级记录，记录其所属 projectKey；全局记录为 null。 */
  ownerKey: string | null;
  sourceKey: number | null;
  rawBytes: Uint8Array | null;
  registeredEffects: PluginEffectInput[];
  registeredGenerators: PluginGeneratorInput[];
  registeredHooks: TypoHookDef[];
  panels: PluginPanelDef[];
  actions: PluginActionDef[];
  exporters: PluginExporterDef[];
  importers: PluginImporterDef[];
  activate: PluginActivate | null;
  /** 引用计数：值 = true 表示临时键（`open:<n>`，不激活）。 */
  holders: Map<string, boolean>;
  instances: Map<string, PluginInstance>;
  activationFailed: Set<string>;
  iconsChecked: boolean;
}

function sourceFingerprint(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
}

export class PluginHost {
  private readonly globalRecords = new Map<string, PluginRecord>();
  private readonly projectRecords = new Map<string, Map<string, PluginRecord>>();
  /** 当前已投影进全局渲染注册表（effects/algos/hooks）的记录视图。 */
  private readonly projected = new Map<string, PluginRecord>();
  private activeProjectKey: string | null = null;
  private globalDir: FsDirHandle | null = null;
  /** 已注册过全局插件实例的真实工程键集合（切换或打开时登记）。 */
  private readonly knownProjects = new Map<string, boolean>();

  private kit: Kit | null = null;
  private runtime: PluginRuntime | null = null;
  private listeners = new Set<() => void>();
  private rev = 0;
  private verifyChain: Promise<void> = Promise.resolve();
  private readonly verifyJobs = new WeakMap<PluginRecord, Promise<void>>();

  /* --------------------------------------------------------- 订阅 */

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

  /* --------------------------------------------------------- 池与投影 */

  private projectPool(projectKey: string, create = false): Map<string, PluginRecord> | null {
    let pool = this.projectRecords.get(projectKey);
    if (!pool && create) {
      pool = new Map();
      this.projectRecords.set(projectKey, pool);
    }
    return pool ?? null;
  }

  private effectiveRecord(pluginId: string, projectKey: string | null = this.activeProjectKey): PluginRecord | null {
    if (projectKey !== null) {
      const local = this.projectRecords.get(projectKey)?.get(pluginId);
      if (local) return local;
    } else {
      // 无活跃工程键时（兼容未调 setActiveProject 的单测/早期调用）：优先查唯一工程池。
      for (const pool of this.projectRecords.values()) {
        const local = pool.get(pluginId);
        if (local) return local;
      }
    }
    return this.globalRecords.get(pluginId) ?? null;
  }

  private effectiveMap(projectKey: string | null = this.activeProjectKey): Map<string, PluginRecord> {
    const out = new Map<string, PluginRecord>();
    for (const [id, rec] of this.globalRecords) out.set(id, rec);
    if (projectKey !== null) {
      const pool = this.projectRecords.get(projectKey);
      if (pool) {
        for (const [id, rec] of pool) out.set(id, rec);
      }
    } else {
      for (const pool of this.projectRecords.values()) {
        for (const [id, rec] of pool) out.set(id, rec);
      }
    }
    return out;
  }

  private withUpdateInfo(rec: PluginRecord): LoadedPlugin {
    if (rec.scope === 'project') {
      const globalRec = this.globalRecords.get(rec.info.id);
      if (
        globalRec &&
        globalRec.info.enabled &&
        !globalRec.info.failure &&
        globalRec.sourceKey !== null &&
        rec.sourceKey !== null &&
        globalRec.sourceKey !== rec.sourceKey
      ) {
        return {
          ...rec.info,
          globalUpdateAvailable: {
            version: globalRec.info.version,
            sourceKey: globalRec.sourceKey,
          },
        };
      }
      if (rec.info.globalUpdateAvailable !== undefined) {
        const copy = { ...rec.info };
        delete copy.globalUpdateAvailable;
        return copy;
      }
    }
    return rec.info;
  }

  /**
   * 切换当前激活工程并增量更新全局渲染注册表投影。
   * 仅对同 id 生效记录发生变化（工程覆盖 vs 全局 / 不同工程副本）的插件执行热切。
   */
  setActiveProject(projectKey: string | null): void {
    this.activeProjectKey = projectKey;
    const next = this.effectiveMap(projectKey);
    let changed = false;

    for (const [id, oldRec] of [...this.projected]) {
      const newRec = next.get(id) ?? null;
      if (newRec === oldRec) continue;
      this.unregisterRegistries(id);
      this.projected.delete(id);
      changed = true;
    }

    for (const [id, newRec] of next) {
      if (this.projected.get(id) === newRec) continue;
      this.projectRecord(newRec);
      changed = true;
    }

    if (changed) this.bump();
  }

  /**
   * 在不扰动当前 WebGL 注册表投影（effects / algos / Kit program）的前提下，
   * 临时按指定工程（如 `open:<k>` 临时挂载或后台工程 `save`）切换排版文档钩子，
   * 执行完 `fn` 后立即还原（含抛错路径）。
   */
  withTypoHooksFor<T>(projectKey: string, fn: () => T): T {
    if (projectKey === this.activeProjectKey) return fn();
    const target = this.effectiveMap(projectKey);
    const ids = new Set<string>([...this.projected.keys(), ...target.keys()]);
    const swapped: string[] = [];

    for (const id of ids) {
      const curRec = this.projected.get(id) ?? null;
      const tgtRec = target.get(id) ?? null;
      if (curRec === tgtRec) continue;
      if ((curRec?.registeredHooks.length ?? 0) === 0 && (tgtRec?.registeredHooks.length ?? 0) === 0) {
        continue;
      }
      swapped.push(id);
      if (tgtRec && tgtRec.info.enabled && !tgtRec.info.failure && tgtRec.registeredHooks.length > 0) {
        registerPluginTypoHooks(id, tgtRec.registeredHooks);
      } else {
        unregisterPluginTypoHooks(id);
      }
    }

    try {
      return fn();
    } finally {
      for (const id of swapped) {
        const curRec = this.projected.get(id) ?? null;
        if (curRec && curRec.info.enabled && !curRec.info.failure && curRec.registeredHooks.length > 0) {
          registerPluginTypoHooks(id, curRec.registeredHooks);
        } else {
          unregisterPluginTypoHooks(id);
        }
      }
    }
  }

  /** 仅当 `rec` 就是当前激活工程应生效的记录时，把它投影进全局渲染注册表。 */
  private syncProjectionIfEffective(pluginId: string): void {
    const want = this.effectiveRecord(pluginId, this.activeProjectKey);
    const cur = this.projected.get(pluginId) ?? null;
    if (want === cur) return;
    if (cur) {
      this.unregisterRegistries(pluginId);
      this.projected.delete(pluginId);
    }
    if (want) this.projectRecord(want);
  }

  private projectRecord(rec: PluginRecord): void {
    const id = rec.info.id;
    this.projected.set(id, rec);
    if (!rec.info.enabled || rec.info.failure) return;
    registerPluginEffects(id, rec.registeredEffects);
    registerPluginGenerators(id, rec.registeredGenerators);
    registerPluginTypoHooks(id, rec.registeredHooks);
    this.scheduleVerify(rec);
  }

  /** 只清理全局渲染注册表与 Kit program（不影响实例与持有者）。 */
  private unregisterRegistries(pluginId: string): void {
    this.dropPluginPrograms(pluginId);
    unregisterPlugin(pluginId);
    unregisterPluginGenerators(pluginId);
    unregisterPluginTypoHooks(pluginId);
  }

  private dropRecordInstances(rec: PluginRecord): void {
    for (const key of [...rec.instances.keys()]) this.deactivate(rec, key);
  }

  /* --------------------------------------------------------- 查询 */

  list(projectKey: string | null = this.activeProjectKey): LoadedPlugin[] {
    return [...this.effectiveMap(projectKey).values()]
      .map((r) => this.withUpdateInfo(r))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  listGlobal(): LoadedPlugin[] {
    return [...this.globalRecords.values()]
      .map((r) => r.info)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  listProject(projectKey: string): LoadedPlugin[] {
    const pool = this.projectRecords.get(projectKey);
    if (!pool) return [];
    return [...pool.values()]
      .map((r) => this.withUpdateInfo(r))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get(pluginId: string, projectKey: string | null = this.activeProjectKey): LoadedPlugin | null {
    const rec = this.effectiveRecord(pluginId, projectKey);
    return rec ? this.withUpdateInfo(rec) : null;
  }

  getGlobal(pluginId: string): LoadedPlugin | null {
    return this.globalRecords.get(pluginId)?.info ?? null;
  }

  getActiveProjectKey(): string | null {
    return this.activeProjectKey;
  }

  threeCode(
    pluginId: string,
    name: string,
    projectKey: string | null = this.activeProjectKey,
  ): string | null {
    const info = this.effectiveRecord(pluginId, projectKey)?.info;
    if (!info || !info.enabled) return null;
    return info.three.find((p) => p.name === name)?.code ?? null;
  }

  installedIds(projectKey: string | null = this.activeProjectKey): Set<string> {
    return new Set(this.effectiveMap(projectKey).keys());
  }

  missing(project: Project, projectKey: string | null = this.activeProjectKey): MissingPluginRef[] {
    return findMissingPlugins(project, this.installedIds(projectKey));
  }

  /** 判断某个插件在指定工程下是否正由全局池提供（用于手动保存自动拷贝）。 */
  isServedFromGlobal(pluginId: string, projectKey: string | null = this.activeProjectKey): boolean {
    if (projectKey !== null && this.projectRecords.get(projectKey)?.has(pluginId)) return false;
    const g = this.globalRecords.get(pluginId);
    return Boolean(g && g.info.enabled && !g.info.failure);
  }

  /* --------------------------------------------------------- 校验 */

  attachKit(kit: Kit | null): void {
    const swapped = kit !== null && this.kit !== null && kit !== this.kit;
    this.kit = kit;
    if (!kit) return;
    if (swapped) {
      for (const rec of this.allRecords()) {
        if (rec.info.enabled) rec.info.verified = false;
      }
    }
    let changed = false;
    for (const rec of this.projected.values()) {
      if (rec.info.verified || !rec.info.enabled) continue;
      this.scheduleVerify(rec);
      changed = true;
    }
    if (changed) this.bump();
  }

  private *allRecords(): Iterable<PluginRecord> {
    yield* this.globalRecords.values();
    for (const pool of this.projectRecords.values()) yield* pool.values();
  }

  private scheduleVerify(rec: PluginRecord): void {
    const kit = this.kit;
    if (!kit || rec.info.verified || !rec.info.enabled || rec.info.failure) return;
    if (this.projected.get(rec.info.id) !== rec) return;
    if (this.verifyJobs.has(rec)) return;
    const job = this.verifyChain
      .then(() => this.verify(rec, kit))
      .catch((e) => {
        console.error('[plugins] shader verify failed', e);
      })
      .finally(() => this.verifyJobs.delete(rec));
    this.verifyJobs.set(rec, job);
    this.verifyChain = job;
  }

  async verifyNow(pluginId: string): Promise<void> {
    const rec = this.effectiveRecord(pluginId, this.activeProjectKey);
    if (!rec || !this.kit) return;
    this.scheduleVerify(rec);
    await this.verifyJobs.get(rec);
  }

  private stillCurrent(rec: PluginRecord, kit: Kit): boolean {
    return (
      this.projected.get(rec.info.id) === rec &&
      this.kit === kit &&
      rec.info.enabled &&
      !rec.info.failure
    );
  }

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
    if (this.projected.get(rec.info.id) === rec) {
      registerPluginTypoHooks(rec.info.id, ok);
    }
    rec.registeredHooks = ok;
    rec.info.hookCount = ok.length;
    rec.info.status = this.statusOf(rec);
  }

  private statusOf(rec: PluginRecord): PluginStatus {
    if (!rec.info.enabled) return 'disabled';
    if (rec.info.failure) return 'failed';
    const defs =
      rec.info.effectCount +
      rec.info.generatorCount +
      rec.info.hookCount +
      rec.info.three.length +
      rec.info.panels.length +
      rec.info.actions.length +
      rec.info.exporters.length +
      rec.info.importers.length;
    if (defs === 0 && !rec.activate) return 'failed';
    return rec.info.issues.length > 0 ? 'partial' : 'ok';
  }

  /* --------------------------------------------- 运行期 API（v3/v5） */

  async attachRuntime(runtime: PluginRuntime): Promise<void> {
    this.runtime = runtime;
    let changed = false;
    for (const rec of this.allRecords()) {
      if (this.checkIcons(rec)) changed = true;
      if (await this.activateHolders(rec)) changed = true;
    }
    if (changed) this.bump();
  }

  detachRuntime(): void {
    for (const rec of this.allRecords()) {
      this.dropRecordInstances(rec);
    }
    this.runtime = null;
  }

  apiFor(pluginId: string, projectKey: string): PluginApi | null {
    return this.effectiveRecord(pluginId, projectKey)?.instances.get(projectKey)?.handle.api ?? null;
  }

  async ensureActive(pluginId: string, projectKey: string): Promise<boolean> {
    const rec = this.effectiveRecord(pluginId, projectKey);
    if (!rec) return false;
    if (rec.instances.has(projectKey)) return true;
    if (!rec.holders.has(projectKey)) {
      if (rec.scope === 'global' && this.knownProjects.get(projectKey) === false) {
        rec.holders.set(projectKey, false);
      } else {
        return false;
      }
    }
    const created = await this.activate(rec, projectKey);
    if (created) this.bump();
    return rec.instances.has(projectKey);
  }

  panelsFor(projectKey: string): { pluginId: string; panel: PluginPanelDef }[] {
    const out: { pluginId: string; panel: PluginPanelDef }[] = [];
    for (const rec of this.effectiveMap(projectKey).values()) {
      if (!rec.info.enabled || rec.info.failure) continue;
      if (rec.scope === 'project' && !rec.holders.has(projectKey)) continue;
      for (const panel of rec.panels) out.push({ pluginId: rec.info.id, panel });
    }
    return out.sort((a, b) =>
      `${a.pluginId}/${a.panel.id}` < `${b.pluginId}/${b.panel.id}` ? -1 : 1,
    );
  }

  exportersFor(projectKey: string): { pluginId: string; exporter: PluginExporterDef }[] {
    const out: { pluginId: string; exporter: PluginExporterDef }[] = [];
    for (const rec of this.effectiveMap(projectKey).values()) {
      if (!rec.info.enabled || rec.info.failure) continue;
      if (rec.scope === 'project' && !rec.holders.has(projectKey)) continue;
      for (const exporter of rec.exporters) out.push({ pluginId: rec.info.id, exporter });
    }
    return out.sort((a, b) =>
      `${a.pluginId}/${a.exporter.id}` < `${b.pluginId}/${b.exporter.id}` ? -1 : 1,
    );
  }

  importersFor(projectKey: string): { pluginId: string; importer: PluginImporterDef }[] {
    const out: { pluginId: string; importer: PluginImporterDef }[] = [];
    for (const rec of this.effectiveMap(projectKey).values()) {
      if (!rec.info.enabled || rec.info.failure) continue;
      if (rec.scope === 'project' && !rec.holders.has(projectKey)) continue;
      for (const importer of rec.importers) out.push({ pluginId: rec.info.id, importer });
    }
    return out.sort((a, b) =>
      `${a.pluginId}/${a.importer.id}` < `${b.pluginId}/${b.importer.id}` ? -1 : 1,
    );
  }

  importersMatchingExtension(
    projectKey: string,
    filename: string,
  ): { pluginId: string; importer: PluginImporterDef }[] {
    const ext = extOf(filename);
    if (!ext) return [];
    return this.importersFor(projectKey).filter((item) => item.importer.extensions.includes(ext));
  }

  async invokeAction(
    pluginId: string,
    actionId: string,
    rawArgs: unknown,
    projectKey: string,
    project?: Project | null,
  ): Promise<PluginActionOutcome> {
    const rec = this.effectiveRecord(pluginId, projectKey);
    if (!rec || !rec.info.enabled) return { ok: false, detail: 'not-installed' };
    const def = rec.actions.find((a) => a.id === actionId);
    if (!def) return { ok: false, detail: `unknown-action:${actionId}` };
    await this.ensureActive(pluginId, projectKey);
    const api = this.apiFor(pluginId, projectKey);
    if (!api) return { ok: false, detail: 'not-active' };
    const resolved = resolveActionArgs(def, rawArgs, project);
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

  async runExporterPreflight(
    pluginId: string,
    exporterId: string,
    rawArgs: unknown,
    projectKey: string,
    project?: Project | null,
  ): Promise<PluginPreflightOutcome> {
    const rec = this.effectiveRecord(pluginId, projectKey);
    if (!rec || !rec.info.enabled) return { ok: false, detail: 'not-installed' };
    const def = rec.exporters.find((e) => e.id === exporterId);
    if (!def) return { ok: false, detail: `unknown-exporter:${exporterId}` };
    await this.ensureActive(pluginId, projectKey);
    const api = this.apiFor(pluginId, projectKey);
    if (!api) return { ok: false, detail: 'not-active' };
    const resolved = resolveActionArgs(def, rawArgs, project);
    if (!resolved.ok) return { ok: false, detail: resolved.detail };
    if (!def.preflight) return { ok: true, preflight: { warnings: [] } };
    try {
      const out = await def.preflight(api, resolved.args);
      const warnings = Array.isArray(out?.warnings) ? out.warnings : [];
      return {
        ok: true,
        preflight: {
          warnings,
          ...(typeof out?.estimatedBytes === 'number' ? { estimatedBytes: out.estimatedBytes } : {}),
          ...(typeof out?.estimatedFiles === 'number' ? { estimatedFiles: out.estimatedFiles } : {}),
        },
      };
    } catch (err) {
      const detail = errText(err);
      this.noteIssue(rec, { code: 'exporter-failed', path: `exporters:${exporterId}`, detail });
      this.bump();
      return { ok: false, detail };
    }
  }

  /**
   * 执行导入器。宿主自动包一层 `api.transaction(...)`（与内部显式 savepoint 兼容，
   * 保证任何失败都会精准回滚，不留半截工程）。
   */
  async runImporter(
    pluginId: string,
    importerId: string,
    file: File,
    rawArgs: unknown,
    projectKey: string,
    project?: Project | null,
  ): Promise<PluginActionOutcome> {
    const rec = this.effectiveRecord(pluginId, projectKey);
    if (!rec || !rec.info.enabled) return { ok: false, detail: 'not-installed' };
    const def = rec.importers.find((imp) => imp.id === importerId);
    if (!def) return { ok: false, detail: `unknown-importer:${importerId}` };
    await this.ensureActive(pluginId, projectKey);
    const api = this.apiFor(pluginId, projectKey);
    if (!api) return { ok: false, detail: 'not-active' };
    const resolved = resolveActionArgs(def, rawArgs, project);
    if (!resolved.ok) return { ok: false, detail: resolved.detail };
    try {
      const value = await api.transaction(`import:${pluginId}/${importerId}`, () =>
        def.run(api, file, resolved.args),
      );
      return { ok: true, ...formatActionResult(value) };
    } catch (err) {
      const detail = errText(err);
      this.noteIssue(rec, { code: 'importer-failed', path: `importers:${importerId}`, detail });
      this.bump();
      return { ok: false, detail };
    }
  }

  reportExporterFailure(pluginId: string, exporterId: string, detail: string, projectKey: string | null = this.activeProjectKey): void {
    const rec = this.effectiveRecord(pluginId, projectKey);
    if (!rec) return;
    this.noteIssue(rec, { code: 'exporter-failed', path: `exporters:${exporterId}`, detail });
    this.bump();
  }

  reportPanelFailure(pluginId: string, panelId: string, detail: string, projectKey: string | null = this.activeProjectKey): void {
    const rec = this.effectiveRecord(pluginId, projectKey);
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

  private isRecordLive(rec: PluginRecord): boolean {
    if (rec.scope === 'global') return this.globalRecords.get(rec.info.id) === rec;
    if (rec.ownerKey === null) return false;
    return this.projectRecords.get(rec.ownerKey)?.get(rec.info.id) === rec;
  }

  private async activate(rec: PluginRecord, projectKey: string): Promise<boolean> {
    if (rec.instances.has(projectKey) || rec.activationFailed.has(projectKey)) return false;
    if (!rec.info.enabled || rec.info.failure) return false;
    const runtime = this.runtime;
    if (!runtime) return false;
    const handle = await runtime.createApi(rec.info.id, projectKey, {
      apiVersion: rec.info.apiVersion,
      permissions: rec.info.permissions,
    });
    if (!handle) return false;
    if (!this.isRecordLive(rec)) {
      try {
        handle.dispose();
      } catch {
        /* 卸载路径不抛 */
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
        /* 卸载路径不抛 */
      }
      this.noteIssue(rec, { code: 'activate-failed', path: 'activate', detail: errText(err) });
      return true;
    }

    rec.instances.set(projectKey, { handle, dispose });
    rec.info.activated = true;
    rec.info.status = this.statusOf(rec);
    return true;
  }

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
      /* 卸载路径不抛 */
    }
    rec.info.activated = rec.instances.size > 0;
    rec.info.status = this.statusOf(rec);
    return true;
  }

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

  /** 挂接应用级全局插件目录。 */
  async mountGlobalFromDir(dir: FsDirHandle | null): Promise<void> {
    this.globalDir = dir;
    if (!dir) return;
    const res = await readPluginFilesFromDir(dir);
    for (const f of res.files) {
      const rec = await this.importRecord(f.name, f.bytes, true, 'global', null);
      for (const [pkey, transient] of this.knownProjects) {
        if (this.projectRecords.get(pkey)?.has(rec.info.id)) continue;
        await this.hold(rec, pkey, transient);
      }
      this.syncProjectionIfEffective(rec.info.id);
    }
    for (const f of res.failed) {
      const rec = this.recordFailure(pluginIdFromFileName(f.name), f.name, {
        code: 'read-failed',
        detail: f.detail,
      }, 'global', null);
      this.syncProjectionIfEffective(rec.info.id);
    }
    for (const name of res.disabled) {
      const rec = this.recordDisabled(pluginIdFromFileName(name), name, 'global', null);
      this.syncProjectionIfEffective(rec.info.id);
    }
    if (res.files.length + res.failed.length + res.disabled.length > 0) this.bump();
  }

  /** 为一个打开的工程登记全局插件持有（跳过被工程副本遮蔽的插件）。 */
  async bindGlobalToProject(projectKey: string, opts: { transient?: boolean } = {}): Promise<void> {
    const transient = opts.transient === true;
    this.knownProjects.set(projectKey, transient);
    for (const rec of this.globalRecords.values()) {
      if (this.projectRecords.get(projectKey)?.has(rec.info.id)) continue;
      await this.hold(rec, projectKey, transient);
    }
    if (!transient && this.activeProjectKey === null) this.setActiveProject(projectKey);
  }

  async mountFromDirectory(
    dir: FsDirHandle,
    projectKey: string,
    opts: { transient?: boolean } = {},
  ): Promise<void> {
    const res = await readPluginFiles(dir);
    const transient = opts.transient === true;
    this.knownProjects.set(projectKey, transient);
    if (!transient && this.activeProjectKey === null) this.activeProjectKey = projectKey;

    for (const f of res.files) {
      const rec = await this.importRecord(f.name, f.bytes, true, 'project', projectKey);
      // 若全局同 id 曾被此工程持有，工程副本覆盖后立即拆除全局实例。
      const globalRec = this.globalRecords.get(rec.info.id);
      if (globalRec) {
        globalRec.holders.delete(projectKey);
        this.deactivate(globalRec, projectKey);
      }
      await this.hold(rec, projectKey, transient);
      if (this.activeProjectKey === projectKey) {
        this.syncProjectionIfEffective(rec.info.id);
      }
    }
    for (const f of res.failed) {
      const rec = this.recordFailure(pluginIdFromFileName(f.name), f.name, {
        code: 'read-failed',
        detail: f.detail,
      }, 'project', projectKey);
      await this.hold(rec, projectKey, transient);
      if (this.activeProjectKey === projectKey) {
        this.syncProjectionIfEffective(rec.info.id);
      }
    }
    for (const name of res.disabled) {
      const rec = this.recordDisabled(pluginIdFromFileName(name), name, 'project', projectKey);
      await this.hold(rec, projectKey, transient);
      if (this.activeProjectKey === projectKey) {
        this.syncProjectionIfEffective(rec.info.id);
      }
    }
    await this.bindGlobalToProject(projectKey, { transient });
    if (res.files.length + res.failed.length + res.disabled.length > 0) this.bump();
  }

  private async hold(rec: PluginRecord, projectKey: string, transient: boolean): Promise<void> {
    rec.holders.set(projectKey, transient);
    if (!transient) await this.activate(rec, projectKey);
  }

  /** 导入工程级插件（若传入 `persist`，在清单校验通过后、进入池与可见列表前先完成落盘）。 */
  async importBytes(
    fileName: string,
    bytes: Uint8Array,
    projectKey: string | null,
    persist?: (pluginId: string) => Promise<string | null>,
  ): Promise<PluginImportOutcome> {
    const owner = projectKey ?? this.activeProjectKey ?? '__memory__';
    if (this.activeProjectKey === null) this.activeProjectKey = owner;
    const rec = await this.importRecord(fileName, bytes, false, 'project', owner, persist);
    const globalRec = this.globalRecords.get(rec.info.id);
    if (globalRec && projectKey) {
      globalRec.holders.delete(projectKey);
      this.deactivate(globalRec, projectKey);
    }
    if (projectKey) {
      this.knownProjects.set(projectKey, false);
      await this.hold(rec, projectKey, false);
    }
    this.syncProjectionIfEffective(rec.info.id);
    this.bump();
    const ok = rec.info.status === 'ok' || rec.info.status === 'partial';
    return { pluginId: rec.info.id, ok, issues: rec.info.issues };
  }

  /** 导入全局插件（若传入 `persist`，在清单校验通过后、进入池与可见列表前先完成落盘）。 */
  async importGlobalBytes(
    fileName: string,
    bytes: Uint8Array,
    persist?: (pluginId: string) => Promise<string | null>,
  ): Promise<PluginImportOutcome> {
    const rec = await this.importRecord(fileName, bytes, false, 'global', null, persist);
    for (const [pkey, transient] of this.knownProjects) {
      if (this.projectRecords.get(pkey)?.has(rec.info.id)) continue;
      await this.hold(rec, pkey, transient);
    }
    this.syncProjectionIfEffective(rec.info.id);
    this.bump();
    const ok = rec.info.status === 'ok' || rec.info.status === 'partial';
    return { pluginId: rec.info.id, ok, issues: rec.info.issues };
  }

  markPersisted(
    pluginId: string,
    fileName: string,
    scope: PluginScope = 'project',
    projectKey: string | null = this.activeProjectKey,
  ): void {
    const rec =
      scope === 'global'
        ? this.globalRecords.get(pluginId)
        : (projectKey !== null ? this.projectRecords.get(projectKey)?.get(pluginId) : null) ??
          this.effectiveRecord(pluginId, projectKey);
    if (rec) rec.info.fileName = fileName;
  }

  release(projectKey: string): void {
    let changed = false;
    this.knownProjects.delete(projectKey);

    for (const rec of this.globalRecords.values()) {
      if (!rec.holders.delete(projectKey)) continue;
      changed = true;
      this.deactivate(rec, projectKey);
      rec.activationFailed.delete(projectKey);
    }

    const pool = this.projectRecords.get(projectKey);
    if (pool) {
      this.projectRecords.delete(projectKey);
      for (const [id, rec] of pool) {
        changed = true;
        this.dropRecordInstances(rec);
        if (this.projected.get(id) === rec) {
          this.unregisterRegistries(id);
          this.projected.delete(id);
        }
      }
    }

    if (this.activeProjectKey === projectKey) {
      this.activeProjectKey = null;
    } else if (this.activeProjectKey !== null) {
      this.setActiveProject(this.activeProjectKey);
    }
    if (changed) this.bump();
  }

  /** 移除插件（默认针对当前工程生效作用域；显式传 `scope` 可精确操作全局或工程副本）。 */
  async remove(pluginId: string, dir: FsDirHandle | null, scope?: PluginScope): Promise<void> {
    const targetScope: PluginScope =
      scope ??
      (this.activeProjectKey !== null && this.projectRecords.get(this.activeProjectKey)?.has(pluginId)
        ? 'project'
        : this.globalRecords.has(pluginId)
          ? 'global'
          : 'project');

    if (targetScope === 'global') {
      await this.removeGlobal(pluginId, dir ?? this.globalDir);
      return;
    }

    const owner = this.activeProjectKey;
    const pool = owner !== null ? this.projectRecords.get(owner) : null;
    const rec = pool?.get(pluginId) ?? this.effectiveRecord(pluginId, owner);
    if (pool) pool.delete(pluginId);
    if (rec) this.dropRecordInstances(rec);
    if (rec && this.projected.get(pluginId) === rec) {
      this.unregisterRegistries(pluginId);
      this.projected.delete(pluginId);
    }
    if (dir) {
      const names = new Set<string>([pluginFileName(pluginId)]);
      if (rec?.info.fileName) names.add(rec.info.fileName);
      for (const n of names) {
        await removePluginFileByName(dir, n).catch(() => {});
        await removePluginFileByName(dir, n + DISABLED_EXT).catch(() => {});
      }
      await removePluginState(dir, pluginId);
    }
    // 删掉工程副本后，若全局存在同 id 插件，自动切回全局版本。
    const globalRec = this.globalRecords.get(pluginId);
    if (globalRec && owner !== null && this.knownProjects.has(owner)) {
      await this.hold(globalRec, owner, this.knownProjects.get(owner) === true);
    }
    this.syncProjectionIfEffective(pluginId);
    this.bump();
  }

  async removeGlobal(pluginId: string, gdir: FsDirHandle | null = this.globalDir): Promise<void> {
    const rec = this.globalRecords.get(pluginId);
    this.globalRecords.delete(pluginId);
    if (rec) this.dropRecordInstances(rec);
    if (rec && this.projected.get(pluginId) === rec) {
      this.unregisterRegistries(pluginId);
      this.projected.delete(pluginId);
    }
    if (gdir) {
      const names = new Set<string>([pluginFileName(pluginId)]);
      if (rec?.info.fileName) names.add(rec.info.fileName);
      for (const n of names) {
        await removePluginFileInDir(gdir, n).catch(() => {});
        await removePluginFileInDir(gdir, n + DISABLED_EXT).catch(() => {});
      }
    }
    this.syncProjectionIfEffective(pluginId);
    this.bump();
  }

  async disable(pluginId: string, dir: FsDirHandle | null, scope?: PluginScope): Promise<void> {
    const targetScope: PluginScope =
      scope ??
      (this.activeProjectKey !== null && this.projectRecords.get(this.activeProjectKey)?.has(pluginId)
        ? 'project'
        : this.globalRecords.has(pluginId)
          ? 'global'
          : 'project');
    if (targetScope === 'global') {
      await this.disableGlobal(pluginId, dir ?? this.globalDir);
      return;
    }
    const rec = this.effectiveRecord(pluginId, this.activeProjectKey);
    if (!rec) return;
    const from = rec.info.fileName ?? pluginFileName(pluginId);
    if (dir && (await this.hasFile(dir, from))) {
      await renamePluginFile(dir, from, from + DISABLED_EXT);
    }
    this.dropRecordInstances(rec);
    if (this.projected.get(pluginId) === rec) {
      this.unregisterRegistries(pluginId);
    }
    rec.info.fileName = from + DISABLED_EXT;
    rec.info.enabled = false;
    rec.info.status = 'disabled';
    this.bump();
  }

  async disableGlobal(pluginId: string, gdir: FsDirHandle | null = this.globalDir): Promise<void> {
    const rec = this.globalRecords.get(pluginId);
    if (!rec) return;
    const from = rec.info.fileName ?? pluginFileName(pluginId);
    if (gdir && (await this.hasFileInDir(gdir, from))) {
      await renamePluginFileInDir(gdir, from, from + DISABLED_EXT);
    }
    this.dropRecordInstances(rec);
    if (this.projected.get(pluginId) === rec) {
      this.unregisterRegistries(pluginId);
    }
    rec.info.fileName = from + DISABLED_EXT;
    rec.info.enabled = false;
    rec.info.status = 'disabled';
    this.bump();
  }

  async enable(pluginId: string, dir: FsDirHandle | null, scope?: PluginScope): Promise<void> {
    const targetScope: PluginScope =
      scope ??
      (this.activeProjectKey !== null && this.projectRecords.get(this.activeProjectKey)?.has(pluginId)
        ? 'project'
        : this.globalRecords.has(pluginId)
          ? 'global'
          : 'project');
    if (targetScope === 'global') {
      await this.enableGlobal(pluginId, dir ?? this.globalDir);
      return;
    }
    const rec = this.effectiveRecord(pluginId, this.activeProjectKey);
    if (!rec || rec.info.enabled) return;
    const current = rec.info.fileName ?? pluginFileName(pluginId) + DISABLED_EXT;
    const target = current.endsWith(DISABLED_EXT) ? current.slice(0, -DISABLED_EXT.length) : current;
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
    if (this.projected.get(pluginId) === rec) {
      this.projectRecord(rec);
    } else {
      this.syncProjectionIfEffective(pluginId);
    }
    rec.info.status = this.statusOf(rec);
    await this.activateHolders(rec);
    this.bump();
  }

  async enableGlobal(pluginId: string, gdir: FsDirHandle | null = this.globalDir): Promise<void> {
    const rec = this.globalRecords.get(pluginId);
    if (!rec || rec.info.enabled) return;
    const current = rec.info.fileName ?? pluginFileName(pluginId) + DISABLED_EXT;
    const target = current.endsWith(DISABLED_EXT) ? current.slice(0, -DISABLED_EXT.length) : current;
    if (gdir && (await this.hasFileInDir(gdir, current))) {
      await renamePluginFileInDir(gdir, current, target);
    }
    rec.info.fileName = target;
    rec.info.enabled = true;
    rec.info.failure = null;
    rec.info.issues = rec.info.issues.filter(
      (i) => i.code !== 'compile-failed' && i.code !== 'dropped-uniform',
    );
    rec.info.verified = false;
    if (this.projected.get(pluginId) === rec) {
      this.projectRecord(rec);
    } else {
      this.syncProjectionIfEffective(pluginId);
    }
    rec.info.status = this.statusOf(rec);
    await this.activateHolders(rec);
    this.bump();
  }

  /** 读取全局插件原始字节（供自动拷贝与手动同步到本工程）。 */
  async readGlobalBytes(pluginId: string): Promise<Uint8Array | null> {
    const rec = this.globalRecords.get(pluginId);
    if (!rec) return null;
    if (rec.rawBytes) return rec.rawBytes;
    if (!this.globalDir || !rec.info.fileName) return null;
    try {
      return await readPluginFileInDir(this.globalDir, rec.info.fileName);
    } catch {
      return null;
    }
  }

  /**
   * 将指定工程中已加载的插件拷贝挂入另一个工程键（供「新建空白工程并导入」沿用工程级导入器与重连面板）。
   * 若目标工程已有同名可用记录（含全局池）则直接返回 `true`。
   */
  async cloneProjectPluginTo(
    pluginId: string,
    fromProjectKey: string,
    toProjectKey: string,
  ): Promise<boolean> {
    const existing = this.effectiveRecord(pluginId, toProjectKey);
    if (existing && existing.info.enabled && !existing.info.failure) return true;
    const fromRec = this.effectiveRecord(pluginId, fromProjectKey);
    if (!fromRec || !fromRec.rawBytes) return false;
    const out = await this.importBytes(
      fromRec.info.fileName ?? pluginFileName(pluginId),
      fromRec.rawBytes,
      toProjectKey,
    );
    return out.ok;
  }

  /** 将全局插件显式同步（拷贝并重载）到指定工程目录。 */
  async syncGlobalToProject(
    pluginId: string,
    projectKey: string,
    projectDir: FsDirHandle | null,
  ): Promise<boolean> {
    const bytes = await this.readGlobalBytes(pluginId);
    if (!bytes) return false;
    const fileName = pluginFileName(pluginId);
    if (projectDir) {
      await writePluginFile(projectDir, pluginId, bytes);
    }
    const rec = await this.importRecord(fileName, bytes, Boolean(projectDir), 'project', projectKey);
    const globalRec = this.globalRecords.get(pluginId);
    if (globalRec) {
      globalRec.holders.delete(projectKey);
      this.deactivate(globalRec, projectKey);
    }
    await this.hold(rec, projectKey, false);
    this.syncProjectionIfEffective(pluginId);
    this.bump();
    return rec.info.status === 'ok' || rec.info.status === 'partial';
  }

  private dropPluginPrograms(pluginId: string): void {
    const kit = this.kit;
    if (!kit) return;
    const ns = pluginDefId(pluginId, '');
    kit.dropProgramsByPrefix(effectProgramName(ns));
    kit.dropProgramsByPrefix(algoProgramName(ns));
    kit.dropProgramsByPrefix(algoTintProgramName(ns));
  }

  /* --------------------------------------------------------- 内部 */

  private async importRecord(
    fileName: string,
    bytes: Uint8Array,
    onDisk: boolean,
    scope: PluginScope,
    ownerKey: string | null,
    persist?: (pluginId: string) => Promise<string | null>,
  ): Promise<PluginRecord> {
    const fallbackId = pluginIdFromFileName(fileName);
    const diskName = onDisk ? fileName : null;
    const sourceKey = sourceFingerprint(bytes);

    const pool = scope === 'global' ? this.globalRecords : this.projectPool(ownerKey!, true)!;
    const existing = pool.get(fallbackId);
    if (
      existing &&
      existing.info.status !== 'failed' &&
      existing.sourceKey === sourceKey &&
      (!persist || existing.info.fileName !== null)
    ) {
      return existing;
    }

    const imported = await importPluginModule(bytes);
    if (!imported.ok) {
      return this.recordFailure(
        fallbackId,
        diskName,
        { code: imported.code, detail: imported.detail },
        scope,
        ownerKey,
      );
    }

    const raw = manifestFromModule(imported.mod);
    if (raw === null) {
      return this.recordFailure(
        fallbackId,
        diskName,
        { code: 'not-a-plugin', detail: 'plugin|default' },
        scope,
        ownerKey,
      );
    }

    const validated = validateManifest(raw);
    if (!validated.ok) {
      const rec = this.recordFailure(
        fallbackId,
        diskName,
        { code: 'invalid-manifest', detail: String(validated.issues[0]?.code ?? '') },
        scope,
        ownerKey,
      );
      rec.info.issues = validated.issues;
      return rec;
    }

    const finalDiskName = persist ? await persist(validated.manifest.id) : diskName;
    return await this.install(
      validated.manifest,
      finalDiskName,
      validated.warnings,
      sourceKey,
      bytes,
      scope,
      ownerKey,
    );
  }

  private async install(
    manifest: PluginManifest,
    fileName: string | null,
    warnings: PluginIssue[],
    sourceKey: number,
    bytes: Uint8Array,
    scope: PluginScope,
    ownerKey: string | null,
  ): Promise<PluginRecord> {
    const id = manifest.id;
    const pool = scope === 'global' ? this.globalRecords : this.projectPool(ownerKey!, true)!;
    const old = pool.get(id);
    const holders = new Map(old?.holders ?? []);
    if (old) {
      this.dropRecordInstances(old);
      if (this.projected.get(id) === old) {
        this.unregisterRegistries(id);
        this.projected.delete(id);
      }
    }

    const rec: PluginRecord = {
      info: {
        id,
        scope,
        apiVersion: manifest.apiVersion,
        permissions: manifest.permissions,
        sourceKey,
        name: manifest.name,
        author: manifest.author,
        version: manifest.version,
        license: manifest.license,
        fileName,
        enabled: true,
        status: 'ok',
        effectCount: manifest.effects.length,
        generatorCount: manifest.generators.length,
        hookCount: 0,
        exporterCount: manifest.exporters.length,
        importerCount: manifest.importers.length,
        three: manifest.three,
        panels: manifest.panels,
        actions: manifest.actions,
        exporters: manifest.exporters,
        importers: manifest.importers,
        activated: false,
        issues: [...warnings],
        failure: null,
        verified: false,
      },
      scope,
      ownerKey,
      sourceKey,
      rawBytes: bytes.slice(),
      registeredEffects: manifest.effects,
      registeredGenerators: manifest.generators,
      registeredHooks: manifest.hooks,
      panels: manifest.panels,
      actions: manifest.actions,
      exporters: manifest.exporters,
      importers: manifest.importers,
      activate: manifest.activate,
      holders,
      instances: new Map(),
      activationFailed: new Set(),
      iconsChecked: false,
    };
    pool.set(id, rec);

    const isEffective = this.effectiveRecord(id, this.activeProjectKey) === rec;
    if (isEffective) {
      this.projected.set(id, rec);
      const eff = registerPluginEffects(id, manifest.effects);
      const gen = registerPluginGenerators(id, manifest.generators);
      rec.info.effectCount = eff.added.length;
      rec.info.generatorCount = gen.added.length;
      rec.info.issues.push(
        ...eff.issues.map((i) => ({ code: 'bad-def' as const, path: `effects:${i.id}`, detail: i.code })),
        ...gen.issues.map((i) => ({ code: 'bad-def' as const, path: `generators:${i.id}`, detail: i.code })),
      );
    }

    this.verifyHooks(rec);
    if (isEffective) this.scheduleVerify(rec);
    this.checkIcons(rec);
    await this.activateHolders(rec);
    rec.info.status = this.statusOf(rec);
    return rec;
  }

  private recordFailure(
    id: string,
    fileName: string | null,
    failure: PluginFailure,
    scope: PluginScope,
    ownerKey: string | null,
  ): PluginRecord {
    const pool = scope === 'global' ? this.globalRecords : this.projectPool(ownerKey!, true)!;
    const old = pool.get(id);
    if (old) {
      this.dropRecordInstances(old);
      if (this.projected.get(id) === old) {
        this.unregisterRegistries(id);
        this.projected.delete(id);
      }
    }
    const rec = this.record(id, fileName, { enabled: true, failure }, scope, ownerKey);
    pool.set(id, rec);
    return rec;
  }

  private recordDisabled(
    id: string,
    fileName: string | null,
    scope: PluginScope,
    ownerKey: string | null,
  ): PluginRecord {
    const pool = scope === 'global' ? this.globalRecords : this.projectPool(ownerKey!, true)!;
    const rec = this.record(id, fileName, { enabled: false, failure: null }, scope, ownerKey);
    pool.set(id, rec);
    return rec;
  }

  private record(
    id: string,
    fileName: string | null,
    opts: { enabled: boolean; failure: PluginFailure | null },
    scope: PluginScope,
    ownerKey: string | null,
  ): PluginRecord {
    return {
      info: {
        id,
        scope,
        apiVersion: 1,
        permissions: [],
        sourceKey: null,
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
        exporterCount: 0,
        importerCount: 0,
        three: [],
        panels: [],
        actions: [],
        exporters: [],
        importers: [],
        activated: false,
        issues: [],
        failure: opts.failure,
        verified: true,
      },
      scope,
      ownerKey,
      sourceKey: null,
      rawBytes: null,
      registeredEffects: [],
      registeredGenerators: [],
      registeredHooks: [],
      panels: [],
      actions: [],
      exporters: [],
      importers: [],
      activate: null,
      holders: new Map(),
      instances: new Map(),
      activationFailed: new Set(),
      iconsChecked: true,
    };
  }

  /* --------------------------------------------------- 磁盘（薄封装） */

  async readSource(pluginId: string, dir: FsDirHandle | null, scope?: PluginScope): Promise<string | null> {
    if (scope === 'global') {
      const bytes = await this.readGlobalBytes(pluginId);
      return bytes ? new TextDecoder().decode(bytes) : null;
    }
    const localRec =
      this.activeProjectKey !== null ? this.projectRecords.get(this.activeProjectKey)?.get(pluginId) : null;
    if (localRec && dir && localRec.info.fileName) {
      try {
        const bytes = await readPluginFileByName(dir, localRec.info.fileName);
        return bytes ? new TextDecoder().decode(bytes) : null;
      } catch {
        return null;
      }
    }
    const eff = this.effectiveRecord(pluginId, this.activeProjectKey);
    if (!eff) return null;
    if (eff.scope === 'global') {
      const bytes = await this.readGlobalBytes(pluginId);
      return bytes ? new TextDecoder().decode(bytes) : null;
    }
    if (!dir || !eff.info.fileName) return null;
    try {
      const bytes = await readPluginFileByName(dir, eff.info.fileName);
      return bytes ? new TextDecoder().decode(bytes) : null;
    } catch {
      return null;
    }
  }

  async hasFileInDir(pdir: FsDirHandle, fileName: string): Promise<boolean> {
    try {
      const items = await pdir.list();
      return items.some((i) => i.name === fileName && i.kind === 'file');
    } catch {
      return false;
    }
  }

  async hasFile(dir: FsDirHandle, fileName: string): Promise<boolean> {
    const pdir = await pluginsDir(dir, false);
    if (!pdir) return false;
    return this.hasFileInDir(pdir, fileName);
  }
}

export { writePluginFile };
