/**
 * api-heads.mjs — 文件头注释 → API 页摘要的文本变换。
 * 生成链路与构建门禁共用这一份。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** core 的项目首页没有对应源文件，摘要只能手给。 */
export const CORE_INTRO =
  '纯 TS 内核：数据模型、曲线求值、命令栈、片段几何、容量预算、位掩码、颜色。\n' +
  '不碰 DOM / WebGL，可以单独跑测试。';

/** 源文件开头的块注释，去掉每行的 ` * ` 前缀。 */
export function leadingDoc(file) {
  let src;
  try {
    src = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const match = src.match(/^\s*\/\*\*([\s\S]*?)\*\//);
  if (!match) return null;
  const body = match[1]
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .trim();
  return body || null;
}

/**
 * API 页只收第一个 `##` 之前的模块摘要。
 * JSDoc 里的 `##` 是设计文档的小节，与 TypeDoc 的结构章节同级会混进目录。
 * 被移出的标题一并返回，由调用方打印。
 */
export function publicHead(doc) {
  if (!doc) return { text: '', dropped: [] };
  const at = doc.search(/^##\s/m);
  if (at < 0) return { text: doc.trim(), dropped: [] };
  return {
    text: doc.slice(0, at).trim(),
    dropped: [...doc.slice(at).matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()),
  };
}

/** 删掉页面里所有完整的文件头出现，压掉留下的空行。 */
export function stripHeads(contents, heads) {
  // TypeDoc 在 Windows 写 CRLF，而 leadingDoc 产出的串是 LF —— 不归一就只剩自己注入的那份能匹配。
  let out = contents.replace(/\r\n/g, '\n');
  for (const head of heads) {
    if (head) out = out.split(head.replace(/\r\n/g, '\n')).join('');
  }
  return out.replace(/\n{3,}/g, '\n\n');
}

/** 插在 frontmatter 之后 —— 放在 `---` 前面会让整个 frontmatter 失效。 */
export function insertAfterFrontmatter(contents, block) {
  if (!block) return contents;
  if (!contents.startsWith('---')) return `${block}\n\n${contents}`;
  const fence = contents.indexOf('\n---', 3);
  if (fence < 0) return `${block}\n\n${contents}`;
  const lineEnd = contents.indexOf('\n', fence + 4);
  if (lineEnd < 0) return `${contents}\n\n${block}`;
  return `${contents.slice(0, lineEnd + 1)}\n${block}\n${contents.slice(lineEnd + 1)}`;
}

/** 页面 → 它该保留的那一份文件头。相对 site/scripts/ 解析。 */
export function collectHeads() {
  const path = (u) => fileURLToPath(u);
  const coreDir = path(new URL('../../src/core/', import.meta.url));
  const entries = [];
  for (const file of readdirSync(coreDir).filter((f) => f.endsWith('.ts'))) {
    const id = file.replace(/\.ts$/, '');
    const doc = leadingDoc(`${coreDir}/${file}`);
    if (doc) {
      entries.push({
        label: `core/${id}`,
        page: path(new URL(`../src/content/docs/api/core/${id}.md`, import.meta.url)),
        doc,
      });
    }
  }
  entries.push({
    label: 'core/index',
    page: path(new URL('../src/content/docs/api/core/index.md', import.meta.url)),
    doc: CORE_INTRO,
  });
  for (const [label, src] of [
    ['agent/index', '../../src/agent/index.ts'],
    ['agent/llm/index', '../../src/agent/llm/index.ts'],
  ]) {
    const doc = leadingDoc(path(new URL(src, import.meta.url)));
    if (doc) {
      entries.push({
        label,
        page: path(new URL(`../src/content/docs/api/${label}.md`, import.meta.url)),
        doc,
      });
    }
  }
  return entries;
}
