/**
 * gen-demo-project.mjs — 把 `createDemoProject()` 导出成
 * `src/demo/builtin-default/project.json`。
 *
 * 工厂是唯一真源，JSON 是它落进范例库的形式；工厂的 id 全是固定的，所以
 * 两次导出逐字节一致。单测（`tests/unit/demo-library.test.ts`）会直接比
 * 文件文本与 `demoProjectJson()` —— 改了工厂却没重跑这个脚本就会变红。
 *
 * 为什么要 Vite SSR 构建：`createDemoProject()` 走 `i18n/index.svelte.ts` 与
 * 排版文档模型（`.svelte.ts` runes / 无扩展名相对 import），裸 Node 进不去。
 * 与 `scripts/cli.mjs`、`scripts/gen-llm-routes.mjs` 同一手法。
 *
 *   pnpm run gen:demo-project
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = realpathSync.native(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(REPO_ROOT, 'src', 'demo', 'builtin-default', 'project.json');
const CACHE = join(REPO_ROOT, 'node_modules', '.cache', 'artmatic-demo-project');

const { build } = await import('vite');
const { svelte } = await import('@sveltejs/vite-plugin-svelte');

await build({
  configFile: false,
  root: REPO_ROOT,
  logLevel: 'warn',
  plugins: [svelte()],
  build: {
    ssr: join(REPO_ROOT, 'src', 'core', 'demo-project.ts'),
    outDir: CACHE,
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    sourcemap: false,
    rollupOptions: { output: { entryFileNames: 'demo-project.mjs' } },
  },
});

const mod = await import(pathToFileURL(join(CACHE, 'demo-project.mjs')).href);
if (typeof mod.demoProjectJson !== 'function') {
  process.stderr.write('[demo-project] 入口没有导出 demoProjectJson()\n');
  process.exit(1);
}
const text = mod.demoProjectJson();
mkdirSync(join(REPO_ROOT, 'src', 'demo', 'builtin-default'), { recursive: true });

let prev = null;
try {
  prev = readFileSync(OUT, 'utf8');
} catch {
  // 首次生成 / 文件被删掉：照常写。
}
if (prev !== text) writeFileSync(OUT, text);

process.stdout.write(
  `[demo-project] builtin-default/project.json ${prev === text ? 'unchanged' : 'written'} (${text.length} chars)\n`,
);
