/**
 * thumb-assets.ts — 特效选择器的缩略图入口。
 *
 * URL 索引与 Agent 拼图共用 `assets/thumbnails.ts` 一份（glob 只在那里写一次）；
 * 这里只保留选择器用的旧名字（`thumbUrl` / `thumbAssetIds`）。
 */

export {
  effectThumbUrl as thumbUrl,
  effectThumbAssetIds as thumbAssetIds,
} from '../../assets/thumbnails';
