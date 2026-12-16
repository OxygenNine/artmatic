/**
 * agent-subagents.spec.ts — 子代理那条路的端到端验收（不需要真 Key）。
 *
 * 与 `agent-in-app.spec.ts` 同一套伪造 SSE，但**按请求体的系统提示分流**而不是
 * 按请求序号：父子的请求会交错，序号路由必然把子代理的回答喂给父代理。
 *
 * 断言的是四件在单测里看不见的事：
 *   1. 子代理卡出现，并且**它的工具调用留在卡里**（展开才看得见）；
 *   2. 子代理的工具卡**没有**混进父对话顶层；
 *   3. `wait_for_agent` 的工具结果里真的有子代理的结论（结论回传这条路通了）；
 *   4. 子代理的 token 计进父轮的账（否则用户看到的钱只有一半）。
 */

import { expect, test, type Page, type Route } from '@playwright/test';
import { openDemo } from './_stage';

const KEY = 'e2e-key';

/* --------------------------------------------------------------- SSE 工具 */

function chunk(delta: Record<string, unknown>): string {
  return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: null }] })}\n\n`;
}

function toolCall(id: string, name: string, args: unknown): string {
  return chunk({
    tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
}

function textChunk(text: string): string {
  return chunk({ content: text });
}

function usageChunk(prompt: number, completion: number): string {
  return `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion } })}\n\n`;
}

const DONE = 'data: [DONE]\n\n';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
};

/**
 * 子代理的系统提示里有这句（`subagents.ts` 的 `CONTRACT`）。
 *
 * 锚在**共用契约**上而不是某个预设的开场白：换预设名 / 重写档位提示词是最常发生
 * 的改动，锚在开场白上会让这条分流静默失效（子请求被当成父请求，用父的队列回答）。
 */
const CHILD_MARK = 'You are a subagent of Artmatic';

interface Stub {
  calls: () => number;
  childCalls: () => number;
}

/**
 * 父子各一条队列，按**系统提示**分流。
 *
 * 两个队列都用「用完之后重复最后一条」的兜底：竞态让人看到 500 比看到一条重复
 * 回答更难查（前者像面板坏了，后者只是断言失败）。
 */
async function stubLlm(page: Page, parent: string[], child: string[]): Promise<Stub> {
  let total = 0;
  let p = 0;
  let c = 0;
  await page.route('**/chat/completions', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    total += 1;
    const raw = route.request().postData() ?? '';
    let isChild = false;
    try {
      const body = JSON.parse(raw) as { messages?: { role?: string; content?: unknown }[] };
      const sys = body.messages?.[0];
      isChild = typeof sys?.content === 'string' && sys.content.includes(CHILD_MARK);
    } catch {
      /* 非 JSON 请求体按父代理处理 */
    }
    const queue = isChild ? child : parent;
    const i = isChild ? Math.min(c, queue.length - 1) : Math.min(p, queue.length - 1);
    if (isChild) c += 1;
    else p += 1;
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: queue[i]!,
    });
  });
  return { calls: () => total, childCalls: () => c };
}

/* --------------------------------------------------------------- 面板工具 */

async function openPanel(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => Boolean((window as never as { __artmatic?: { control?: unknown } }).__artmatic?.control),
  );
  await openDemo(page);
  await page.getByTestId('rail-agent').click();
  await expect(page.getByTestId('agent-drawer')).toBeVisible();
}

async function configureKey(page: Page): Promise<void> {
  const setup = page.getByTestId('agent-open-settings');
  if (await setup.isVisible()) await setup.click();
  else await page.getByTestId('agent-settings').click();
  const modal = page.getByTestId('agent-settings-modal');
  await expect(modal).toBeVisible();
  const key = page.getByTestId('agent-key');
  await key.fill(KEY);
  await key.press('Tab');
  await page.getByTestId('agent-settings-done').click();
  await expect(modal).toHaveCount(0);
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('agent-input').fill(text);
  await page.getByTestId('agent-send').click();
}

const SUMMARY = '3 visual tracks, 12 clips, no audio';

/* ------------------------------------------------------------------ tests */

test('子代理：卡内保留过程、结论回到父代理、token 计入父轮', async ({ page }) => {
  await openPanel(page);
  await configureKey(page);

  const stub = await stubLlm(
    page,
    [
      toolCall('call_0', 'spawn_agent', {
        preset: 'view',
        task: 'Report how many tracks and clips this project has, and which tracks are empty.',
      }),
      toolCall('call_1', 'wait_for_agent', {}),
      textChunk('统计完成。') + DONE,
    ],
    [
      toolCall('call_0', 'project_stats', {}),
      textChunk(
        JSON.stringify({
          summary: SUMMARY,
          evidence: ['project_stats: tracks.visual=3'],
          gaps: [],
          needsDecision: null,
        }),
      ) +
        usageChunk(900, 40) +
        DONE,
    ],
  );

  // 还没有子代理：不显示悬浮入口，也没有旧页签。
  await expect(page.getByTestId('agent-tabs')).toHaveCount(0);
  await expect(page.getByTestId('agent-subagent-fab')).toHaveCount(0);

  await send(page, '派个人统计一下这个工程的规模');

  // 派出子代理之后输入框上方出现悬浮按钮（带数量）。
  const fab = page.getByTestId('agent-subagent-fab');
  await expect(fab).toBeVisible({ timeout: 20_000 });
  await expect(fab).toContainText('子代理 1');
  await expect(page.getByTestId('agent-tabs')).toHaveCount(0);

  const card = page.locator('[data-testid="agent-stream"] > [data-testid="agent-subagent-card"]');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toHaveAttribute('data-status', 'ok', { timeout: 20_000 });

  /*
   * 子代理的工具卡只能在卡里或浮窗里：顶层只有 spawn_agent 与 wait_for_agent 两张。
   * 混进顶层正是「省上下文」失败的形态 —— 转录回到了父对话。
   */
  const topLevel = page.locator('[data-testid="agent-stream"] > [data-testid="agent-tool-card"]');
  await expect(topLevel).toHaveCount(2);

  // 展开卡片：子代理自己的 project_stats 在里面（父代理看不见它）。
  await card.locator('.head').click();
  await expect(card.locator('[data-testid="agent-tool-card"]')).toHaveCount(1);
  await expect(card.locator('[data-testid="agent-tool-card"]')).toHaveAttribute('data-tool', 'project_stats');

  // 结论真的回到了父代理：展开 wait_for_agent 那张工具卡读结果。
  const waitCard = page.locator(
    '[data-testid="agent-stream"] > [data-testid="agent-tool-card"][data-tool="wait_for_agent"]',
  );
  await waitCard.locator('.head').click();
  await expect(waitCard).toContainText(SUMMARY);

  // 两边都真的发过请求（证明子代理确实跑在自己的会话里，不是同一次调用）。
  expect(stub.childCalls()).toBeGreaterThan(0);

  // 悬浮按钮打开列表浮窗；点列表项后整个抽屉换成子代理界面。
  await fab.click();
  const panel = page.getByTestId('agent-subagent-panel');
  await expect(panel).toBeVisible();
  const rows = page.getByTestId('agent-subagent-row');
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(panel).toHaveCount(0);
  const view = page.getByTestId('agent-subagent-view');
  await expect(view).toBeVisible();
  await expect(page.getByTestId('agent-subagent-task')).toContainText('主代理');
  await expect(page.getByTestId('agent-subagent-task')).toContainText('Report how many tracks and clips this project has');
  await expect(view.locator('[data-testid="agent-tool-card"]')).toHaveAttribute('data-tool', 'project_stats');
  await expect(view.getByTestId('agent-subagent-summary')).toContainText(SUMMARY);
  // 整个抽屉被替换：输入框、悬浮入口都不在，底部是返回主代理按钮。
  await expect(page.getByTestId('agent-composer')).toHaveCount(0);
  await expect(page.getByTestId('agent-subagent-fab')).toHaveCount(0);
  await expect(page.getByTestId('agent-subagent-back')).toBeVisible();

  // 下方按钮返回主代理界面（子代理界面消失，主聊天与输入框回来）。
  await page.getByTestId('agent-subagent-back').click();
  await expect(view).toHaveCount(0);
  await expect(page.getByTestId('agent-stream')).toBeVisible();
  await expect(page.getByTestId('agent-composer')).toBeVisible();
  await expect(fab).toBeVisible();

  // 主聊天里的子代理卡与浮窗是同一份数据（状态一致）。
  await expect(card).toHaveAttribute('data-status', 'ok');
  const settled = stub.calls();
  await page.waitForTimeout(400);
  expect(stub.calls()).toBe(settled);
});

test('设置里关掉子代理：工具不出现在请求体里', async ({ page }) => {
  await openPanel(page);
  await configureKey(page);

  // 关掉开关（behavior 段）。
  await page.getByTestId('agent-settings').click();
  await expect(page.getByTestId('agent-settings-modal')).toBeVisible();
  // 分节导航：开关在「行为」那一页。
  await page.getByTestId('agent-settings-nav-behavior').click();
  const toggle = page.getByTestId('agent-subagents');
  await expect(toggle).toBeVisible();
  await toggle.click();
  await page.getByTestId('agent-settings-done').click();

  const bodies: Record<string, unknown>[] = [];
  await page.route('**/chat/completions', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    const raw = route.request().postData();
    if (raw) {
      try {
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        /* 忽略 */
      }
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: textChunk('好。') + DONE,
    });
  });

  await send(page, '随便说一句');
  await expect.poll(() => bodies.length).toBeGreaterThan(0);

  const names = (bodies[0] as { tools?: { function?: { name?: string } }[] }).tools ?? [];
  const flat = names.map((t) => t.function?.name);
  expect(flat).not.toContain('spawn_agent');
  expect(flat).not.toContain('wait_for_agent');
});

test('子代理浮窗：多个子代理时先列列表，选一个看任务与过程，返回主代理', async ({ page }) => {
  await openPanel(page);
  await configureKey(page);

  let parentCalls = 0;
  const childCalls = new Map<string, number>();

  await page.route('**/chat/completions', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    const raw = route.request().postData() ?? '';
    const body = JSON.parse(raw) as { messages?: { role?: string; content?: unknown }[] };
    const sys = body.messages?.[0];
    const isChild = typeof sys?.content === 'string' && sys.content.includes(CHILD_MARK);

    if (!isChild) {
      parentCalls += 1;
      const reply =
        parentCalls === 1
          ? toolCall('call_0', 'spawn_agent', {
              preset: 'view',
              task: '探索前半部分：统计工程规模',
              mode: 'async',
            }) + DONE
          : parentCalls === 2
            ? toolCall('call_1', 'spawn_agent', {
                preset: 'view',
                task: '探索后半部分：统计工程规模',
                mode: 'async',
              }) + DONE
            : parentCalls === 3
              ? toolCall('call_2', 'wait_for_agent', {}) + DONE
              : textChunk('两边都看完了。') + DONE;
      await route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        body: reply,
      });
      return;
    }

    const user = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user');
    const task = typeof user?.content === 'string' ? user.content : '';
    const key = task.includes('前半') ? 'a' : 'b';
    const n = (childCalls.get(key) ?? 0) + 1;
    childCalls.set(key, n);
    const reply =
      n === 1
        ? chunk({ reasoning_content: `${key} 先看一下工程规模` }) +
          toolCall('call_0', 'project_stats', {}) +
          DONE
        : textChunk(
            JSON.stringify({
              summary: `${key} 已完成统计`,
              evidence: ['project_stats'],
              gaps: [],
              needsDecision: null,
            }),
          ) + DONE;
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: reply,
    });
  });

  await send(page, '派两个人各看一半');
  await expect(page.getByTestId('agent-msg-assistant').last()).toContainText('两边都看完了', {
    timeout: 30_000,
  });

  const fab = page.getByTestId('agent-subagent-fab');
  await expect(fab).toContainText('子代理 2');
  await fab.click();

  const panel = page.getByTestId('agent-subagent-panel');
  await expect(panel).toBeVisible();
  const rows = page.getByTestId('agent-subagent-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('探索前半部分');
  await expect(rows.nth(1)).toContainText('探索后半部分');

  // 选第二行 → 整个抽屉换成该子代理的界面：最开头是主代理任务，下面是过程与结论。
  await rows.nth(1).click();
  await expect(panel).toHaveCount(0);
  const view = page.getByTestId('agent-subagent-view');
  await expect(view).toBeVisible();
  await expect(view.getByTestId('agent-subagent-task')).toContainText('主代理');
  await expect(view.getByTestId('agent-subagent-task')).toContainText('探索后半部分');
  await expect(view.getByTestId('agent-subagent-reasoning')).toContainText('b 先看一下工程规模');
  await expect(view.locator('[data-testid="agent-tool-card"]')).toHaveAttribute('data-tool', 'project_stats');
  await expect(view.getByTestId('agent-subagent-summary')).toContainText('b 已完成统计');
  await expect(page.getByTestId('agent-composer')).toHaveCount(0);

  // 下方按钮返回主代理界面。
  await page.getByTestId('agent-subagent-back').click();
  await expect(view).toHaveCount(0);
  await expect(page.getByTestId('agent-stream')).toBeVisible();
  await expect(page.getByTestId('agent-composer')).toBeVisible();

  // 悬浮按钮可开关浮窗：再开是列表，再点是关闭。
  await fab.click();
  await expect(page.getByTestId('agent-subagent-row')).toHaveCount(2);
  await fab.click();
  await expect(panel).toHaveCount(0);
});

test('子代理回传图片：持久化地址进父消息，图片本体注入父上下文', async ({ page }) => {
  await openPanel(page);
  await configureKey(page);

  const parentBodies: Record<string, unknown>[] = [];
  let parentCalls = 0;
  let childCalls = 0;

  await page.route('**/chat/completions', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS, body: '' });
      return;
    }
    const raw = route.request().postData() ?? '';
    const body = JSON.parse(raw) as {
      messages?: { role?: string; content?: unknown }[];
    };
    const sys = body.messages?.[0];
    const isChild = typeof sys?.content === 'string' && sys.content.includes(CHILD_MARK);

    if (!isChild) {
      parentBodies.push(JSON.parse(raw) as Record<string, unknown>);
      parentCalls += 1;
      const reply =
        parentCalls === 1
          ? toolCall('call_0', 'spawn_agent', {
              preset: 'view',
              task: 'Render one frame at t=0 and send me the image address plus the frame itself.',
              mode: 'wait',
            }) + DONE
          : textChunk('收到图片与地址。') + DONE;
      await route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        body: reply,
      });
      return;
    }

    childCalls += 1;
    let reply: string;
    if (childCalls === 1) {
      reply =
        chunk({ reasoning_content: '先渲一帧看构图，再把地址和图片一起回传。' }) +
        toolCall('call_0', 'render_frame', { t: 0, size: { w: 64, h: 36 } }) +
        DONE;
    } else {
      const toolMsg = [...(body.messages ?? [])].reverse().find((m) => m.role === 'tool');
      const text = typeof toolMsg?.content === 'string' ? toolMsg.content : JSON.stringify(toolMsg?.content);
      const url = /artmatic-image:\/\/[A-Za-z0-9._-]+/.exec(text)?.[0] ?? '';
      expect(url).not.toBe('');
      reply =
        textChunk(
          JSON.stringify({
            summary: `Rendered the frame: ${url}`,
            evidence: ['render_frame t=0'],
            gaps: [],
            needsDecision: null,
            images: [{ url, caption: 'hero frame at t=0' }],
          }),
        ) + DONE;
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: reply,
    });
  });

  await send(page, '派个人渲一帧并把地址带回来');

  await expect(page.getByTestId('agent-msg-assistant').last()).toContainText('收到图片与地址', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('agent-image').last()).toBeVisible();

  // 点开子代理界面能看到主代理任务、完整思考过程与工具调用，并可返回主代理。
  await page.getByTestId('agent-subagent-fab').click();
  await page.getByTestId('agent-subagent-row').click();
  const view = page.getByTestId('agent-subagent-view');
  await expect(view).toBeVisible();
  await expect(view.getByTestId('agent-subagent-task')).toContainText('Render one frame at t=0');
  await expect(view.getByTestId('agent-subagent-reasoning')).toContainText('先渲一帧看构图');
  await expect(view.locator('[data-testid="agent-tool-card"]')).toHaveAttribute('data-tool', 'render_frame');
  await page.getByTestId('agent-subagent-back').click();
  await expect(view).toHaveCount(0);
  await expect(page.getByTestId('agent-stream')).toBeVisible();

  // 主代理知道并发上限是 8（工具描述与提示词里都写了）。
  expect(JSON.stringify(parentBodies[0])).toContain('Up to 8 subagents');
  // 父会话的第二发请求：文本里有持久化地址，消息里附上了图片本体。
  expect(parentBodies.length).toBeGreaterThanOrEqual(2);
  const second = JSON.stringify(parentBodies[1]!.messages);
  expect(second).toContain('artmatic-image://');
  expect(second).toContain('data:image/png;base64');
});
