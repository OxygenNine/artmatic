/**
 * agent-providers.spec.ts — 换一家之后**真的换了协议**。
 *
 * 单测已经钉住了序列化与归约（`agent-protocol.test.ts`）。这里只验三件
 * 单测看不到的事：
 *
 *  1. 面板切到 Anthropic 之后，请求打的是 `/v1/messages`、带 `x-api-key` 与
 *     `anthropic-version`、`system` 在顶层 —— 以及**没有**任何请求漏去
 *     `/chat/completions`（`syncConfig` 漏写 providerId 就是这个形状）。
 *  2. 用工具的第二轮请求里，`thinking` 块带着上一轮的 `signature` 回来了。
 *     丢了它第一轮完全正常，**第二轮才 400**，是最难靠肉眼发现的一种。
 *  3. 代理只认注册表里的 provider，别的路径一律 404。
 */

import { expect, test, type Page, type Route } from '@playwright/test';
import { PROVIDERS } from '../../src/agent/llm/providers/registry';
import { openDemo } from './_stage';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function sse(events: unknown[]): string {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
}

/** 第一轮：先思考、再调 `get_scene`。 */
const TURN_WITH_TOOL = sse([
  { type: 'message_start', message: { usage: { input_tokens: 12 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先看场景' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG-ABC' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'get_scene' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 8 } },
  { type: 'message_stop' },
]);

/** 第二轮：给一句话收尾。 */
const TURN_TEXT = sse([
  { type: 'message_start', message: { usage: { input_tokens: 40 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '场景看过了。' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
  { type: 'message_stop' },
]);

interface Captured {
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

async function stubAnthropic(page: Page, responses: string[]): Promise<Captured[]> {
  const captured: Captured[] = [];
  await page.route('**/v1/messages', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    captured.push({
      body: JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>,
      headers: route.request().headers(),
    });
    const i = Math.min(captured.length - 1, responses.length - 1);
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: responses[i]!,
    });
  });
  return captured;
}

/** OpenAI 兼容端点的请求计数（用来证明「没有漏过去」）。 */
async function countOpenAiCalls(page: Page): Promise<() => number> {
  let n = 0;
  await page.route('**/chat/completions', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    n += 1;
    await route.fulfill({ status: 500, headers: CORS, body: 'should not be hit' });
  });
  return () => n;
}

async function openPanel(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
  );
  await openDemo(page);
  await page.getByTestId('rail-agent').click();
  await expect(page.getByTestId('agent-drawer')).toBeVisible();
}

/** 在设置里切到某一家并填 key。 */
async function useProvider(page: Page, id: string, key: string): Promise<void> {
  await page.getByTestId('agent-settings').click();
  const modal = page.getByTestId('agent-settings-modal');
  await expect(modal).toBeVisible();
  await page.getByTestId(`agent-provider-${id}`).click();
  const input = page.getByTestId('agent-key');
  await input.fill(key);
  await input.press('Tab');
  await page.getByTestId('agent-settings-done').click();
  await expect(modal).toHaveCount(0);
}

test('切到 Anthropic：走 /v1/messages、带齐鉴权头、system 在顶层', async ({ page }) => {
  const openaiCalls = await countOpenAiCalls(page);
  const captured = await stubAnthropic(page, [TURN_WITH_TOOL, TURN_TEXT]);

  await openPanel(page);
  await useProvider(page, 'anthropic', 'sk-ant-test');

  const input = page.getByTestId('agent-input');
  await input.fill('看一下场景');
  await page.getByTestId('agent-send').click();

  await expect(page.getByTestId('agent-tool-card').first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => captured.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

  const first = captured[0]!;
  // 鉴权头是 Anthropic 专属的；浏览器直连还需要那一条 dangerous 头。
  expect(first.headers['x-api-key']).toBe('sk-ant-test');
  expect(first.headers['anthropic-version']).toBe('2023-06-01');
  expect(first.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  expect(first.headers.authorization).toBeUndefined();

  // system 是顶层参数，不是一条消息
  expect(typeof first.body.system).toBe('string');
  expect((first.body.system as string).length).toBeGreaterThan(20);
  const firstMessages = first.body.messages as { role: string }[];
  expect(firstMessages.some((m) => m.role === 'system')).toBe(false);

  // 工具用 Anthropic 的 input_schema，不是 OpenAI 的 function.parameters
  const tools = first.body.tools as { name: string; input_schema: unknown; function?: unknown }[];
  expect(tools.length).toBeGreaterThan(10);
  expect(tools[0]!.input_schema).toBeTruthy();
  expect(tools[0]!.function).toBeUndefined();
  expect(JSON.stringify(tools)).not.toMatch(/"type":\[/);

  // 输出上限必须大于思考预算（否则服务端 400，错误体是 budget_tokens）
  const thinking = first.body.thinking as { budget_tokens: number } | undefined;
  if (thinking) expect(first.body.max_tokens as number).toBeGreaterThan(thinking.budget_tokens);

  // 一个请求都不许漏去 OpenAI 兼容端点
  expect(openaiCalls()).toBe(0);
});

test('用工具的第二轮把 thinking 块连 signature 一起带回去', async ({ page }) => {
  const captured = await stubAnthropic(page, [TURN_WITH_TOOL, TURN_TEXT]);

  await openPanel(page);
  await useProvider(page, 'anthropic', 'sk-ant-test');

  await page.getByTestId('agent-input').fill('看一下场景');
  await page.getByTestId('agent-send').click();
  await expect.poll(() => captured.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

  const messages = captured[1]!.body.messages as { role: string; content: { type: string; signature?: string; tool_use_id?: string }[] }[];
  const assistant = messages.find((m) => m.role === 'assistant');
  expect(assistant, '第二轮里必须有上一轮的 assistant 回合').toBeTruthy();

  // thinking 块必须原样（含 signature）排在 tool_use 之前
  expect(assistant!.content[0]).toEqual({
    type: 'thinking',
    thinking: '先看场景',
    signature: 'SIG-ABC',
  });
  const useIndex = assistant!.content.findIndex((b) => b.type === 'tool_use');
  expect(useIndex).toBeGreaterThan(0);

  // tool 结果折进 user 消息，且排在 content 最前
  const last = messages[messages.length - 1]!;
  expect(last.role).toBe('user');
  expect(last.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1' });
});

test('每家都真的画出了品牌图（资源 404 / 蒙版丢失都是静默失效）', async ({ page }) => {
  await openPanel(page);
  await page.getByTestId('agent-settings').click();
  await page.getByTestId('agent-settings-modal').waitFor();

  /*
   * 三种渲染路径都要验：`<img>` 看 `naturalWidth`（404 时是 0，且不报错），
   * 蒙版看 `mask-image` 算出来是不是 none（写成无效值时浏览器直接忽略该声明）。
   * 「自定义」没有品牌图，回落到首字母方块（它同样有 `agent-logo-` 的 testid，
   * 但既不是 `<img>` 也不是蒙版，所以不会被判成坏的）。
   */
  // 只查列表里的：抽屉的 chip 与菜单里也有同一个组件。
  const list = page.getByTestId('agent-provider-list');
  const broken = await list.locator('[data-testid^="agent-logo-"]').evaluateAll((nodes) =>
    nodes
      .filter((node) => {
        if (node instanceof HTMLImageElement) return !(node.complete && node.naturalWidth > 0);
        if (node.classList.contains('plogo-mask')) {
          const style = getComputedStyle(node);
          const mask = style.maskImage || style.webkitMaskImage;
          return !mask || mask === 'none';
        }
        return false;
      })
      .map((node) => node.getAttribute('data-testid') ?? '?'),
  );
  expect(broken).toEqual([]);
  // 注册表里每家（含自定义）都要有一个图标节点
  await expect(list.locator('[data-testid^="agent-logo-"]')).toHaveCount(PROVIDERS.length);
});

test('代理只认注册表里的 provider', async ({ page }) => {
  await page.goto('/');
  const base = page.url().replace(/\/[^/]*$/, '');

  const unknown = await page.request.post(`${base}/__llm/nope/chat/completions`, { data: {} });
  expect(unknown.status()).toBe(404);

  /*
   * 自定义服务商**没有目标头**时不代转：白名单里没有它，代转目标只能由
   * `x-artmatic-upstream` 带过来（见 `scripts/llm-proxy.mjs::resolveUpstream`）。
   * 没有目标 = 404，而不是「随便找个地方转过去」。
   */
  const custom = await page.request.post(`${base}/__llm/custom/chat/completions`, { data: {} });
  expect(custom.status()).toBe(404);
  // 目标不是 http(s) 也一样拒（`file:` 能拉起本地文件）。
  const customFile = await page.request.post(`${base}/__llm/custom/chat/completions`, {
    data: {},
    headers: { 'x-artmatic-upstream': 'file:///etc/passwd' },
  });
  expect(customFile.status()).toBe(404);

  /*
   * 页面靠这一条判断「这个宿主有没有代理」：真代理回 JSON（我们自己的错误形状），
   * 静态托管 / 没挂路由的宿主会把任何路径回落成 200 + HTML。
   */
  const probe = await page.request.get(`${base}/__llm/__probe`);
  expect(probe.status()).toBe(404);
  expect(probe.headers()['content-type'] ?? '').toContain('application/json');

  // 只放行 POST 与 GET（余额是 GET）。PUT 这类写方法仍然挡在门外。
  const wrongMethod = await page.request.put(`${base}/__llm/deepseek/chat/completions`, { data: {} });
  expect(wrongMethod.status()).toBe(405);

  /*
   * GET 必须被**路由**（不是 405）：`/user/balance` 是只读查询，挡掉它余额就永远
   * 显示不出来，而且只在被 CORS 拦的主机上出问题。E2E 里上游不可达，
   * 所以这里只断言「没有在方法这一层被拒」。
   */
  const balance = await page.request.get(`${base}/__llm/deepseek/user/balance`);
  expect(balance.status()).not.toBe(405);
});

/**
 * 自定义端点**只能直连**是一个以前的死结：自建网关 / 中转站通常不给 CORS，
 * 而代理的白名单里没有 `custom`（目标是用户填的）。这条用例走完整链路：
 *
 *   1. 本地起一个**不带 CORS 头**的上游（浏览器直连必然被拦）；
 *   2. 把 custom 的 baseUrl 指向它；
 *   3. 断言请求最终由代理转到了上游 —— 且代理只对 `custom` 认 `x-artmatic-upstream`
 *      （同一条路径换成 deepseek + 同一个头必须仍然 404）。
 */
test('自定义端点没有 CORS 时经 /__llm 转发（目标由请求头带）', async ({ page }) => {
  const http = await import('node:http');
  const hits: { method: string; url: string; upstream: string | undefined; auth: string | undefined }[] = [];
  const server = http.createServer((req, res) => {
    hits.push({
      method: req.method ?? '',
      url: req.url ?? '',
      upstream: req.headers['x-artmatic-upstream'] as string | undefined,
      auth: req.headers.authorization,
    });
    /*
     * 直连那一支会先打一发 OPTIONS（带了 Authorization 就是「非简单请求」，
     * 浏览器必然预检），而这里**故意不给 CORS 头** —— 预检因此失败，POST 不会发出。
     * 所以下面的断言只认 POST：它只能是代理转过来的那一次。
     */
    if (req.method === 'OPTIONS') {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('no cors here');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    // 刻意**不给** access-control-allow-origin：这正是「直连失败」的那一类厂商。
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '经代理回来了' }, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  try {
    await openPanel(page);
    await page.getByTestId('agent-settings').click();
    await expect(page.getByTestId('agent-settings-modal')).toBeVisible();
    await page.getByTestId('agent-provider-custom').click();
    const key = page.getByTestId('agent-key');
    await key.fill('sk-local');
    await key.press('Tab');
    const base = page.getByTestId('agent-base-url');
    await base.fill(`http://127.0.0.1:${port}/v1`);
    await base.press('Tab');
    await page.getByTestId('agent-settings-done').click();

    await page.getByTestId('agent-input').fill('说句话');
    await page.getByTestId('agent-send').click();

    await expect.poll(() => hits.filter((h) => h.method === 'POST').length, { timeout: 20_000 }).toBeGreaterThan(0);
    // 代理转的是**用户填的那一条**（尾巴拼在 baseUrl 后面），且不把目标头漏给上游。
    const post = hits.find((h) => h.method === 'POST')!;
    expect(post.url).toBe('/v1/chat/completions');
    expect(post.upstream).toBeUndefined();
    expect(post.auth).toBe('Bearer sk-local');
    await expect(page.getByTestId('agent-stream')).toContainText('经代理回来了', { timeout: 20_000 });
  } finally {
    server.close();
  }
});

test('上游 /models 探测 + 自定义 Anthropic Messages 与 Gemini 原生流式', async ({ page }) => {
  const http = await import('node:http');
  const hits: { method: string; url: string; apiKey?: string; googKey?: string }[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    hits.push({
      method: req.method ?? '',
      url,
      apiKey: typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined,
      googKey: typeof req.headers['x-goog-api-key'] === 'string' ? req.headers['x-goog-api-key'] : undefined,
    });
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'custom-claude-1' }] }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/v1beta/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [{ name: 'models/custom-gemini-1', supportedGenerationMethods: ['generateContent'] }],
        }),
      );
      return;
    }
    if (req.method === 'POST' && url === '/v1/messages') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 5 } } })}\n\n`);
      res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic通了' } })}\n\n`);
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
      res.end();
      return;
    }
    if (req.method === 'POST' && url.startsWith('/v1beta/models/custom-gemini-1:streamGenerateContent?alt=sse')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Gemini原生通了' }] }, finishReason: 'STOP' }],
        })}\n\n`,
      );
      res.end();
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  try {
    await openPanel(page);
    await page.getByTestId('agent-settings').click();
    await page.getByTestId('agent-provider-custom').click();

    // 1. 切换 custom 为 Anthropic Messages，探测 /v1/models 并发送对话
    await page.getByTestId('agent-custom-protocol').click();
    await page.getByTestId('agent-custom-protocol-opt-anthropic').click();
    await page.getByTestId('agent-key').fill('ant-local');
    await page.getByTestId('agent-key').press('Tab');
    await page.getByTestId('agent-base-url').fill(`http://127.0.0.1:${port}/v1`);
    await page.getByTestId('agent-base-url').press('Tab');
    await page.getByTestId('agent-settings-nav-model').click();
    await page.getByTestId('agent-probe-models').click();
    await expect(page.getByTestId('agent-probe-status')).toContainText('1');
    await page.getByTestId('agent-model').locator('.sel-arrow').click();
    await page.getByTestId('agent-model-pop').getByText('custom-claude-1').click();
    await page.getByTestId('agent-settings-done').click();

    await page.getByTestId('agent-input').fill('hi anthropic');
    await page.getByTestId('agent-send').click();
    await expect(page.getByTestId('agent-stream')).toContainText('Anthropic通了', { timeout: 20_000 });
    expect(hits.some((h) => h.url === '/v1/messages' && h.apiKey === 'ant-local')).toBe(true);

    // 2. 切换 custom 为 Gemini 原生，探测 /v1beta/models 并发送对话
    await page.getByTestId('agent-settings').click();
    await page.getByTestId('agent-settings-nav-access').click();
    await page.getByTestId('agent-custom-protocol').click();
    await page.getByTestId('agent-custom-protocol-opt-gemini').click();
    await page.getByTestId('agent-key').fill('goog-local');
    await page.getByTestId('agent-key').press('Tab');
    await page.getByTestId('agent-base-url').fill(`http://127.0.0.1:${port}/v1beta`);
    await page.getByTestId('agent-base-url').press('Tab');
    await page.getByTestId('agent-settings-nav-model').click();
    await page.getByTestId('agent-probe-models').click();
    await expect(page.getByTestId('agent-probe-status')).toContainText('1');
    await page.getByTestId('agent-model').locator('.sel-arrow').click();
    await page.getByTestId('agent-model-pop').getByText('custom-gemini-1').click();
    await page.getByTestId('agent-settings-done').click();

    await page.getByTestId('agent-input').fill('hi gemini');
    await page.getByTestId('agent-send').click();
    await expect(page.getByTestId('agent-stream')).toContainText('Gemini原生通了', { timeout: 20_000 });
    expect(
      hits.some(
        (h) =>
          h.url.startsWith('/v1beta/models/custom-gemini-1:streamGenerateContent?alt=sse') &&
          h.googKey === 'goog-local',
      ),
    ).toBe(true);
  } finally {
    server.close();
  }
});

test('Cloudflare 与 Microsoft Foundry / Azure 自动拼接完整端点预览', async ({ page }) => {
  await openPanel(page);
  await page.getByTestId('agent-settings').click();

  // Cloudflare AI Gateway
  await page.getByTestId('agent-provider-cloudflare').click();
  await page.getByTestId('agent-field-accountId').fill('acc-42');
  await page.getByTestId('agent-field-gatewayId').fill('artmatic-gw');
  await expect(page.getByTestId('agent-assembled-url')).toHaveText(
    'https://gateway.ai.cloudflare.com/v1/acc-42/artmatic-gw',
  );

  // Microsoft Foundry / Azure
  await page.getByTestId('agent-provider-azure').click();
  await page.getByTestId('agent-field-resourceName').fill('my-demo');
  await expect(page.getByTestId('agent-assembled-url')).toHaveText(
    'https://my-demo.services.ai.azure.com',
  );
  await page.getByTestId('agent-endpoint-mode').click();
  await page.getByTestId('agent-endpoint-mode-opt-classic').click();
  await expect(page.getByTestId('agent-assembled-url')).toHaveText(
    'https://my-demo.openai.azure.com',
  );
  await expect(page.getByTestId('agent-field-apiVersion')).toBeVisible();
});
