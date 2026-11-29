import test from 'node:test';
import assert from 'node:assert/strict';
import { publicHead, stripHeads, insertAfterFrontmatter, collectHeads } from './api-heads.mjs';

const DOC = [
  'expr.ts — 调制器表达式：AST、解析、打印、求值。',
  '',
  '**AST 是唯一真源**，积木是它的编辑视图。',
  '',
  '## 全部闭式（硬约束 1.3）',
  '',
  '求值只依赖 `t` / `beat` / 种子。',
  '',
  '## 为什么自己写解析器',
  '',
  '通用库会在不认识的地方静默丢弃。',
].join('\n');

test('publicHead 只留第一个 ## 之前的摘要', () => {
  const { text, dropped } = publicHead(DOC);
  assert.equal(text, 'expr.ts — 调制器表达式：AST、解析、打印、求值。\n\n**AST 是唯一真源**，积木是它的编辑视图。');
  assert.deepEqual(dropped, ['全部闭式（硬约束 1.3）', '为什么自己写解析器']);
});

test('publicHead 没有 ## 时原样返回', () => {
  const { text, dropped } = publicHead('time.ts — 拍网格与时间换算。\n\nADR-002：offset 是独立参数。');
  assert.match(text, /^time\.ts/);
  assert.match(text, /ADR-002/);
  assert.deepEqual(dropped, []);
});

test('stripHeads 删掉所有重复并压掉多余空行', () => {
  const page = ['---', 'title: expr', '---', '', DOC, '', DOC, '', '', '## Interfaces', '', DOC].join('\n');
  const out = stripHeads(page, [DOC]);
  assert.equal(out.split(DOC).length - 1, 0);
  assert.match(out, /^---\ntitle: expr\n---/);
  assert.match(out, /## Interfaces/);
  assert.doesNotMatch(out, /\n{3,}/);
});

test('stripHeads 处理 CRLF 页面', () => {
  const crlf = ['---', 'title: expr', '---', '', ...DOC.split('\n'), '', ...DOC.split('\n'), '', '## Interfaces'].join('\r\n');
  const out = stripHeads(crlf, [DOC]);
  assert.equal(out.split(DOC).length - 1, 0);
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
