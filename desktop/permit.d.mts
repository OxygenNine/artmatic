/**
 * `desktop/permit.mjs` 的类型声明。
 *
 * 那个文件是裸 JS（Electron 主进程直接 import，不过打包器），所以类型写在这里 ——
 * 与 `scripts/capacity.d.mts` 同一个理由。
 */

/** 账本里的文件路径上限。 */
export const MAX_FILES: number;

export interface PermitData {
  roots: string[];
  files: string[];
}

export function parsePermit(raw: string | undefined): PermitData;

export function serializePermit(input: {
  roots: readonly string[];
  files: readonly string[];
  maxFiles?: number;
}): string;

/** 落盘用的 `node:fs` 子集（测试注入假的）。 */
export interface PermitIo {
  readFileSync(file: string, encoding: string): string;
  writeFileSync(file: string, data: string): void;
  mkdirSync(dir: string, options: { recursive: boolean }): void;
  dirname(file: string): string;
}

export class PermitBook {
  constructor(file: string, io: PermitIo);
  readonly file: string;
  readonly roots: Set<string>;
  readonly files: Set<string>;
  hydrate(): this;
  save(log?: (e: unknown) => void): void;
  isRoot(abs: string): boolean;
  isFile(abs: string): boolean;
  rememberRoot(abs: string): boolean;
  forgetRoot(abs: string): boolean;
  rememberFile(abs: string): boolean;
}
