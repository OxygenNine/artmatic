import test from 'node:test';
import assert from 'node:assert/strict';
import {
  publicHead, stripRemarks, stripHeads, demoteHeadings,
  insertAfterFrontmatter, collectHeads,
} from './api-heads.mjs';

const CONTRACT = [
  'expr.ts — 调制器表达式：AST、解析、打印、求值。',
  '',
  '**AST 是唯一真源**，积木是它的编辑视图。',
  '',
  '## 全部闭式（硬约束 1.3）',
  '',
  '求值只依赖 `t` / `beat` / 种子。',
  '',
  '## 数值口径',
  '',
  '`t` 是绝对秒。',
].join('\n');

const DESIGN = [
  '',
  '@remarks',
  '',
  '## 为什么自己写解析器',
  '',
  '通用库会在不认识的地方静默丢弃。',
  '',
  '## 三条刻意的取舍',
  '',
  '取舍的内容。',
].join('\n');

const DOC = `${CONTRACT}\n${DESIGN}`;

test('publicHead 保留契约章节并把 ## 降级为粗体', () => {
  const { text } = publicHead(CONTRACT);
  assert.match(text, /^\*\*全部闭式（硬约束 1\.3）\*\*$/m);
  assert.match(text, /^\*\*数值口径\*\*$/m);
  assert.doesNotMatch(text, /^##\s/m);
  assert.match(text, /`t` 是绝对秒。/);
});

test('publicHead 剥掉 @remarks 并返回被移出的标题', () => {
  const { text, dropped } = publicHead(DOC);
  assert.doesNotMatch(text, /为什么自己写解析器/);
  assert.doesNotMatch(text, /@remarks/);
  assert.match(text, /求值只依赖/);
  assert.deepEqual(dropped, ['为什么自己写解析器', '三条刻意的取舍']);
});

test('stripRemarks 只取 @remarks 之前的文本', () => {
  assert.equal(stripRemarks(DOC), CONTRACT);
  assert.equal(stripRemarks(CONTRACT), CONTRACT);
  assert.equal(stripRemarks(null), '');
});

test('demoteHeadings 降级 JSDoc 小节，不碰代码块与结构章节', () => {
  const md = [
    '## 边界', '', '## Interfaces', '', '```', '## 用户标注的片段', '```', '', '## 规则',
  ].join('\n');
  const out = demoteHeadings(md);
  assert.match(out, /^\*\*边界\*\*$/m);
  assert.match(out, /^## Interfaces$/m);
  assert.match(out, /^## 用户标注的片段$/m);
  assert.match(out, /^\*\*规则\*\*$/m);
});

test('stripHeads 删掉完整文件头与 TypeDoc 渲染的剥 remarks 版本', () => {
  const page = ['---', 'title: expr', '---', '', DOC, '', CONTRACT, '', '## Interfaces', '', DOC].join('\n');
  const out = stripHeads(page, [DOC]);
  assert.doesNotMatch(out, /expr\.ts — 调制器表达式/);
  assert.match(out, /^---\ntitle: expr\n---/);
  assert.match(out, /## Interfaces/);
  assert.doesNotMatch(out, /\n{3,}/);
});

test('stripHeads 处理 CRLF 页面', () => {
  const crlf = ['---', 'title: expr', '---', '', ...DOC.split('\n'), '', ...DOC.split('\n'), '', '## Interfaces'].join('\r\n');
  const out = stripHeads(crlf, [DOC]);
  assert.doesNotMatch(out, /为什么自己写解析器/);
  assert.match(out, /## Interfaces/);
  assert.doesNotMatch(out, /\r/);
});

test('insertAfterFrontmatter 把内容放在 frontmatter 之后', () => {
  const out = insertAfterFrontmatter('---\ntitle: x\n---\n\n## Interfaces\n', '摘要');
  assert.match(out, /^---\ntitle: x\n---\n\n摘要\n/);
  assert.match(out, /## Interfaces/);
});

test('insertAfterFrontmatter 无 frontmatter 时插到开头', () => {
  assert.match(insertAfterFrontmatter('## Interfaces\n', '摘要'), /^摘要\n\n## Interfaces/);
  assert.equal(insertAfterFrontmatter('## Interfaces\n', ''), '## Interfaces\n');
});

test('collectHeads 覆盖全部 core 页与两个 agent 入口', () => {
  const heads = collectHeads();
  assert.ok(heads.length >= 40);
  assert.ok(heads.some((h) => h.label === 'core/index'));
  assert.ok(heads.some((h) => h.label === 'agent/llm/index'));
});
