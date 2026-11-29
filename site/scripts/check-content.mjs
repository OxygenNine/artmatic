/**
 * check-content.mjs — 生成物缺失时把构建变成红色。
 *
 * Starlight 的 `autogenerate` 指向一个空目录时**静默**产出一个空侧栏分组，
 * 站点照样能构建、能部署，只是 API 那一栏整个消失。手写 `slug` 能报错，
 * 但 slug 列表得跟着 TypeDoc 的文件名走，不现实。
 *
 * 所以门槛放在这里：数量对不上就退出码 1。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectHeads, AUTO_SECTION_RE } from './api-heads.mjs';

const dir = (p) => fileURLToPath(new URL(p, new URL('..', import.meta.url)));

const EXPECT = [
  ['src/content/docs/api/core', 20],
  ['src/content/docs/api/agent', 2],
];

/** 递归数 .md：agent 那一栏的 LLM 运行时是子目录。 */
function countMd(root) {
  let n = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countMd(`${root}/${entry.name}`);
    else if (entry.name.endsWith('.md')) n += 1;
  }
  return n;
}

const problems = [];
for (const [path, min] of EXPECT) {
  const full = dir(path);
  if (!existsSync(full)) {
    problems.push(`${path} 不存在`);
    continue;
  }
  const count = countMd(full);
  if (count < min) problems.push(`${path} 只有 ${count} 个 .md，至少应有 ${min} 个`);
}

/* 每页的文件头只能有一份；注入逻辑靠页面事件时会出现 2–6 份。 */
for (const { label, page, doc } of collectHeads()) {
  if (!existsSync(page)) continue;
  const body = readFileSync(page, 'utf8');
  const first = doc.split('\n').find((line) => line.trim());
  const n = body.split(first).length - 1;
  if (n !== 1) problems.push(`${label} 的文件头出现 ${n} 次（应为 1）`);
  if (body.includes('@remarks')) problems.push(`${label} 泄漏了 @remarks`);
}

/* JSDoc 的 ## 已在注入时降级成粗体，API 页的 ## 只该是 TypeDoc 的结构章节。 */
function strayHeadings(root) {
  const found = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const p = `${root}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...strayHeadings(p));
    } else if (entry.name.endsWith('.md')) {
      readFileSync(p, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (line.startsWith('## ') && !AUTO_SECTION_RE.test(line)) found.push(`${p}:${i + 1} ${line}`);
      });
    }
  }
  return found;
}
const apiRoot = dir('src/content/docs/api');
if (existsSync(apiRoot)) {
  const stray = strayHeadings(apiRoot);
  if (stray.length) problems.push(`API 页还有 ${stray.length} 个 JSDoc 的 ## 标题：\n    - ${stray.slice(0, 8).join('\n    - ')}`);
}

if (problems.length) {
  console.error('生成物不完整：\n  - ' + problems.join('\n  - '));
  console.error('\n先跑 `pnpm run gen:api`（或整条 `pnpm run gen`）。');
  process.exit(1);
}

console.log('content check  API 生成物在位');
