/**
 * gen-api.mjs — 用 TypeDoc 从 `src/core` 与 `src/agent` 生成 Starlight 能吃下的 Markdown。
 *
 * 跑三次而不是一次：`core/` 是平铺文件（没有桶文件，也不打算为了文档新建一个），
 * `agent/` 有两个公共桶，而双入口会让 `agent/index.ts` 与项目首页撞名。
 * 一次跑只能选一种 entryPointStrategy。
 *
 * frontmatter 自己注入：Starlight 的 docsSchema 要求每页有 `title`。
 * 文件头在 generateOutputs 之后统一处理（见 scripts/api-heads.mjs）：
 * 靠页面事件注入会让同一段文件头在一个页面里出现 2–6 次。
 */
import { Application, TSConfigReader, TypeDocReader } from 'typedoc';
import { MarkdownPageEvent } from 'typedoc-plugin-markdown';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  collectHeads,
  publicHead,
  stripHeads,
  demoteHeadings,
  insertAfterFrontmatter,
} from './api-heads.mjs';

/** 相对 `site/` 解析。 */
const sitePath = (p) => fileURLToPath(new URL(p, new URL('..', import.meta.url)));
/** TypeDoc 的 entryPoints 走 glob 解析，Windows 的反斜杠会被当成转义符。 */
const posix = (p) =>
  typeof p === 'string' ? p.replace(/\\/g, '/') : { ...p, path: p.path.replace(/\\/g, '/') };

async function run({ label, title, entryPoints, entryPointStrategy }) {
  const app = await Application.bootstrapWithPlugins(
    {
      entryPoints: entryPoints.map(posix),
      entryPointStrategy,
      tsconfig: sitePath('./tsconfig.typedoc.json'),
      out: sitePath(`./src/content/docs/api/${label}`),
      plugin: ['typedoc-plugin-markdown', 'typedoc-plugin-frontmatter'],
      router: 'module',
      entryFileName: 'index',
      readme: 'none',
      hideBreadcrumbs: true,
      // 标题由 Starlight 的 <PageTitle> 渲染，这里再出一个 H1 会变成「标题下面又是标题」
      hidePageTitle: true,
      // 页头是 `**artmatic** • …` 的面包屑，对读者没意义
      hidePageHeader: true,
      // 每个成员下面一行「Defined in: xxx.ts:16」会把页面撑成两倍长，
      // 而页名本身就是文件名，来源是透明的
      disableSources: true,
      includeHierarchySummary: false,
      cleanOutputDir: true,
      // 设计理由写在 @remarks 里：留在代码 / IDE hover，不进 API 页。
      // excludeTags 会覆盖默认值，所以默认那 7 个要一并列出。
      excludeTags: [
        '@override', '@virtual', '@privateRemarks', '@satisfies',
        '@overload', '@inline', '@inlineType', '@remarks',
      ],
      /*
       * 入口 program 之外的诊断（`__APP_VERSION__` 与两个第三方 shim）来自
       * ambient .d.ts 没被算进 program，不影响公开签名。真正的类型门禁在根目录的
       * svelte-check，这里不为它挡路。
       */
      skipErrorChecking: true,
    },
    [new TypeDocReader(), new TSConfigReader()],
  );

  app.renderer.on(MarkdownPageEvent.BEGIN, (page) => {
    page.frontmatter = {
      ...(page.frontmatter ?? {}),
      title: page.model.isProject() ? title : page.model.name,
    };
  });

  const project = await app.convert();
  if (!project) throw new Error(`TypeDoc 转换失败：${label}`);
  await app.generateOutputs(project);
  console.log(`api/${label}  ${project.children?.length ?? 0} 个导出`);
}

const coreDir = sitePath('../src/core');

await run({
  label: 'core',
  title: 'core',
  entryPoints: [coreDir],
  entryPointStrategy: 'expand',
});

/*
 * agent 分两次单入口跑，而不是一次双入口：
 * 双入口时 `agent/index.ts` 的模块名会取成 `index`，与项目首页的 `index.md`
 * 撞名，插件只好写出 `index-1.md`。单入口时模块被内联进项目，一页一个文件，
 * 标题由 `title` 定。
 */
await run({
  label: 'agent',
  title: '控制面',
  entryPoints: [sitePath('../src/agent/index.ts')],
  entryPointStrategy: 'resolve',
});

await run({
  label: 'agent/llm',
  title: 'LLM 运行时',
  entryPoints: [sitePath('../src/agent/llm/index.ts')],
  entryPointStrategy: 'resolve',
});

/* 三次输出都落盘之后再去重：每页只留一份文件头，且只留契约内容。 */
function countRemarks(dir) {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) n += countRemarks(p);
    else if (entry.name.endsWith('.ts')) n += (readFileSync(p, 'utf8').match(/@remarks/g) ?? []).length;
  }
  return n;
}

const heads = collectHeads();
const dropped = [];
for (const { label, page, doc } of heads) {
  if (!existsSync(page)) continue;
  const { text, dropped: sections } = publicHead(doc);
  const cleaned = demoteHeadings(stripHeads(readFileSync(page, 'utf8'), [doc]));
  writeFileSync(page, insertAfterFrontmatter(cleaned, text));
  if (sections.length) dropped.push(`${label}  ${sections.join(' / ')}`);
}
const remarks = countRemarks(sitePath('../src/core')) + countRemarks(sitePath('../src/agent'));
console.log(`api heads  ${heads.length} 页；${remarks} 处 @remarks 留在代码里，${dropped.length} 页有设计小节`);
if (dropped.length) console.log(dropped.join('\n'));
