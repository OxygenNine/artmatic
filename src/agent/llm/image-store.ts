/**
 * image-store.ts — Agent 产出的图片的**持久化地址**。
 *
 * 每张由工具返回的图（render_frame / 拼图 / ui_screenshot …）都登记成
 * `artmatic-image://<id>`：
 *
 *  - id 由**内容**派生（长度 + 指纹），同一张图重复渲染得到同一个地址；
 *  - 字节在内存里留一份，供本进程内的读取方（父会话注入 / 面板灯箱）立刻使用；
 *  - 同时经注入的 `storage.persist` 写到 `<工程>/agent/images/<id>.png` ——
 *    子代理在结果里引用这个地址时，父代理看到的是地址 + 图片本体，
 *    而不是一段必须靠猜测的 base64。
 *
 * 这一层刻意不 import `ui/` 或 `project/`：磁盘钩子由装配点（`agent-state`）
 * 注入，与 `ControlContext` 的其余接缝同一手法。
 */

export const AGENT_IMAGE_SCHEME = 'artmatic-image';

/** 内容键：长度 + 采样 FNV-1a（与 Files API 的去重同一思路，但这里纯函数化）。 */
function contentKey(image: AgentImageInput): string {
  const s = image.base64;
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(s.length / 64));
  for (let i = 0; i < s.length; i += step) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  for (let i = Math.max(0, s.length - 8); i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const mime = (image.mimeType || 'image/png').split('/').pop() ?? 'png';
  return `${mime}-${s.length}-${h.toString(36)}`;
}

function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const bin = atob(clean);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface AgentImageInput {
  base64: string;
  mimeType: string;
  caption?: string;
}

export interface AgentImageRecord extends AgentImageInput {
  id: string;
  url: string;
  caption: string;
}

export interface AgentImageStorage {
  /** 把图片字节写到持久介质（失败可忽略：地址仍在内存里有效）。 */
  persist?: (image: { id: string; url: string; bytes: Uint8Array; mimeType: string }) => Promise<void> | void;
  /** 内存里没有时从持久介质按 id 读回。 */
  load?: (id: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;
}

const records = new Map<string, AgentImageRecord>();
let storage: AgentImageStorage = {};

/** 装配点注入持久化实现。 */
export function setAgentImageStorage(next: AgentImageStorage): void {
  storage = next;
}

/** 地址里的 id：内容键清洗成 URL / 文件名都能用的字符。 */
function idOf(image: AgentImageInput): string {
  return contentKey(image).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
}

export function agentImageUrl(id: string): string {
  return `${AGENT_IMAGE_SCHEME}://${id}`;
}

/** 登记一张图，返回带持久化地址的记录。同内容重复登记返回同一条。 */
export function registerAgentImage(input: AgentImageInput): AgentImageRecord {
  const id = idOf(input);
  const url = agentImageUrl(id);
  const existing = records.get(url);
  if (existing) return existing;
  const record: AgentImageRecord = {
    id,
    url,
    base64: input.base64,
    mimeType: input.mimeType || 'image/png',
    caption: input.caption ?? '',
  };
  records.set(url, record);
  if (storage.persist) {
    try {
      const bytes = base64ToBytes(record.base64);
      const pending = storage.persist({ id, url, bytes, mimeType: record.mimeType });
      if (pending && typeof (pending as Promise<void>).catch === 'function') {
        void (pending as Promise<void>).catch(() => undefined);
      }
    } catch {
      /* 持久化是加分项，失败不影响本次对话 */
    }
  }
  return record;
}

/** 取出合法的图片地址对应的记录；不认识 / 不是本 scheme 的返回 null。 */
export function agentImageByUrl(urlOrId: string): AgentImageRecord | null {
  const raw = urlOrId.trim();
  if (!raw) return null;
  if (raw.startsWith(`${AGENT_IMAGE_SCHEME}://`)) return records.get(raw) ?? null;
  if (!raw.includes('://')) return records.get(agentImageUrl(raw)) ?? null;
  return null;
}

/** 同步取内存副本（本进程内刚渲染的图一定在）。 */
export function resolveAgentImage(urlOrId: string): AgentImageRecord | null {
  return agentImageByUrl(urlOrId);
}

/** 内存没有时从持久介质读回。 */
export async function loadAgentImage(urlOrId: string): Promise<AgentImageRecord | null> {
  const hit = agentImageByUrl(urlOrId);
  if (hit) return hit;
  const raw = urlOrId.trim();
  const id = raw.startsWith(`${AGENT_IMAGE_SCHEME}://`) ? raw.slice(AGENT_IMAGE_SCHEME.length + 3) : raw;
  if (!id || id.includes('/') || !storage.load) return null;
  try {
    const got = await storage.load(id);
    if (!got) return null;
    const url = agentImageUrl(id);
    const record: AgentImageRecord = {
      id,
      url,
      base64: bytesToBase64(got.bytes),
      mimeType: got.mimeType || 'image/png',
      caption: '',
    };
    records.set(url, record);
    return record;
  } catch {
    return null;
  }
}

/** 清空内存表（单测用；不影响已落盘的文件）。 */
export function resetAgentImages(): void {
  records.clear();
}

function bytesToBase64(bytes: Uint8Array): string {
  let latin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    latin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(latin);
}

const URL_RE = /artmatic-image:\/\/[A-Za-z0-9._-]+/g;

/** 从任意文本里抠出图片地址（去重、保序）。 */
export function extractAgentImageUrls(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(URL_RE)) {
    const url = match[0];
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/**
 * 把图片地址写进工具结果文本：
 *  - 结果是 JSON 对象时，在 `data`（或顶层）加 `imageUrl` / `imageUrls`；
 *  - 其它文本原样在后面补一行。
 *
 * 这样模型在工具回执里就能读到「刚渲染的图有哪个地址」，而不是只能从图片消息
 * 别处猜 —— 子代理要引用它时必须先看得到它。
 */
export function attachImageRefs(text: string, images: readonly AgentImageRecord[]): string {
  if (!images.length) return text;
  const urls = images.map((i) => i.url);
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const top = parsed as Record<string, unknown>;
      const data =
        top.data && typeof top.data === 'object' && !Array.isArray(top.data)
          ? (top.data as Record<string, unknown>)
          : null;
      const target = data ?? top;
      if (urls.length === 1) {
        target.imageUrl = urls[0];
        if (images[0]?.caption) target.imageCaption = images[0].caption;
      } else {
        target.imageUrls = urls;
      }
      return JSON.stringify(top);
    }
  } catch {
    /* 非 JSON（help 正文之类）落到下面的追加形态 */
  }
  return `${text}\nimage${urls.length > 1 ? 's' : ''}: ${urls.join(' ')}`;
}
