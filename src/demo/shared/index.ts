/**
 * shared/index.ts — 范例库共享素材：固定 assetId + 来源（随包字节 / 程序生成）。
 *
 * 50 个范例共用同一张立绘、同一条演示节拍，所以 `project.json` 里只出现 assetId，
 * 字节由这里在加载时登记进该会话自己的 `AssetStore`。沙盒不落盘，所以不需要
 * 台账文件；`project.assets[id]` 的展示元数据仍在 `project.json` 里。
 *
 * 三种来源：
 *  - `generated`：纯代码生成、AssetStore 里只记模式（`putGenerated`）；
 *  - `generated-audio`：同上，但浏览器侧可以现场 `render()` 出 `AudioBuffer` 给
 *    播放器 / 音频分析用（`demo-song` 的演示节拍）；
 *  - `bytes`：随包字节（立绘等），按需 fetch 后用 `put` + `contentOfBytes` 登记。
 */

import type { AssetStore } from '../../project/asset-store';
import type { Project } from '../../core/schema';
import { contentOfBytes } from '../../project/fingerprint';
import { DEMO_ASSET_ID, DEMO_DURATION } from '../../core/demo-project';
import { renderDemoAudio } from '../../audio/demo-audio';
import { tr } from '../../i18n/index.svelte';
import type { MessageKey } from '../../i18n/locales';
import mascotUrl from './mascot.webp?url';

export const DEMO_MASCOT_ID = 'demo-mascot';

export type SharedAssetSource =
  | { kind: 'generated' }
  | { kind: 'generated-audio'; render: () => Promise<AudioBuffer> }
  | { kind: 'bytes'; load: () => Promise<Uint8Array> };

export interface SharedAssetDef {
  id: string;
  kind: 'audio' | 'image';
  /** 展示名缺省值；带 `nameKey` 时运行期按当前语言取文案。 */
  name: string;
  nameKey?: MessageKey;
  /** 原始文件名（决定落盘扩展名；沙盒里只作记录）。 */
  originName: string;
  /** 音频类的时长（秒）；图片没有。 */
  durationSec?: number;
  source: SharedAssetSource;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`shared asset fetch failed (${res.status}): ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * 共享素材表。
 *
 * `demo-song` 是程序生成的演示节拍（`audio/demo-audio.ts`，确定性无外部文件）：
 * 登记走 `putGenerated`，音频缓冲按需生成并缓存（多个 sandbox 复用同一份）。
 * `demo-mascot` 是随包的看板娘立绘（已裁掉右下角的 AI 水印，透明底 WebP）。
 */
export const SHARED_ASSETS: Record<string, SharedAssetDef> = {
  [DEMO_ASSET_ID]: {
    id: DEMO_ASSET_ID,
    kind: 'audio',
    name: 'Demo Beat',
    nameKey: 'tl.demoAudioAsset',
    originName: 'demo-song',
    durationSec: DEMO_DURATION,
    source: { kind: 'generated-audio', render: () => renderDemoAudio() },
  },
  [DEMO_MASCOT_ID]: {
    id: DEMO_MASCOT_ID,
    kind: 'image',
    name: 'Mascot',
    originName: 'mascot.webp',
    source: { kind: 'bytes', load: () => fetchBytes(mascotUrl) },
  },
};

export function isSharedAsset(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(SHARED_ASSETS, id);
}

/** 全部共享素材 id（演示工程的共享媒体池就是这一组）。 */
export function allSharedAssetIds(): string[] {
  return Object.keys(SHARED_ASSETS);
}

/**
 * 把共享素材声明进一份演示工程的素材表。
 *
 * 共享素材是**共享媒体池**：即使当前条目没有用到某张素材，它也应当出现在演示
 * 工程的媒体池里（可以被拖进时间轴）。只在缺键时补，已有声明（比如
 * builtin-default 自己的 demo-song）保持原样。字节仍由 registerSharedAssets
 * 登记进会话的 AssetStore。
 */
export function declareSharedAssets(
  project: Project,
  ids: readonly string[] = allSharedAssetIds(),
): void {
  for (const id of ids) {
    const def = SHARED_ASSETS[id];
    if (!def || project.assets[id]) continue;
    project.assets[id] = {
      id,
      kind: def.kind,
      name: displayNameOf(def),
      ...(def.durationSec !== undefined ? { durationSec: def.durationSec } : {}),
    };
  }
}

function displayNameOf(def: SharedAssetDef): string {
  return def.nameKey ? tr(def.nameKey) : def.name;
}

const audioPromises = new Map<string, Promise<AudioBuffer>>();

/**
 * 取一份共享音频的已解码缓冲（程序生成的音频在这里现场渲染一次并缓存）。
 *
 * 非音频素材 / 未知 id 返回 null。渲染失败不缓存（下次可重试）。
 */
export function loadSharedAudio(id: string): Promise<AudioBuffer | null> {
  const def = SHARED_ASSETS[id];
  if (!def || def.source.kind !== 'generated-audio') return Promise.resolve(null);
  let pending = audioPromises.get(id);
  if (!pending) {
    pending = def.source.render();
    audioPromises.set(id, pending);
    void pending.catch(() => {
      if (audioPromises.get(id) === pending) audioPromises.delete(id);
    });
  }
  return pending;
}

/**
 * 把条目引用的共享素材登记进一个会话的素材仓。
 *
 * 未知 id / 字节读取失败一律抛错（这是数据不变量，不是用户输入）：漏登记的表现
 * 是渲染侧把素材判成脱机，而画面只是静默少一层。
 */
export async function registerSharedAssets(
  assets: AssetStore,
  ids: readonly string[],
): Promise<void> {
  for (const id of ids) {
    const def = SHARED_ASSETS[id];
    if (!def) throw new Error(`unknown shared demo asset: ${id}`);
    if (assets.has(id)) continue;
    const input = {
      kind: def.kind,
      name: displayNameOf(def),
      originName: def.originName,
    };
    if (def.source.kind === 'bytes') {
      const bytes = await def.source.load();
      assets.put(id, bytes, input, await contentOfBytes(bytes));
    } else {
      assets.putGenerated(id, input);
    }
  }
}
