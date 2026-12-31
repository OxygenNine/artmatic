/**
 * ui/agent/model-catalog.svelte.ts — 上游 `/models` 探测 + models.dev 目录的**运行时外壳**。
 *
 * 优先级（从高到低）：
 *   1. 当前 `(providerId, baseUrl, protocol, endpointMode)` 的上游 `/models` 探测结果（**不截断**，缓存 6h）
 *   2. models.dev 在线目录 + 注册表静态预设（合并并封顶 16 条，缓存 24h）
 *   3. 注册表静态预设（离线兜底）
 */

import {
  probeCacheKey,
  probeProviderModels,
  providerOf,
  resolveProviderDef,
  type LlmConfig,
  type ProviderDef,
} from '../../agent/llm/index';
import {
  MODELS_DEV_URL,
  mergeModelPresets,
  parseModelsDev,
} from '../../agent/llm/providers/models-dev';

const CACHE_KEY = 'artmatic.modelsdev';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT = 20_000;

const PROBED_CACHE_KEY = 'artmatic.probedModels';
const PROBED_TTL = 6 * 60 * 60 * 1000;
const PROBED_MAX_ENTRIES = 32;
const PROBE_TIMEOUT = 15_000;

interface CacheShape {
  at: number;
  providers: Record<string, string[]>;
}

interface ProbedEntry {
  at: number;
  models: string[];
}

export interface ProbeStatus {
  source: 'upstream' | 'catalog' | 'static';
  busy: boolean;
  error: string | null;
  count: number;
  updatedAt: number | null;
}

function readCache(): CacheShape | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { at, providers } = parsed as Partial<CacheShape>;
    if (typeof at !== 'number' || typeof providers !== 'object' || providers === null) return null;
    const clean: Record<string, string[]> = {};
    for (const [id, list] of Object.entries(providers)) {
      if (!Array.isArray(list)) continue;
      const ids = list.filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (ids.length) clean[id] = ids;
    }
    return Object.keys(clean).length ? { at, providers: clean } : null;
  } catch {
    return null;
  }
}

function readProbedCache(): Record<string, ProbedEntry> {
  try {
    const raw = localStorage.getItem(PROBED_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const clean: Record<string, ProbedEntry> = {};
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { at, models } = entry as Partial<ProbedEntry>;
      if (typeof at !== 'number' || !Array.isArray(models)) continue;
      const ids = models.filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (ids.length) clean[key] = { at, models: ids };
    }
    return clean;
  } catch {
    return {};
  }
}

function canProbe(config: LlmConfig): boolean {
  if (!config.baseUrl.trim()) return false;
  try {
    const def = resolveProviderDef(providerOf(config.providerId), config);
    if (config.apiKey.trim()) return true;
    return def.keyOptional === true && Boolean(config.fields?.upstreamApiKey?.trim());
  } catch {
    return false;
  }
}

class ModelCatalog {
  /** models.dev 目录给的 id，按 provider 分桶。 */
  live = $state<Record<string, readonly string[]>>({});
  /** 上游 `/models` 探测到的 id，按 `probeCacheKey` 分桶。 */
  probed = $state<Record<string, ProbedEntry>>({});
  /** 每个探测键的运行态与最近错误。 */
  probeState = $state<Record<string, { busy: boolean; error: string | null }>>({});

  private loadedAt = 0;
  private inflight: Promise<void> | null = null;
  private probeInflight = new Map<string, Promise<string[]>>();

  constructor() {
    const cached = readCache();
    if (cached) {
      this.live = cached.providers;
      this.loadedAt = cached.at;
    }
    this.probed = readProbedCache();
  }

  /** 某一家下拉里该显示的模型串：上游探测 > models.dev 合并 > 静态预设。 */
  presetsFor(def: ProviderDef, config?: LlmConfig): readonly string[] {
    if (config) {
      const hit = this.probed[probeCacheKey(config)];
      if (hit?.models.length) return hit.models;
    }
    const live = this.live[def.id];
    return live?.length ? mergeModelPresets(def.models, live) : def.models;
  }

  probeStatusFor(def: ProviderDef, config: LlmConfig): ProbeStatus {
    const key = probeCacheKey(config);
    const hit = this.probed[key];
    const st = this.probeState[key];
    if (hit?.models.length) {
      return {
        source: 'upstream',
        busy: st?.busy ?? false,
        error: st?.error ?? null,
        count: hit.models.length,
        updatedAt: hit.at,
      };
    }
    const live = this.live[def.id];
    if (live?.length) {
      return {
        source: 'catalog',
        busy: st?.busy ?? false,
        error: st?.error ?? null,
        count: mergeModelPresets(def.models, live).length,
        updatedAt: this.loadedAt || null,
      };
    }
    return {
      source: 'static',
      busy: st?.busy ?? false,
      error: st?.error ?? null,
      count: def.models.length,
      updatedAt: null,
    };
  }

  /** 探测当前配置的上游 `/models`；非 `force` 且缓存新鲜时直接返回。 */
  probe(config: LlmConfig, opts: { force?: boolean } = {}): Promise<string[]> {
    const force = opts.force === true;
    const key = probeCacheKey(config);
    const inflight = this.probeInflight.get(key);
    if (inflight) return inflight;

    if (!canProbe(config)) {
      if (force) {
        this.probeState = {
          ...this.probeState,
          [key]: { busy: false, error: !config.baseUrl.trim() ? 'no-base-url' : 'no-key' },
        };
      }
      return Promise.resolve(this.probed[key]?.models ?? []);
    }

    const existing = this.probed[key];
    if (!force && existing && Date.now() - existing.at < PROBED_TTL) {
      return Promise.resolve(existing.models);
    }

    const snapshot: LlmConfig = {
      ...config,
      ...(config.fields ? { fields: { ...config.fields } } : {}),
    };
    this.probeState = { ...this.probeState, [key]: { busy: true, error: null } };

    const task = this.runProbe(key, snapshot).finally(() => {
      this.probeInflight.delete(key);
    });
    this.probeInflight.set(key, task);
    return task;
  }

  private async runProbe(key: string, config: LlmConfig): Promise<string[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
    try {
      const models = await probeProviderModels(config, controller.signal);
      if (!models.length) {
        this.probeState = {
          ...this.probeState,
          [key]: { busy: false, error: 'empty' },
        };
        return this.probed[key]?.models ?? [];
      }
      const next = { ...this.probed, [key]: { at: Date.now(), models } };
      this.probed = this.pruneProbed(next);
      this.persistProbed(this.probed);
      this.probeState = { ...this.probeState, [key]: { busy: false, error: null } };
      return models;
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 160);
      this.probeState = { ...this.probeState, [key]: { busy: false, error: msg } };
      return this.probed[key]?.models ?? [];
    } finally {
      clearTimeout(timer);
    }
  }

  private pruneProbed(map: Record<string, ProbedEntry>): Record<string, ProbedEntry> {
    const entries = Object.entries(map);
    if (entries.length <= PROBED_MAX_ENTRIES) return map;
    entries.sort((a, b) => b[1].at - a[1].at);
    return Object.fromEntries(entries.slice(0, PROBED_MAX_ENTRIES));
  }

  private persistProbed(map: Record<string, ProbedEntry>): void {
    try {
      localStorage.setItem(PROBED_CACHE_KEY, JSON.stringify(map));
    } catch {
      // 配额不足不影响本轮显示。
    }
  }

  /**
   * 打开设置面板时调一次。缓存新鲜就直接返回；否则后台取。永远不 reject。
   */
  ensureFresh(force = false): Promise<void> {
    if (this.inflight) return this.inflight;
    if (!force && this.loadedAt && Date.now() - this.loadedAt < CACHE_TTL) return Promise.resolve();
    this.inflight = this.refresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async refresh(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
      const res = await fetch(MODELS_DEV_URL, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!res.ok) return;
      const parsed = parseModelsDev(await res.json());
      if (!parsed.size) return;
      const next: Record<string, readonly string[]> = {};
      for (const [id, list] of parsed) next[id] = list;
      this.live = next;
      this.loadedAt = Date.now();
      this.persist(next);
    } catch {
      // 离线 / 被墙 / 超时：保持现状。
    } finally {
      clearTimeout(timer);
    }
  }

  private persist(providers: Record<string, readonly string[]>): void {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: this.loadedAt, providers }));
    } catch {
      // 存不下就每次重取，不影响这一轮显示。
    }
  }
}

export const modelCatalog = new ModelCatalog();
