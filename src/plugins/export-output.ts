/**
 * export-output.ts — 插件导出的路径净化与流式输出实现（纯 TS，可脱离 DOM 单测）。
 */

import { Zip, ZipPassThrough } from 'fflate';
import type { SaveStream } from '../platform/types';
import { resolveDir, writeBytesAtomic, type FsDirHandle } from '../project/fs';
import type {
  PluginExportEntry,
  PluginExportOutput,
  PluginExportOutputMode,
} from './api-types';

/** 校验并拆解插件导出包内/目录内相对路径，禁止绝对路径、盘符与 '..'。 */
export function sanitizeExportRelPath(raw: string): string[] {
  if (typeof raw !== 'string') throw new Error('Invalid export path');
  if (raw.includes('\0')) throw new Error(`Invalid export path: ${raw}`);
  const normalized = raw.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/')) {
    throw new Error(`Absolute or empty export path rejected: ${raw}`);
  }
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Drive-prefixed export path rejected: ${raw}`);
  }
  const parts = normalized.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new Error(`Illegal path segment in export path: ${raw}`);
    }
    out.push(part);
  }
  if (out.length === 0) throw new Error(`Empty export path: ${raw}`);
  return out;
}

async function dataToBytes(data: Blob | Uint8Array | string): Promise<Uint8Array> {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(await data.arrayBuffer());
}

export function throwIfExportAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const err = new Error('Export cancelled');
    err.name = 'AbortError';
    throw err;
  }
}

export interface PreparedExportTarget {
  output: PluginExportOutput;
  finalize(): Promise<void>;
  abort(): Promise<void>;
}

/**
 * 构建 `PluginExportOutput`：
 * - `mode === 'file'`：仅允许 `writeFile`，走 `stream` 或 `onDownload` 回退；
 * - `mode === 'zip'`：仅允许 `writeZip`，走 fflate 增量流式打包；
 * - `mode === 'directory'`：仅允许 `writeDirectory`，逐项原子写入预选目录。
 */
export function createExportOutput(opts: {
  mode: PluginExportOutputMode;
  signal: AbortSignal;
  stream?: SaveStream | null;
  dir?: FsDirHandle | null;
  onDownload?: (blob: Blob, filename: string) => Promise<void>;
}): PreparedExportTarget {
  const { mode, signal, stream = null, dir = null, onDownload } = opts;
  let closed = false;
  let aborted = false;

  const ensureMode = (want: PluginExportOutputMode): void => {
    if (mode !== want) {
      throw new Error(`Output mode mismatch: target is "${mode}", cannot call "${want}" writer`);
    }
  };

  const output: PluginExportOutput = {
    get mode() {
      return mode;
    },

    async writeFile(name: string, data: Blob | Uint8Array | string): Promise<void> {
      ensureMode('file');
      throwIfExportAborted(signal);
      const bytes = await dataToBytes(data);
      throwIfExportAborted(signal);
      if (stream) {
        await stream.write(bytes);
        await stream.close();
        closed = true;
        return;
      }
      if (!onDownload) throw new Error('No download handler configured');
      const safeName = sanitizeExportRelPath(name).join('_');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      await onDownload(new Blob([copy]), safeName);
      closed = true;
    },

    async writeZip(
      name: string,
      entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
    ): Promise<void> {
      ensureMode('zip');
      throwIfExportAborted(signal);
      const chunks: Uint8Array[] = [];
      let writes: Promise<void> = Promise.resolve();
      let zipErr: unknown = null;

      const zip = new Zip((err, chunk) => {
        if (err) {
          zipErr = err;
          return;
        }
        if (chunk.length === 0) return;
        const copy = chunk.slice();
        if (stream) {
          writes = writes.then(() => stream.write(copy));
        } else {
          chunks.push(copy);
        }
      });

      const handleEntry = async (entry: PluginExportEntry): Promise<void> => {
        throwIfExportAborted(signal);
        const rel = sanitizeExportRelPath(entry.path).join('/');
        const bytes = await dataToBytes(entry.data);
        throwIfExportAborted(signal);
        const item = new ZipPassThrough(rel);
        zip.add(item);
        item.push(bytes, true);
        if (stream) await writes;
        if (zipErr) throw zipErr;
      };

      if (Symbol.asyncIterator in entries) {
        for await (const entry of entries as AsyncIterable<PluginExportEntry>) {
          await handleEntry(entry);
        }
      } else {
        for (const entry of entries as Iterable<PluginExportEntry>) {
          await handleEntry(entry);
        }
      }

      throwIfExportAborted(signal);
      zip.end();
      if (stream) {
        await writes;
        if (zipErr) throw zipErr;
        await stream.close();
        closed = true;
        return;
      }
      if (zipErr) throw zipErr;
      if (!onDownload) throw new Error('No download handler configured');
      const safeName = sanitizeExportRelPath(name).join('_');
      const finalName = safeName.toLowerCase().endsWith('.zip') ? safeName : `${safeName}.zip`;
      const parts = chunks.map((c) => {
        const ab = new ArrayBuffer(c.byteLength);
        new Uint8Array(ab).set(c);
        return ab;
      });
      await onDownload(new Blob(parts, { type: 'application/zip' }), finalName);
      closed = true;
    },

    async writeDirectory(
      entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
    ): Promise<void> {
      ensureMode('directory');
      if (!dir) throw new Error('No export directory selected');
      throwIfExportAborted(signal);

      const writeOne = async (entry: PluginExportEntry): Promise<void> => {
        throwIfExportAborted(signal);
        const segments = sanitizeExportRelPath(entry.path);
        const fileName = segments.pop()!;
        const targetDir = segments.length > 0 ? await resolveDir(dir, segments, true) : dir;
        const bytes = await dataToBytes(entry.data);
        throwIfExportAborted(signal);
        await writeBytesAtomic(targetDir, fileName, bytes, { verify: false });
      };

      if (Symbol.asyncIterator in entries) {
        for await (const entry of entries as AsyncIterable<PluginExportEntry>) {
          await writeOne(entry);
        }
      } else {
        for (const entry of entries as Iterable<PluginExportEntry>) {
          await writeOne(entry);
        }
      }
      closed = true;
    },
  };

  return {
    output,
    async finalize(): Promise<void> {
      if (stream && !closed && !aborted) {
        await stream.close();
        closed = true;
      }
    },
    async abort(): Promise<void> {
      if (aborted || closed) return;
      aborted = true;
      await stream?.abort().catch(() => {});
    },
  };
}
