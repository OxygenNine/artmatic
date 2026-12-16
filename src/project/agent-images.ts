/**
 * agent-images.ts — `<工程>/agent/images/<id>.png` 的读写。
 *
 * Agent 工具渲染出来的图片会登记成 `artmatic-image://<id>`（见
 * `agent/llm/image-store.ts`）；这里只负责把那份字节落到工程目录里，
 * 让地址在对话结束后仍然可读。没有工程目录时调用方走内存副本。
 */

import { readBytesIfExists, resolveDir, writeBytesAtomic, type FsDirHandle } from './fs';
import { AGENT_DIR, AGENT_IMAGES_DIR, safeAssetId } from './layout';

function imageFileName(id: string): string {
  return `${safeAssetId(id, 'image')}.png`;
}

async function imagesDir(dir: FsDirHandle, create: boolean): Promise<FsDirHandle | null> {
  try {
    return await resolveDir(dir, [AGENT_DIR, AGENT_IMAGES_DIR], create);
  } catch {
    return null;
  }
}

export async function writeAgentImage(dir: FsDirHandle, id: string, bytes: Uint8Array): Promise<boolean> {
  const adir = await imagesDir(dir, true);
  if (!adir) return false;
  await writeBytesAtomic(adir, imageFileName(id), bytes);
  return true;
}

export async function readAgentImage(dir: FsDirHandle, id: string): Promise<Uint8Array | null> {
  const adir = await imagesDir(dir, false);
  if (!adir) return null;
  return readBytesIfExists(adir, imageFileName(id));
}
