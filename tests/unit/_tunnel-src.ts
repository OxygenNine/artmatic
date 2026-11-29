/**
 * 在 vitest 里求值 three 程序源码。
 *
 * three 片段没有模块系统（`new Function` 里跑），所以这些文件既不能被 import，
 * 也不能被 `?raw` 之外的 loader 处理。单测直接读同一份文件、拼起来求值 ——
 * **与运行时是同一份文本**，不存在「测试里的实现」和「跑起来的实现」两份。
 *
 * 只拼前三个（纯函数）。`index.js` 依赖 THREE 与 document，由 e2e 覆盖。
 */

import { readFileSync } from 'node:fs';

const DIR = new URL('../../src/algos/three-programs/tunnel/', import.meta.url);

/** `dna.js` → `section.js` → `geometry.js`，顺序即依赖顺序。 */
const PURE = ['dna.js', 'section.js', 'pattern.js', 'geometry.js'] as const;

export function tunnelSource<T = Record<string, unknown>>(names: readonly string[]): T {
  const text = PURE.map((f) => readFileSync(new URL(f, DIR), 'utf8')).join('\n');
  return new Function(`${text}\n;return { ${names.join(', ')} };`)() as unknown as T;
}

export const TUNNEL_PURE_FILES = PURE;
