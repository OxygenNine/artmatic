/**
 * demo-gallery.svelte.ts — Demo 画廊的状态与动作（UI 层）。
 *
 * 数据来源：内置条目走 `src/demo/index.ts` 的懒加载索引；自定义条目走用户
 * 首次「另存」时选定的演示工程目录，每个自定义 demo 是其中一个标准工程子目录
 * （`<根>/<id>/project.json` + `assets/` + 画廊用的 `demo.json`）。
 *
 * 落盘位置：演示根目录句柄存在 IndexedDB `dirHandles` 的保留键下（可丢弃偏好，
 * 丢了只是要再选一次目录）；隐藏的内置条目 id 存在 `demoPrefs`（同样是可丢弃 UI 偏好）。
 */

import { appState, type OpenProject } from './app-state.svelte';
import { listDemoIndex, loadDemo } from '../demo/index';
import { loadSharedAudio, registerSharedAssets } from '../demo/shared';
import type { DemoMetaView } from '../agent/types';
import {
  customDemoJson,
  matchesGalleryFilter,
  parseCustomDemoCard,
  uniqueDemoId,
  type GalleryCard,
  type GalleryFilter,
} from '../demo/custom';
import { createAssetStore, type AssetStore } from '../project/asset-store';
import { ProjectStore } from '../core/project-store';
import { cloneProject, type Project } from '../core/schema';
import { saveProject } from '../project/io';
import {
  adoptNativeDir,
  isNativeBacked,
  opfsRoot,
  pickDirectory,
  queryPermission,
  readTextIfExists,
  requestPermission,
  writeBytesAtomic,
  type FsDirHandle,
} from '../project/fs';
import { pathDir, pathFromHandle, pathHandleMarker } from '../project/path-dir';
import {
  DEMO_ROOT_HANDLE_KEY,
  deleteHandle,
  getDemoHiddenIds,
  getHandle,
  putHandle,
  setDemoHiddenIds,
} from '../project/handles';
import { platform } from '../platform/index';
import { openProjectDirectory } from './project-actions';
import { computeWaveform } from '../audio/decode';
import { tr } from '../i18n/index.svelte';

export interface GalleryState {
  builtins: GalleryCard[];
  customs: GalleryCard[];
  hidden: string[];
  rootName: string | null;
  rootLocked: boolean;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  saving: boolean;
}

export const gallery = $state<GalleryState>({
  builtins: [],
  customs: [],
  hidden: [],
  rootName: null,
  rootLocked: false,
  loading: false,
  loaded: false,
  error: null,
  saving: false,
});

function builtinCard(v: DemoMetaView): GalleryCard {
  return {
    id: v.id,
    title: v.title,
    description: v.description,
    when: [...v.when],
    mood: [...v.mood],
    tags: [...v.tags],
    createdAt: 0,
    kind: 'builtin',
  };
}

/** 当前演示根目录句柄；`request` 为真时才在授权不是 granted 时申请（需要用户手势）。 */
async function resolveDemoRoot(request = false): Promise<FsDirHandle | null> {
  const raw = await getHandle(DEMO_ROOT_HANDLE_KEY);
  if (!raw) return null;
  const p = pathFromHandle(raw);
  if (p) {
    const fs = platform.fs;
    if (!fs) return null;
    try {
      if (fs.admitRoot && !(await fs.admitRoot(p))) return null;
    } catch {
      return null;
    }
    return pathDir(p, fs);
  }
  try {
    const dir = adoptNativeDir(raw);
    let perm = await queryPermission(dir, 'read');
    if (perm !== 'granted' && request) {
      perm = await requestPermission(dir, 'read');
    }
    return perm === 'granted' ? dir : null;
  } catch {
    return null;
  }
}

/** 选一个「演示工程」根目录。首次创建 / 更换目录时调用（必须在用户手势里）。 */
export async function pickDemoRoot(): Promise<FsDirHandle | null> {
  const fs = platform.fs;
  if (fs) {
    const path = await fs.pickProjectDir();
    if (!path) return null;
    const dir = pathDir(path, fs);
    await putHandle(DEMO_ROOT_HANDLE_KEY, pathHandleMarker(path));
    return dir;
  }
  const picked = await pickDirectory({ mode: 'readwrite', id: 'artmatic-demo-library' });
  if (!picked) return null;
  await putHandle(DEMO_ROOT_HANDLE_KEY, picked.raw);
  return picked.dir;
}

async function listCustomDemos(root: FsDirHandle): Promise<GalleryCard[]> {
  let entries: Awaited<ReturnType<FsDirHandle['list']>>;
  try {
    entries = await root.list();
  } catch {
    return [];
  }
  const out: GalleryCard[] = [];
  for (const e of entries) {
    if (e.kind !== 'directory' || e.name.startsWith('.')) continue;
    try {
      const sub = await root.openDir(e.name, { create: false });
      const projectRaw = await readTextIfExists(sub, 'project.json');
      if (!projectRaw) continue;
      const demoRaw = await readTextIfExists(sub, 'demo.json');
      const card = parseCustomDemoCard(e.name, demoRaw, projectRaw);
      if (card) out.push(card);
    } catch {
      /* 坏目录跳过，不挡整张画廊 */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt || a.title.localeCompare(b.title));
}

/** 重新读索引 + 自定义目录 + 隐藏偏好（打开画廊 / 弹窗确认之后）。 */
export async function refreshGallery(opts: { requestRoot?: boolean } = {}): Promise<void> {
  gallery.loading = true;
  try {
    const [metas, hidden] = await Promise.all([listDemoIndex(), getDemoHiddenIds()]);
    gallery.builtins = metas.map(builtinCard);
    gallery.hidden = hidden;
    const root = await resolveDemoRoot(opts.requestRoot === true);
    if (root) {
      gallery.rootName = root.name;
      gallery.rootLocked = false;
      gallery.customs = await listCustomDemos(root);
    } else {
      const raw = await getHandle(DEMO_ROOT_HANDLE_KEY);
      gallery.rootLocked = !!raw;
      const path = pathFromHandle(raw);
      gallery.rootName = path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? null) : null;
      gallery.customs = [];
    }
    gallery.error = null;
  } catch (e) {
    gallery.error = e instanceof Error ? e.message : String(e);
  } finally {
    gallery.loading = false;
    gallery.loaded = true;
  }
}

/**
 * 从用户手势里确保有一个可用的演示根目录：先尝试授权已存的句柄（新会话权限
 * 可能是 prompt），没有就弹出目录选择器。取消返回 null。
 */
export async function ensureDemoRootForCreate(): Promise<FsDirHandle | null> {
  let root = await resolveDemoRoot(true);
  if (!root) root = await pickDemoRoot();
  return root;
}

/** 点文件夹按钮：始终选一个新的演示根目录（取消时保持原样）。 */
export async function pickDemoRootFromUser(): Promise<void> {
  try {
    const picked = await pickDemoRoot();
    if (!picked) return;
    gallery.rootName = picked.name;
    gallery.rootLocked = false;
    gallery.customs = await listCustomDemos(picked);
  } catch (e) {
    gallery.error = e instanceof Error ? e.message : String(e);
  }
}

/** 已存句柄但权限降级：重新申请授权（不行再选一个）。 */
export async function grantDemoRootFromUser(): Promise<void> {
  try {
    const root = await resolveDemoRoot(true);
    if (root) {
      gallery.rootName = root.name;
      gallery.rootLocked = false;
      gallery.customs = await listCustomDemos(root);
      return;
    }
    const picked = await pickDemoRoot();
    if (!picked) return;
    gallery.rootName = picked.name;
    gallery.rootLocked = false;
    gallery.customs = await listCustomDemos(picked);
  } catch (e) {
    gallery.error = e instanceof Error ? e.message : String(e);
  }
}

export function visibleBuiltins(): GalleryCard[] {
  const hidden = new Set(gallery.hidden);
  return gallery.builtins.filter((c) => !hidden.has(c.id));
}

export function filterCards(cards: readonly GalleryCard[], filter: GalleryFilter): GalleryCard[] {
  return cards.filter((c) => matchesGalleryFilter(c, filter));
}

export async function restoreHiddenBuiltins(): Promise<void> {
  await setDemoHiddenIds([]);
  gallery.hidden = [];
}

async function hydrateSharedAudio(assetIds: readonly string[]): Promise<void> {
  for (const id of assetIds) {
    const buf = await loadSharedAudio(id);
    if (!buf) continue;
    appState.player?.register(id, buf);
    appState.waveforms = { ...appState.waveforms, [id]: await computeWaveform(buf) };
  }
}

/** 从范例库打开一个内置演示：新开一个不落盘的 tab（用户工程原封不动）。 */
export async function openBuiltinDemo(id: string): Promise<boolean> {
  if (appState.projectBusy) return false;
  appState.projectBusy = true;
  try {
    const loaded = await loadDemo(id);
    const store = new ProjectStore(loaded.project);
    const assets = createAssetStore();
    await registerSharedAssets(assets, loaded.meta.assets);
    await hydrateSharedAudio(loaded.meta.assets);
    appState.adoptProject({
      store,
      assets,
      dir: null,
      key: null,
      savedDocVersion: store.docVersion,
      savedAt: Date.now(),
      demo: { kind: 'builtin', id, title: loaded.meta.title },
    });
    return true;
  } catch (e) {
    appState.flash(tr('app.demoOpenFailed', { name: id }), 'error');
    void e;
    return false;
  } finally {
    appState.projectBusy = false;
  }
}

/** 从用户演示目录打开一个自定义 demo（它是普通落盘工程，编辑会照常保存）。 */
export async function openCustomDemo(card: GalleryCard): Promise<boolean> {
  if (appState.projectBusy) return false;
  const root = await resolveDemoRoot(true);
  if (!root) {
    appState.flash(tr('app.demoRootLocked'), 'error');
    return false;
  }
  let dir: FsDirHandle;
  try {
    dir = await root.openDir(card.id, { create: false });
  } catch {
    appState.flash(tr('app.demoOpenFailed', { name: card.title }), 'error');
    return false;
  }
  const raw = isNativeBacked(dir) ? dir.raw : undefined;
  const ok = await openProjectDirectory(dir, {
    key: `demo:${root.name}:${card.id}`,
    ...(raw !== undefined ? { raw } : {}),
    demo: { kind: 'custom', id: card.id, title: card.title },
    recordRecent: false,
  });
  if (!ok) appState.flash(tr('app.demoOpenFailed', { name: card.title }), 'error');
  return ok;
}

export async function openGalleryCard(card: GalleryCard): Promise<boolean> {
  return card.kind === 'builtin' ? await openBuiltinDemo(card.id) : await openCustomDemo(card);
}

export interface CreateDemoInput {
  title: string;
  description: string;
}

export type CreateDemoOutcome =
  | { ok: true; id: string; title: string }
  | { ok: false; error: string; cancelled?: boolean };

/**
 * 把当前工程（没有工程时用 builtin-default）复制保存为一个自定义演示。
 *
 * 从内置演示另存时自动把原内置条目记入隐藏列表（「修改 = 隐藏原条目 + 另存为」，
 * 画廊上可一键恢复）。
 */
export async function createCustomDemo(input: CreateDemoInput): Promise<CreateDemoOutcome> {
  const title = input.title.trim();
  if (!title) return { ok: false, error: tr('app.demoNeedName') };
  if (gallery.saving) return { ok: false, error: tr('app.demoSaveBusy') };
  gallery.saving = true;
  try {
    let sourceProject: Project;
    let sourceAssets: AssetStore;
    let hideBuiltinId: string | null = null;
    if (appState.hasProject) {
      const p = appState.activeProject;
      sourceProject = p.store.project;
      sourceAssets = p.assets;
      if (p.demo?.kind === 'builtin') hideBuiltinId = p.demo.id;
    } else {
      const loaded = await loadDemo('builtin-default');
      sourceProject = loaded.project;
      sourceAssets = createAssetStore();
      await registerSharedAssets(sourceAssets, loaded.meta.assets);
    }

    let root = await ensureDemoRootForCreate();
    if (!root) return { ok: false, error: tr('app.demoPickCancelled'), cancelled: true };

    const entries = await root.list();
    const id = uniqueDemoId(
      title,
      entries.filter((e) => e.kind === 'directory').map((e) => e.name),
    );
    const dir = await root.openDir(id, { create: true });
    const ledger = await sourceAssets.buildLedger();
    // 复制一份并把工程名改成演示名：不动源工程，画廊与打开后的 tab 标题也一致。
    const copy = cloneProject(sourceProject);
    copy.name = title;
    await saveProject({
      dir,
      project: copy,
      ledger,
      openFor: (assetId) => sourceAssets.open(assetId),
      backup: false,
    });
    const createdAt = Date.now();
    await writeBytesAtomic(
      dir,
      'demo.json',
      customDemoJson({ id, title, description: input.description.trim(), createdAt }),
      { verify: true },
    );

    if (hideBuiltinId) {
      const next = [...new Set([...gallery.hidden, hideBuiltinId])];
      await setDemoHiddenIds(next);
      gallery.hidden = next;
    }
    gallery.rootName = root.name;
    gallery.rootLocked = false;
    gallery.customs = await listCustomDemos(root);
    appState.flash(tr('app.demoSaved', { name: title }), 'success');
    return { ok: true, id, title };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    appState.flash(tr('app.demoSaveFailed', { detail }), 'error');
    return { ok: false, error: detail };
  } finally {
    gallery.saving = false;
  }
}

/** E2E / 诊断：演示目录不能靠系统对话框驱动，用 OPFS 真目录喂进来。 */
export const demoGalleryDebug = {
  async useOpfsRoot(name = 'e2e-demo-library'): Promise<string> {
    const root = await opfsRoot();
    const dir = await root.openDir(name, { create: true });
    const raw = (dir as { raw?: unknown }).raw;
    await putHandle(DEMO_ROOT_HANDLE_KEY, raw ?? dir);
    await refreshGallery();
    return dir.name;
  },
  async wipeRoot(name = 'e2e-demo-library'): Promise<void> {
    const root = await opfsRoot();
    await root.remove(name, { recursive: true }).catch(() => {});
    await deleteHandle(DEMO_ROOT_HANDLE_KEY);
  },
  async resetPrefs(): Promise<void> {
    await setDemoHiddenIds([]);
    await deleteHandle(DEMO_ROOT_HANDLE_KEY);
  },
  state: () => ({
    builtins: gallery.builtins.map((c) => c.id),
    customs: gallery.customs.map((c) => c.id),
    hidden: [...gallery.hidden],
    rootName: gallery.rootName,
  }),
  openDemo: (id: string) => openBuiltinDemo(id),
  createFromActive: (title: string, description = '') =>
    createCustomDemo({ title, description }),
  removeCustom: async (id: string): Promise<boolean> => {
    const root = await resolveDemoRoot(true);
    if (!root) return false;
    try {
      await root.remove(id, { recursive: true });
      gallery.customs = await listCustomDemos(root);
      return true;
    } catch {
      return false;
    }
  },
  /** 测试 / 探针用：当前工程的来源标记。 */
  activeProjectDemo: (): OpenProject['demo'] | null => appState.activeProject.demo ?? null,
};
