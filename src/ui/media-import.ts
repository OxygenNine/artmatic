/**
 * media-import.ts — 「一个文件进来 → 变成工程里的一条素材（+ 可选的一条片段）」。
 *
 * ## 为什么单独一层
 *
 * 四个入口要干同一件事：
 *
 * | 入口 | 谁在调 | 片段？ |
 * |---|---|---|
 * | 时间轴菜单（系统文件选择器） | `timeline/Timeline.svelte` | 建 |
 * | 从系统拖文件到时间轴 | 时间轴的落点（`.rows`） | 建 |
 * | 从系统拖文件到媒体池 | `ui/MediaPoolDrawer.svelte` | 不建（只收素材） |
 * | 从媒体池拖条目到时间轴 | 时间轴的落点 | 建（走 `insertAssetClip`） |
 *
 * 各写一份的失败形态很隐蔽：**拖进来的视频与菜单导入的，落点、`fit`、默认长度
 * 慢慢就不一样了**，而这种偏差没人会去查。所以素材那一半全在这里。
 *
 * ## 片段那一半不在这里
 *
 * 建片段一律走 `media-pool.ts` 的 `insertAssetClip()` —— 「默认 4 拍 / contain /
 * cover / 音频按素材时长」只有那一处定义。这里只负责把素材登记好，然后构造一个
 * `PoolItem` 交给它，顺手把片段选中。
 */

import { newId, type SourceClip } from '../core/schema';
import {
  defaultSubtitleStyle,
  decodeSubtitleBytes,
  parseSubtitle,
  planSubtitleTracks,
  subtitleFormatOf,
  subtitleLabel,
  type SubtitleCue,
} from '../core/subtitle';
import { contentOfBlob, contentOfBytes, contentOfPath } from '../project/fingerprint';
import { platform } from '../platform/index';
import { adoptFileHandle } from '../project/fs';
import { putAssetHandle } from '../project/asset-handles';
import { computeWaveform, decodeAudio } from '../audio/decode';
import { imageSourceFor, registerImageBytes, registerVideoMedia } from '../engine/media-assets';
import { probeVideo } from '../engine/video-source';
import { mimeForImageFilename, putImageBytes } from '../typography/image-assets';
import { getLimits, mbToBytes } from '../core/capacity';
import { formatBytes } from '../core/format';
import { MAX_AGENT_IMPORT_BYTES, type ImportMediaOutcome, type ImportMediaRequest } from '../agent/types';
import { appState } from './app-state.svelte';
import { handlePluginImportFile } from './plugins/plugin-import.svelte';
import { insertAssetClip, kindOfFile, type PoolItem, type PoolKind } from './media-pool';
import { tr } from '../i18n/index.svelte';

export interface ImportTarget {
  /** 片段落点（秒，**已吸附**）。只有给了 `trackId` 才有意义。 */
  start?: number;
  /**
   * 建不建片段、落在哪条轨：
   *  · `undefined`（不给）= **只进素材池**（从系统拖到媒体池、剪贴板的「仅加入媒体池」）；
   *  · 字符串 = 建片段，优先这条轨；
   *  · `null` = 建片段，轨由 `insertAssetClip` 自己挑（找不到装得下的会补一条）——
   *    「粘贴到播放头」这条路没有天然的落轨，用它。
   */
  trackId?: string | null;
}

export interface ImportedFile {
  assetId: string;
  kind: PoolKind;
  /** 落下来的片段末尾（秒）。只进池子、或落点被拒时是 null。 */
  end: number | null;
  /** 落下来的片段 id（与 `end` 同生同灭）。Agent 的 `import_media` 要它。 */
  clipId: string | null;
}

/** 登记完成后的收尾：建片段（可选）+ 选中 + 回传末尾。 */
function finish(
  assetId: string,
  kind: PoolKind,
  name: string,
  meta: { durationSec?: number; size?: { w: number; h: number } },
  target: ImportTarget,
): ImportedFile {
  if (target.trackId === undefined) return { assetId, kind, end: null, clipId: null };

  const item: PoolItem = {
    id: assetId,
    kind,
    name,
    fileName: appState.assets.originName(assetId) ?? name,
    durationSec: meta.durationSec ?? null,
    size: meta.size ?? null,
    bytes: appState.assets.size(assetId),
    addedAt: appState.assets.addedAt(assetId),
    modifiedAt: appState.assets.modifiedAt(assetId),
    missing: false,
  };
  const clipId = insertAssetClip(appState.store, item, {
    at: target.start ?? 0,
    grid: appState.store.project.beatGrid,
    preferredTrackId: target.trackId,
  });
  if (!clipId) return { assetId, kind, end: null, clipId: null };

  appState.selectedClipId = clipId;
  return {
    assetId,
    kind,
    end: appState.store.findClip(clipId)?.clip.end ?? null,
    clipId,
  };
}

/**
 * 单条素材超过 `capacity.inlineAssetMB` 时排一次确认（`ui/BigAssetPrompt.svelte`）。
 *
 * 图片与音频**没有**流式解码可用 —— `decodeAudioData` / `createImageBitmap`
 * 吃的就是整块 buffer，所以「整份读进内存」是这类素材的固有代价，不是 bug。
 * 问题在于它是**静默**的：一个 300 MB 的 WAV 拖进来，界面只有一个「已导入」。
 *
 * 只对**复制进工程**的那条路排：linked 素材本来就不写 `assets/`，
 * 问「要不要改成 linked」没有意义。同内容复用（`existing`）也不排 ——
 * 用户重导同一份文件时每次都被问一遍，比不问更烦。
 */
function askIfBigAsset(assetId: string, kind: 'audio' | 'image', name: string, bytes: number): void {
  if (bytes <= mbToBytes(getLimits().inlineAssetMB)) return;
  appState.pendingBigAssets = [...appState.pendingBigAssets, { assetId, kind, name, bytes }];
}

/* ------------------------------------------------------------------ 视频 */

/**
 * 导入一份本地视频。
 *
 * 与音频/图片的两处关键差别：
 *  1. **`File` 句柄同时交给渲染层与素材仓**（`registerVideoMedia` / `putFile`）：
 *     解码从磁盘流式读，保存也按块流式写 —— 全程没有「整份字节进堆」那一步。
 *     这是视频与图片/音频在生命周期上的根本区别。
 *  2. 元数据（时长 / 显示尺寸）必须 probe 出来 —— 它决定片段默认长度，
 *     也是「这份字节到底是不是视频」唯一的判据。
 */
export async function importVideoFile(
  file: File,
  target: ImportTarget = {},
  linkedHandle?: unknown,
): Promise<ImportedFile | null> {
  /*
   * **不按文件体积拒绝。**
   *
   * 视频全程不进堆（`putFile` 只存 `File` 句柄，解码 seek 读、保存流式写），
   * 所以文件大小不产生任何内存峰值；而它也不该拿显存预算当代理 ——
   * 40 MB 的 H.264 与 800 MB 的 ProRes 解出来是同一张纹理，按体积拒绝只会
   * 把正常素材挡在门外（而且门槛还随显卡变）。磁盘占用是真实的，但它是保存时
   * 才发生的、用户自己选的目录，出错由写盘那一步报。
   */
  const meta = await probeVideo(file);
  if (!meta) {
    appState.flash(tr('err.video.unreadable', { name: file.name }), 'error');
    return null;
  }

  /*
   * 内容身份（去重）：只读首尾各 64 KiB，**不整份读**。
   * 命中同一份内容就复用它 —— 反复导入同一个文件不该在 assets/ 里堆副本。
   */
  const content = await contentOfBlob(file);
  const existing = appState.assets.findByFp(content.fp);
  if (existing) {
    const wasRetained = appState.assets.isRetained(existing);
    appState.assets.activate(existing);
    registerVideoMedia(existing, file);
    if (linkedHandle) {
      const fh = adoptFileHandle(linkedHandle as FileSystemFileHandle);
      appState.assets.putLinkedHandle(
        existing,
        fh,
        file.size,
        { kind: 'video', name: file.name, originName: file.name },
        content,
      );
      void putAssetHandle(existing, linkedHandle);
    } else {
      appState.assets.putFile(
        existing,
        file,
        { kind: 'video', name: file.name, originName: file.name },
        content,
      );
    }
    const declared = appState.store.project.assets[existing];
    if (!declared) {
      appState.store.commit(tr('tl.importVideo'), (p) => {
        p.assets[existing] = {
          id: existing,
          kind: 'video',
          name: file.name,
          durationSec: meta.duration,
          size: { w: meta.width, h: meta.height },
          hasAudio: meta.hasAudio,
        };
      });
    }
    appState.flash(
      tr(wasRetained ? 'pool.reusedRestored' : 'pool.reusedAsset', { name: file.name }),
      'info',
    );
    return finish(
      existing,
      'video',
      declared?.name ?? file.name,
      { durationSec: meta.duration, size: { w: meta.width, h: meta.height } },
      target,
    );
  }

  const assetId = newId();
  /*
   * **不整份读**。`File` 是磁盘背书的句柄 —— 解码器从它 seek 读，
   * 保存时按块流式写。原先这里 `await file.arrayBuffer()` 是「导入 2 GB 视频 =
   * 2 GB JS 堆」的唯一来源，而它换来的字节没有任何一处消费方需要。
   */
  registerVideoMedia(assetId, file);
  if (linkedHandle) {
    const fh = adoptFileHandle(linkedHandle as FileSystemFileHandle);
    appState.assets.putLinkedHandle(
      assetId,
      fh,
      file.size,
      { kind: 'video', name: file.name, originName: file.name },
      content,
    );
    void putAssetHandle(assetId, linkedHandle);
  } else {
    appState.assets.putFile(
      assetId,
      file,
      {
        kind: 'video',
        name: file.name,
        originName: file.name,
      },
      content,
    );
  }
  appState.store.commit(tr('tl.importVideo'), (p) => {
    p.assets[assetId] = {
      id: assetId,
      kind: 'video',
      name: file.name,
      durationSec: meta.duration,
      size: { w: meta.width, h: meta.height },
      hasAudio: meta.hasAudio,
    };
  });
  return finish(
    assetId,
    'video',
    file.name,
    { durationSec: meta.duration, size: { w: meta.width, h: meta.height } },
    target,
  );
}

/**
 * 桌面版：导入一份**本机路径**（linked）。
 *
 * 视频走 `path` 来源 + mediabunny `CustomSource`，全程只按范围读；图片/音频
 * 读一份字节（解码器本来就要整份）。**不复制进工程**，`collect` 才复制。
 */
export async function importLinkedPath(
  kind: PoolKind,
  name: string,
  path: string,
  size: number,
  target: ImportTarget = {},
): Promise<ImportedFile | null> {
  const read = platform.readPath;
  if (!read) return null;

  if (kind !== 'video') {
    const readFile = platform.readFileAt;
    if (!readFile) return null;
    try {
      const bytes = await readFile(path);
      const data =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.slice().buffer as ArrayBuffer);
      return kind === 'image'
        ? await importImageBlob(name, data, target, undefined, path)
        : await importAudioBlob(name, data, target, undefined, path);
    } catch (e) {
      appState.flash(tr('err.video.unreadable', { name }), 'error');
      void e;
      return null;
    }
  }

  const media = {
    kind: 'path' as const,
    path,
    size,
    read: (start: number, end: number) => read(path, start, end),
  };
  const meta = await probeVideo(media);
  if (!meta) {
    appState.flash(tr('err.video.unreadable', { name }), 'error');
    return null;
  }
  const content = await contentOfPath(size, (s, e) => read(path, s, e));
  const existing = appState.assets.findByFp(content.fp);
  const assetId = existing ?? newId();
  const wasRetained = existing ? appState.assets.isRetained(existing) : false;
  if (existing) appState.assets.activate(existing);

  registerVideoMedia(assetId, media);
  appState.assets.putPath(
    assetId,
    path,
    size,
    { kind: 'video', name, originName: name },
    content,
  );

  const declared = appState.store.project.assets[assetId];
  if (!declared) {
    appState.store.commit(tr('tl.importVideo'), (p) => {
      p.assets[assetId] = {
        id: assetId,
        kind: 'video',
        name,
        durationSec: meta.duration,
        size: { w: meta.width, h: meta.height },
      };
    });
  }
  if (existing) {
    appState.flash(
      tr(wasRetained ? 'pool.reusedRestored' : 'pool.reusedAsset', { name }),
      'info',
    );
  }
  return finish(
    assetId,
    'video',
    declared?.name ?? name,
    { durationSec: meta.duration, size: { w: meta.width, h: meta.height } },
    target,
  );
}

/* ------------------------------------------------------------------ 图片 */

/**
 * 导入一张图片（字节形态）。文件选择器与系统拖拽都给字节，所以这里统一收 `ArrayBuffer`。
 *
 * 与视频相反：图片**没有句柄可留**（`pickImageFile` 只给字节），解码用的就是
 * 这份字节本身 —— 必须进仓，否则重开工程时画面是空的。
 */
export async function importImageBlob(
  name: string,
  data: ArrayBuffer,
  target: ImportTarget = {},
  linkedHandle?: unknown,
  linkedPath?: string,
): Promise<ImportedFile | null> {
  const bytes = new Uint8Array(data);
  const content = await contentOfBytes(bytes);
  const existing = appState.assets.findByFp(content.fp);
  const assetId = existing ?? newId();
  const wasRetained = existing ? appState.assets.isRetained(existing) : false;
  if (existing) appState.assets.activate(existing);

  const mime = mimeForImageFilename(name);
  /*
   * 解码放在最前面：后面几步都是「落了地就难收回」的登记，而解不开的字节
   * （扩展名骗人 / 文件截断 / 没有固有尺寸的 SVG）重开时只会变成一条画不出来的素材。
   */
  try {
    await registerImageBytes(assetId, new Blob([data], { type: mime }));
  } catch {
    appState.flash(tr('err.image.unreadable', { name }), 'error');
    return null;
  }
  // 尺寸从解码结果取（拿不到就不写，不猜）。Asset.size 只是展示用。
  const decoded = imageSourceFor(assetId);

  // 排版文档与媒体池缩略图走 objectURL（与打开工程时 hydrate 那条路一致）。
  putImageBytes(assetId, data, mime);
  // 字节进仓。直接持有 `data` 上的视图，不额外拷贝：这份 buffer 是刚读出来的，
  // 没有第二个持有者（`putImageBytes` 与 `registerImageBytes` 各自内部拷贝）。
  const input = { kind: 'image' as const, name, originName: name };
  if (linkedPath) {
    appState.assets.putLinkedBytesAt(assetId, bytes, linkedPath, input, content);
  } else if (linkedHandle) {
    appState.assets.putLinkedBytes(assetId, bytes, input, content);
    void putAssetHandle(assetId, linkedHandle);
  } else {
    appState.assets.put(assetId, bytes, input, content);
  }
  const declared = appState.store.project.assets[assetId];
  if (!declared) {
    appState.store.commit(tr('tl.importImage'), (p) => {
      p.assets[assetId] = {
        id: assetId,
        kind: 'image',
        name,
        ...(decoded ? { size: { w: decoded.w, h: decoded.h } } : {}),
      };
    });
  }
  if (existing) {
    appState.flash(
      tr(wasRetained ? 'pool.reusedRestored' : 'pool.reusedAsset', { name }),
      'info',
    );
  } else if (!linkedPath && !linkedHandle) {
    askIfBigAsset(assetId, 'image', name, bytes.byteLength);
  }
  return finish(
    assetId,
    'image',
    declared?.name ?? name,
    decoded ? { size: { w: decoded.w, h: decoded.h } } : {},
    target,
  );
}

/* ------------------------------------------------------------------ 音频 */

/**
 * 导入一段音频（字节形态）。顺序与 `addAudio` 时代一致：解码 → 播放器与波形
 * → 进仓 → 登记 → （可选）建片段 → 拍网格自动估计。
 */
export async function importAudioBlob(
  name: string,
  data: ArrayBuffer,
  target: ImportTarget = {},
  linkedHandle?: unknown,
  linkedPath?: string,
): Promise<ImportedFile | null> {
  const content = await contentOfBytes(new Uint8Array(data));
  const existing = appState.assets.findByFp(content.fp);
  const assetId = existing ?? newId();
  const wasRetained = existing ? appState.assets.isRetained(existing) : false;
  if (existing) appState.assets.activate(existing);

  let buf: AudioBuffer;
  try {
    // decode 会 detach 传进去的 buffer，所以给它一份自己的 slice
    buf = await decodeAudio(data.slice(0));
  } catch {
    appState.flash(tr('err.audio.unreadable', { name }), 'error');
    return null;
  }

  appState.player.register(assetId, buf);
  appState.waveforms = { ...appState.waveforms, [assetId]: await computeWaveform(buf) };
  /*
   * 素材字节进仓（**当前工程**的仓）。不存的话保存工程只留下一个 assetId
   * —— 引用还在、文件没有，重开就是一段哑音。用独立拷贝：上面 decode 那一支
   * 已经吃掉了自己的 slice，这份要留给保存，不能被任何下游 detach。
   */
  const input = { kind: 'audio' as const, name, originName: name };
  const copy = new Uint8Array(data.slice(0));
  if (linkedPath) {
    appState.assets.putLinkedBytesAt(assetId, copy, linkedPath, input, content);
  } else if (linkedHandle) {
    appState.assets.putLinkedBytes(assetId, copy, input, content);
    void putAssetHandle(assetId, linkedHandle);
  } else {
    appState.assets.put(assetId, copy, input, content);
  }
  const declared = appState.store.project.assets[assetId];
  if (!declared) {
    appState.store.commit(tr('tl.importAudio'), (p) => {
      p.assets[assetId] = { id: assetId, kind: 'audio', name, durationSec: buf.duration };
    });
  }
  if (!existing && !linkedPath && !linkedHandle) {
    askIfBigAsset(assetId, 'audio', name, copy.byteLength);
  }
  if (existing) {
    appState.flash(
      tr(wasRetained ? 'pool.reusedRestored' : 'pool.reusedAsset', { name }),
      'info',
    );
  }

  const out = finish(
    assetId,
    'audio',
    declared?.name ?? name,
    { durationSec: buf.duration },
    target,
  );

  // 拍网格还是默认值（120/0）时顺手估一次 —— 用户没动过它，就是在等这个。
  // 动过就绝不覆盖：手调过的卡点比自动估计更值钱。
  await appState.autoEstimateIfDefault();
  return out;
}

/* ------------------------------------------------------------------ 字幕 */

/**
 * 字幕 / 歌词文件（SRT / VTT / LRC）：**不是素材**，直接变成「一条新轨道 +
 * 整批字幕片段」。
 *
 * 三条与普通素材不同的地方：
 *  1. 不进素材池、不写素材台账 —— 它没有时长也没有尺寸，只是文本；
 *  2. 轨道插到最前景（`tracks[0]`），否则字幕会被画面盖住；
 *  3. 时间**完全由文件决定**，不吸拍、不接在上一段末尾。歌词/字幕是针对
 *     一段既有画面的，挪半拍就会对不上。
 *
 * 只从时间轴的落点进来（`target.trackId` 有值）。拖到媒体池时给一句说明 ——
 * 「拖进来了但什么都没发生」是最难归因的一种反馈。
 */
export async function importSubtitleFile(file: File, target: ImportTarget): Promise<number> {
  if (target.trackId === undefined) {
    appState.flash(tr('err.subtitle.dropOnTimeline', { name: file.name }), 'error');
    return 0;
  }
  const parsed = parseSubtitle(file.name, decodeSubtitleBytes(await file.arrayBuffer()));
  if (!parsed || parsed.cues.length === 0) {
    appState.flash(tr('err.subtitle.empty', { name: file.name }), 'error');
    return 0;
  }
  const base = file.name.replace(/\.[^.]+$/, '').trim() || tr('tl.clipSubtitle');
  /*
   * 双语字幕（LRC 同一时刻的原文 / 译文、SRT 重叠块）在解析层原样保留，
   * 这里按同轨不重叠分成多条轨道，并给每条轨一个默认纵向位置（底 / 顶 / 中）
   * 防止它们画在画面同一处。单语文件只有一条轨，行为与以前一致。
   */
  const lanes = planSubtitleTracks(parsed.cues);
  const tracks = lanes.map((lane, i) => ({
    name: i === 0 ? base : `${base} ${i + 1}`,
    clips: lane.cues.map(
      (cue: SubtitleCue): SourceClip => ({
        kind: 'source',
        id: newId(),
        start: cue.start,
        end: cue.end,
        label: subtitleLabel(cue.text),
        fadeSec: 0,
        curves: {},
        source: {
          type: 'subtitle',
          text: cue.text,
          style: { ...defaultSubtitleStyle(), vertical: lane.vertical },
        },
        blend: 'normal',
        opacity: 1,
        transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
        fit: 'contain',
      }),
    ),
  }));
  const end = parsed.cues.reduce((m, cue) => Math.max(m, cue.end), 0);
  appState.store.addSubtitleTracks(tracks, end);
  // 选中第一条：用户下一步几乎一定是改字体 / 字号，检查器就在那儿。
  appState.selectedClipIds = [tracks[0]!.clips[0]!.id];
  appState.flash(tr('tl.importSubtitleDone', { n: parsed.cues.length }), 'success');
  return parsed.cues.length;
}

/* ------------------------------------------------------------------ 批量 */

/**
 * 一次落下一批文件（系统拖拽进时间轴 / 媒体池）。
 *
 * 认不出的文件**逐条提示**并继续（拖一整个文件夹进来时，里面混着 .txt 是常态，
 * 整批作废等于让用户自己挑文件）。
 *
 * 多个文件在时间轴上是**首尾相接**落下去的（不重新吸附：用户拖进来一串就是
 * 想要一条接一条），所以循环里把上一段的末尾当作下一个的起点。
 *
 * 返回成功登记的条数。
 */
export async function importFiles(
  files: readonly File[],
  target: ImportTarget = {},
): Promise<number> {
  /*
   * **先同步取完路径，再开始 await。**
   *
   * Electron 的 `webUtils.getPathForFile(file)` 只在 drop 事件期间可靠；
   * 循环里第一次 await 之后，`File` 与本机路径的映射可能已经失效 ——
   * 那样拖进来的素材会悄悄退化成「复制一份进工程」。
   */
  // `pathForFile` 在 preload 里同步完成 allowlist 登记（见 preload.cjs）。
  const paths = files.map((f) => platform.pathForFile?.(f) ?? null);

  let start = target.start ?? 0;
  let ok = 0;

  for (let i = 0; i < files.length; i++) {
    const done = await importOne(files[i]!, paths[i] ?? null, { ...target, start });
    if (!done) continue;
    ok += 1;
    if (done !== 'subtitle' && done !== 'plugin' && done.end !== null) start = done.end;
  }

  return ok;
}

/** `importOne` 的四种结果：落成素材 / 落成字幕轨 / 交由插件导入器 / 什么都没发生。 */
export type ImportOutcome = ImportedFile | 'subtitle' | 'plugin' | null;

/**
 * 落下一个文件。`importFiles` 与 Agent 的 `import_media` 共用这一份 —— 两条
 * 路上「认类型 / linked 还是复制 / 建不建片段」的判据必须是同一个。
 */
export async function importOne(
  file: File,
  path: string | null,
  target: ImportTarget = {},
): Promise<ImportOutcome> {
  /*
   * 字幕 / 歌词文件在「认素材类型」之前拦下来：它不是素材，走的是另一条路
   * （新建一条字幕轨）。混在素材循环里只是因为它同样来自一次拖入 ——
   * 拖进来一个文件夹、里面夹着一份 .srt 是常态。
   */
  if (subtitleFormatOf(file.name)) {
    return (await importSubtitleFile(file, target)) > 0 ? 'subtitle' : null;
  }
  const kind = kindOfFile(file.name, file.type);
  if (!kind) {
    if (await handlePluginImportFile(file)) return 'plugin';
    appState.flash(tr('err.file.unsupported', { name: file.name }), 'error');
    return null;
  }

  // 桌面版拖入：默认 linked（与右键「导入」同一条模型）。
  // 路径导入失败时退回字节导入 —— 用户已经松手了，不该什么都不发生。
  if (path) {
    const done = await importLinkedPath(kind, file.name, path, file.size, target);
    if (done) return done;
  }
  return importFromBytes(file, kind, target);
}

/** 没有本机路径时的兜底：字节导入（拖拽 / 剪贴板 / 浏览器 / Agent）。 */
async function importFromBytes(
  file: File,
  kind: PoolKind,
  target: ImportTarget,
): Promise<ImportedFile | null> {
  // 视频**先走**：它不整份读（`probeVideo` / 解码器都从 `File` 里 stream），
  // 在这里先 `arrayBuffer()` 就等于把「导入 2 GB 视频 = 2 GB JS 堆」又装回去了。
  if (kind === 'video') return importVideoFile(file, target);
  const data = await file.arrayBuffer();
  return (kind === 'image' ? importImageBlob : importAudioBlob)(file.name, data, target);
}

/* ------------------------------------------------- Agent 媒体导入（v7） */

/**
 * `import_media` 的落地实现：把一份**不在媒体池里**的东西带进工程。
 *
 * 三条来源，优先级 `bytes` → `path` → `url`：
 *  · `bytes`：MCP 网关在自己的进程里读盘，再把字节直接交给控制平面（渲染进程
 *    根本碰不到盘，二进制也不走 JSON-RPC）；
 *  · `path`：桌面壳（`platform.readFileAt` / 按范围读，仍受主进程允许集合约束）；
 *  · `url`：页面自己 fetch。**这是纯静态 / 浏览器宿主唯一成立的那条**。
 *
 * 失败一律**返回**而不是抛：控制平面把它翻成 `invalid-argument` 之类，模型看到的
 * 是「太大了 / 认不出来 / 路径读不到」，而不是一句内部错误。
 */
export async function importMedia(req: ImportMediaRequest): Promise<ImportMediaOutcome> {
  const fail = (
    code: 'invalid-argument' | 'unsupported' | 'not-found',
    message: string,
  ): ImportMediaOutcome => ({ ok: false, code, message });

  const raw = req.bytes ?? null;
  if (raw && raw.byteLength > MAX_AGENT_IMPORT_BYTES) {
    return fail(
      'invalid-argument',
      tr('agent.media.importTooBig', {
        name: req.name ?? 'bytes',
        size: formatBytes(raw.byteLength),
        max: formatBytes(MAX_AGENT_IMPORT_BYTES),
      }),
    );
  }

  let name = req.name?.trim() || (req.path ? baseNameOf(req.path) : '') || (req.url ? baseNameOf(urlPathOf(req.url)) : '');
  if (!name) name = 'imported';

  const target: ImportTarget = {
    // 不给 trackId 也要建片段：`analyze_music` 要的是片段，不是素材。
    trackId: req.trackId ?? null,
    start: req.start ?? 0,
  };

  let file: File | null = null;
  /** 导入前的素材 id 集合：拿它判「复用已有素材」，不用再猜指纹。 */
  const before = new Set(appState.assets.ids());

  if (raw) {
    file = new File([raw as unknown as BlobPart], name);
  } else if (req.path) {
    const nodeFs = platform.fs;
    if (!nodeFs) {
      // 浏览器 / 纯静态：读不到本机路径。这不是「文件坏了」，是宿主没这个能力。
      return fail('unsupported', tr('agent.media.importNoPathHost', { path: req.path }));
    }
    const st = platform.statPath ? await platform.statPath(req.path).catch(() => null) : null;
    if (!st) {
      return fail('not-found', tr('agent.media.importNoPath', { path: req.path }));
    }
    if (st.size > MAX_AGENT_IMPORT_BYTES) {
      return fail(
        'invalid-argument',
        tr('agent.media.importTooBig', { name, size: formatBytes(st.size), max: formatBytes(MAX_AGENT_IMPORT_BYTES) }),
      );
    }
    /*
     * 视频不整份读：桌面壳有按范围读的能力，`importLinkedPath` 会把它接成
     * linked 素材（解码 seek 读、保存流式写）。这里直接走它，省掉一次全量读。
     */
    if (kindOfFile(name, '') === 'video' && platform.readPath) {
      return settled(await importLinkedPath('video', name, req.path, st.size, target), name, before);
    }
    const bytes = platform.readFileAt ? await platform.readFileAt(req.path).catch(() => null) : null;
    if (!bytes) return fail('not-found', tr('agent.media.importNoPath', { path: req.path }));
    file = new File([bytes as unknown as BlobPart], name);
  } else if (req.url) {
    let res: Response;
    try {
      res = await fetch(req.url, { redirect: 'follow' });
    } catch (e) {
      return fail('invalid-argument', tr('agent.media.importFetchFailed', { url: req.url, detail: msgOf(e) }));
    }
    if (!res.ok) {
      return fail('invalid-argument', tr('agent.media.importFetchFailed', { url: req.url, detail: `HTTP ${res.status}` }));
    }
    const len = Number(res.headers.get('content-length') ?? 0);
    if (Number.isFinite(len) && len > MAX_AGENT_IMPORT_BYTES) {
      return fail(
        'invalid-argument',
        tr('agent.media.importTooBig', { name, size: formatBytes(len), max: formatBytes(MAX_AGENT_IMPORT_BYTES) }),
      );
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_AGENT_IMPORT_BYTES) {
      return fail(
        'invalid-argument',
        tr('agent.media.importTooBig', { name, size: formatBytes(bytes.byteLength), max: formatBytes(MAX_AGENT_IMPORT_BYTES) }),
      );
    }
    // 名字里的扩展名决定类型（`kindOfFile` 用它），所以缺省名要留一份能看出来的。
    if (!req.name?.trim()) name = nameFromUrl(req.url) || name;
    file = new File([bytes as unknown as BlobPart], name, { type: res.headers.get('content-type') ?? '' });
  }

  if (!file) return fail('invalid-argument', tr('agent.media.needSource'));

  /*
   * `path` 一律传 null = 按**字节复制进工程**（不是 linked）：agent 导入的那份
   * 文件不该成为工程的外部依赖 —— 用户可能下一秒就把源文件挪走。视频那一支已经
   * 单独走了 linked（它本来就不整份读）。
   */
  const done = await importOne(file, null, target);
  return settled(done, name, before);
}

/** 把 `importOne` 的结果翻成 agent 看到的视图。 */
function settled(done: ImportOutcome, name: string, before?: Set<string>): ImportMediaOutcome {
  if (done === 'subtitle') {
    return {
      ok: false,
      code: 'invalid-argument',
      message: tr('agent.media.importSubtitle', { name }),
    };
  }
  if (done === 'plugin') {
    return {
      ok: false,
      code: 'invalid-argument',
      message: tr('agent.media.importBadFile', { name }),
    };
  }
  if (!done) {
    return {
      ok: false,
      code: 'invalid-argument',
      message: tr('agent.media.importBadFile', { name }),
    };
  }
  const declared = appState.store.project.assets[done.assetId];
  // 时长只有音频 / 视频有；图片的 `durationSec` 字段根本不存在。
  const timed = declared?.kind === 'audio' || declared?.kind === 'video';
  return {
    ok: true,
    view: {
      assetId: done.assetId,
      clipId: done.clipId,
      kind: done.kind,
      name: declared?.name ?? name,
      bytes: appState.assets.size(done.assetId) ?? 0,
      end: done.end,
      durationSec: timed ? (declared.durationSec ?? null) : null,
      reused: before ? before.has(done.assetId) : false,
    },
  };
}

/** 路径 / URL 的最后一段，去掉查询串。 */
function baseNameOf(s: string): string {
  const clean = s.split(/[?#]/)[0]!.replace(/[\\/]+$/, '');
  const i = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return (i >= 0 ? clean.slice(i + 1) : clean).trim();
}

function urlPathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * 从 URL 猜一个带扩展名的文件名。
 *
 * 签名 URL（`?X-Amz-...`）与 CDN 路径常常没有扩展名，而 `kindOfFile` 只看扩展名
 * —— 猜不出来就该让 `name` 参数说话，别在这里硬塞一个 `.bin`。
 */
function nameFromUrl(url: string): string {
  const base = baseNameOf(urlPathOf(url));
  if (!/\.[a-z0-9]{2,5}$/i.test(base)) return '';
  try {
    return decodeURIComponent(base);
  } catch {
    // 百分号被截断的 URL（少见）不该让整次导入失败，原样用。
    return base;
  }
}

function msgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
