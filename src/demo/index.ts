/**
 * index.ts — 范例库索引（`src/demo/<id>/{demo.json,project.json}`）。
 *
 * **懒加载**：`demo.json` 与 `project.json` 都走非 eager 的 `import.meta.glob`，
 * 所以 50 个范例工程一个字节都不进首屏包；只有 `demo_search` / `demo_open`
 * 真正访问某一条时才拉它那份 JSON。
 *
 * `project.json` 取 `?raw` 原文再走 `parseProject` + `migrateProject`：JSON
 * module 会绕过 `parseProject` 对动画 `iterations: Infinity` 的复活，而
 * `migrateProject` 同时做了版本迁移与 `validateProject` 清洗。
 */

import { parseProject } from '../core/project-json';
import { migrateProject } from '../core/schema';
import type { DemoMetaView } from '../agent/types';
import { declareSharedAssets, isSharedAsset } from './shared';
import { demoIdFromPath, DEMO_READING_METHOD, type DemoMeta, type LoadedDemo } from './types';

const metaLoaders = import.meta.glob('./*/demo.json', {
  eager: false,
  import: 'default',
}) as Record<string, () => Promise<unknown>>;

const projectLoaders = import.meta.glob('./*/project.json', {
  eager: false,
  query: '?raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

const DEMO_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function strArray(raw: unknown, field: string, id: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
    throw new Error(`demo ${id}: "${field}" must be an array of strings`);
  }
  return raw as string[];
}

function normalizeMeta(id: string, raw: unknown): DemoMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`demo ${id}: demo.json must be an object`);
  }
  const r = raw as Record<string, unknown>;
  if (r.id !== id) throw new Error(`demo ${id}: demo.json id is ${String(r.id)}`);
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (!title) throw new Error(`demo ${id}: missing title`);
  const description = typeof r.description === 'string' ? r.description.trim() : '';
  const kind = r.kind === 'user' ? 'user' : r.kind === 'builtin' || r.kind === undefined ? 'builtin' : null;
  if (!kind) throw new Error(`demo ${id}: kind must be builtin or user`);
  const coverT = typeof r.coverT === 'number' && Number.isFinite(r.coverT) && r.coverT >= 0 ? r.coverT : 0;
  let palette: 'mono' | 'color' | undefined;
  if (r.palette !== undefined) {
    if (r.palette !== 'mono' && r.palette !== 'color') {
      throw new Error(`demo ${id}: palette must be "mono" or "color"`);
    }
    palette = r.palette;
  }
  const assets = strArray(r.assets, 'assets', id);
  for (const assetId of assets) {
    if (!isSharedAsset(assetId)) throw new Error(`demo ${id}: unknown shared asset ${assetId}`);
  }
  return {
    id,
    title,
    description,
    when: strArray(r.when, 'when', id),
    mood: strArray(r.mood, 'mood', id),
    tags: strArray(r.tags, 'tags', id),
    ...(palette ? { palette } : {}),
    coverT,
    kind,
    assets,
  };
}

function entryKey(id: string, file: 'demo.json' | 'project.json'): string {
  return `./${id}/${file}`;
}

let metaCache: Promise<DemoMeta[]> | null = null;

/** 全部条目的元数据（按 id 升序；首次调用后缓存）。 */
export function listDemoMetas(): Promise<DemoMeta[]> {
  if (!metaCache) {
    metaCache = Promise.all(
      Object.entries(metaLoaders).map(async ([path, load]) => {
        const id = demoIdFromPath(path, 'demo.json');
        if (!id) throw new Error(`bad demo metadata path: ${path}`);
        if (!DEMO_ID_RE.test(id)) throw new Error(`bad demo id: ${id}`);
        return normalizeMeta(id, await load());
      }),
    )
      .then((metas) => metas.sort((a, b) => a.id.localeCompare(b.id)))
      .catch((e) => {
        // 失败不缓存：修好数据后下一次调用应重试，而不是永远拿同一句错。
        metaCache = null;
        throw e;
      });
  }
  return metaCache;
}

/** 公共索引视图（去掉内部 `assets` 字段）。 */
export async function listDemoIndex(): Promise<DemoMetaView[]> {
  return (await listDemoMetas()).map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    when: m.when,
    mood: m.mood,
    tags: m.tags,
    ...(m.palette ? { palette: m.palette } : {}),
    coverT: m.coverT,
    kind: m.kind,
    reading: [...DEMO_READING_METHOD],
  }));
}

/**
 * 加载一条范例：元数据 + 迁移 / 校验后的工程对象。
 *
 * 工程里的素材引用必须全部落在共享素材表里（范例库随应用分发，只允许共享
 * 素材与零素材）。未知 id 直接报错，不静默丢层。
 */
export async function loadDemo(id: string): Promise<LoadedDemo> {
  const clean = id.trim();
  if (!DEMO_ID_RE.test(clean)) throw new Error(`invalid demo id: ${id}`);
  const metaKey = entryKey(clean, 'demo.json');
  const projectKey = entryKey(clean, 'project.json');
  const metaLoad = metaLoaders[metaKey];
  const projectLoad = projectLoaders[projectKey];
  if (!metaLoad || !projectLoad) throw new Error(`unknown demo: ${clean}`);

  const meta = normalizeMeta(clean, await metaLoad());
  const raw = await projectLoad();
  const parsed = parseProject(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`demo ${clean}: project.json must be an object`);
  }
  const migrated = migrateProject(parsed as Record<string, unknown>);
  const projectAssetIds = Object.keys(migrated.assets);
  for (const assetId of projectAssetIds) {
    if (!meta.assets.includes(assetId)) {
      throw new Error(`demo ${clean}: project uses asset ${assetId} not listed in demo.json assets`);
    }
  }
  // 共享媒体池：演示工程总能使用全部共享素材，而不只是它当前引用的那几个。
  declareSharedAssets(migrated);
  return { meta, project: migrated };
}
