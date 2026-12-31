<script lang="ts">
  /**
   * AgentDrawer — 左侧的对话抽屉（与媒体池同一列、互斥）。
   *
   * 视觉纪律：零阴影零渐变；层次靠 surface-0→3 + 1px 实线；字号 10/11/12。
   *
   * 四个不显然的约束：
   *  1. **输入框是浮在底部的**（`position: absolute`），不是流里的最后一块：
   *     对话很长时它不该被推走。代价是消息区要自己留出底部内边距 —— 用
   *     `bind:clientHeight` 量真实高度，附件 / 多行输入长高时不会盖住最后一条。
   *  2. **消息列表里的子项禁止收缩**：flex column 默认 `flex-shrink:1` 会把
   *     消息互相压扁，滚动条永远不出现（`.stream > *` 与工具卡各自都钉死）。
   *  3. **自动跟随用 sticky 开关**，不能用 scrollTop 现算：内容从不满一屏长到
   *     溢出时 scrollTop 还是 0，会被误判成「用户翻上去了」。
   *  4. **设置与历史都在根级**：抽屉是带 z-index 的层叠上下文，modal 挂进来会被
   *     右侧检查器盖住遮罩。
   */
  import Icon from '../Icon.svelte';
  import IconButton from '../controls/IconButton.svelte';
  import Button from '../controls/Button.svelte';
  import Brand from '../Brand.svelte';
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import ToolCallCard from './ToolCallCard.svelte';
  import SubagentCard from './SubagentCard.svelte';
  import SubagentDock from './SubagentDock.svelte';
  import SubagentTimeline from './SubagentTimeline.svelte';
  import { subagentStatusLabel } from './subagent-meta';
  import AgentImage from './AgentImage.svelte';
  import PluginApprovalCard from './PluginApprovalCard.svelte';
  import AskUserCard from './AskUserCard.svelte';
  import ReasoningBlock from './ReasoningBlock.svelte';
  import ReviewCard from './ReviewCard.svelte';
  import { renderMarkdown } from './markdown';
  import ProviderLogo from './ProviderLogo.svelte';
  import {
    agentState,
    type AgentEffort,
    type QueuedInterjection,
  } from './agent-state.svelte';
  import {
    filterSlash,
    removeSlashToken,
    slashItems,
    slashToken,
    type SlashItem,
    type SlashToken,
  } from './slash';
  import { contextRefKey } from '../../agent/context';
  import { tip } from '../tip';
  import { currencySymbol } from '../../agent/llm/index';
  import { appState } from '../app-state.svelte';
  import { theme } from '../theme.svelte';
  import { DENSITY } from '../tokens';
  import { tr } from '../../i18n/index.svelte';
  import { tick } from 'svelte';

  /** 输入框草稿与附件住在工程通道里：切面板不丢，切工程自然清空。 */
  const input = $derived(agentState.input);
  let preview = $state<{ base64: string; mimeType: string; caption: string } | null>(null);
  let scroller: HTMLDivElement | null = null;
  let textarea = $state<HTMLTextAreaElement | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);
  let composerH = $state(96);
  let menuOpen = $state(false);
  let modelFilter = $state('');
  const showDrawerModelFilter = $derived(agentState.modelPresets.length > 12);
  const drawerModels = $derived.by(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return agentState.modelPresets;
    return agentState.modelPresets.filter((m) => m.toLowerCase().includes(q));
  });
  /** 「新会话」在任务跑到一半时点：先弹确认（会中断这一轮）。 */
  let confirmNewChat = $state(false);
  let menuEl = $state<HTMLDivElement | null>(null);
  /** 输入框左下角「+」的二级菜单（附图 / 自动审查）。 */
  let toolsMenuOpen = $state(false);
  let composerToolsEl = $state<HTMLDivElement | null>(null);

  /** 极简模式三态图标：自动 / 极简 / 完整。 */
  const PROFILE_ICON = {
    auto: 'focus',
    minimal: 'minimize-2',
    full: 'maximize',
  } as const;
  const profileStateLabel = $derived.by(() => {
    const choice = agentState.profileChoice;
    return tr(
      choice === 'auto' ? 'agent.profile.auto' : choice === 'minimal' ? 'agent.profile.minimal' : 'agent.profile.full',
    );
  });
  const profileTip = $derived(tr('agent.profile.toggleTip', { state: profileStateLabel }));

  /*
   * 子代理列表只喂给输入框上方的悬浮入口（`SubagentDock`）。点开一个子代理 =
   * 整个抽屉切到它的界面（主聊天流只藏不卸载，保留滚动位置与跟随绑定）；
   * 输入框位置换成「返回主代理」。
   */
  const subs = $derived(agentState.messages.filter((m) => m.role === 'subagent'));
  /**
   * 正在等待回答的问答卡：它直接**替代输入框的位置**（输入框隐藏并阻断输入，
   * 但 `input` 等草稿状态留在本组件里，问答结束后原样恢复）。
   */
  const activeAsk = $derived.by(() => {
    void agentState.pendingAsk;
    return agentState.activeAskMessage;
  });
  let viewingId = $state<string | null>(null);
  const viewing = $derived(
    viewingId ? (subs.find((m) => m.subagent?.agentId === viewingId)?.subagent ?? null) : null,
  );
  $effect(() => {
    if (viewingId && !viewing) viewingId = null;
  });
  const modeDesc = $derived(
    tr(agentState.mode === 'wish' ? 'agent.mode.wishDesc' : 'agent.mode.editDesc'),
  );

  /* --------------------------------------------------------- 斜杠菜单 */

  /*
   * 只有**词首的 `/`** 弹菜单（`a/b`、`https://` 不弹），词里一旦有空白就
   * 让位给正文 —— 那已经是「选完之后要说的话」。判定是纯函数（`./slash`），
   * 这里只负责把光标位置喂进去。
   */
  let slash = $state<SlashToken | null>(null);
  let slashIndex = $state(0);

  const SLASH_ITEMS = slashItems();
  const slashMatches = $derived(
    slash ? filterSlash(SLASH_ITEMS, slash.query, (i) => (i.kind === 'command' ? tr(i.labelKey) : '')) : [],
  );
  const slashOpen = $derived(!!slash && slashMatches.length > 0);

  const attachments = $derived(agentState.attachments);

  const MAX_IMAGES = 4;
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  /*
   * 模型与思考档位**都从注册表派生**（`agentState.modelPresets` / `agentState.efforts`）。
   * 写一份常量在这里的后果是：换了提供商之后菜单还列着上一家的模型，
   * 点下去得到 404 —— 而「列表里有」看起来就像「应该能用」。
   */
  const EFFORT_LABEL: Record<AgentEffort, 'agent.effort.off' | 'agent.effort.low' | 'agent.effort.high' | 'agent.effort.max'> = {
    off: 'agent.effort.off',
    low: 'agent.effort.low',
    high: 'agent.effort.high',
    max: 'agent.effort.max',
  };

  /* ------------------------------------------------------------- 发送 */

  /*
   * 运行期间**也能发**：那时它是一句「插话」，进队列等本轮的下一次模型调用
   * （见 `agentState.queued` 与 `session.drainInterjections`）。
   * 所以这里不看 `busy` —— 按钮在两种状态下都可用，只是标签与图标不同。
   */
  const canSend = $derived(
    input.trim().length > 0 || attachments.length > 0 || agentState.skillRefs.length > 0,
  );

  function send(): void {
    const typed = input.trim();
    if (!typed && !attachments.length && !agentState.skillRefs.length) return;
    const images = attachments.map((a) => ({ base64: a.base64, mimeType: a.mimeType }));
    agentState.input = '';
    slash = null;
    agentState.attachments = [];
    if (textarea) textarea.style.height = '';
    void agentState.send(typed, images);
  }

  /** 撤回排队中的插话，接着改（附图一并放回）。 */
  function editQueued(q: QueuedInterjection): void {
    agentState.removeQueued(q.id);
    agentState.input = agentState.input ? `${q.text}\n${agentState.input}` : q.text;
    if (q.images?.length) {
      agentState.attachments = [
        ...agentState.attachments,
        ...q.images.map((img) => ({
          name: tr('agent.image'),
          mimeType: img.mimeType,
          base64: img.base64,
          url: `data:${img.mimeType};base64,${img.base64}`,
        })),
      ];
    }
    textarea?.focus();
  }

  function onKeydown(e: KeyboardEvent): void {
    // 中文输入法正在组词时按 Enter 是「选词」，不是发送。
    if (e.isComposing) return;
    // 斜杠菜单优先吃方向键 / Enter / Esc —— 打开着菜单时回车是「选中」，
    // 不是「发送半截命令」。
    if (slashOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = slashMatches.length;
        slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        // 过滤把列表收窄时，旧下标可能越界；夹一下，别让回车变成「什么也没发生」。
        void pickSlash(slashMatches[Math.min(slashIndex, slashMatches.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        slash = null;
        return;
      }
    }
    // 发送键是偏好：默认 Enter 发送（Shift+Enter 换行），也可以反过来。
    const sendOnShift = agentState.prefs.sendKey === 'shift-enter';
    if (e.key === 'Enter' && e.shiftKey === sendOnShift) {
      e.preventDefault();
      send();
      return;
    }
    if (e.key === 'Escape' && agentState.busy) {
      e.preventDefault();
      agentState.stop();
    }
    if (e.key === 'Escape' && toolsMenuOpen) {
      e.preventDefault();
      toolsMenuOpen = false;
    }
  }

  function resizeEl(el: HTMLTextAreaElement): void {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }

  function autosize(e: Event): void {
    resizeEl(e.currentTarget as HTMLTextAreaElement);
    syncSlash();
  }

  /** 重新识别光标处的斜杠词。输入、点选、方向键之后都要跑一次。 */
  function syncSlash(): void {
    if (!textarea) return;
    const next = slashToken(input, textarea.selectionStart ?? input.length);
    // 换了词才把选中项归零：同一个词里移动光标不该把高亮跳回第一项。
    if (!next || next.query !== slash?.query) slashIndex = 0;
    // 菜单和「模型 / 思考强度」那块抢同一个位置，开了这个就把那个关掉。
    if (next) menuOpen = false;
    slash = next;
  }

  async function pickSlash(item: SlashItem | undefined): Promise<void> {
    const token = slash;
    if (!item || !token) return;
    slash = null;
    const rest = removeSlashToken(input, token);
    agentState.input = rest.text;
    if (item.kind === 'skill') agentState.attachSkill(item.id);
    await tick();
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(rest.caret, rest.caret);
      resizeEl(textarea);
    }
    // 命令是宿主动作，选完立刻执行；技能只是挂到这一条消息上，等用户说需求。
    if (item.kind === 'command' && item.id === 'compact') await agentState.compact();
  }

  /*
   * 右击「添加进上下文」之后要能直接接着打字，所以引用变多就把焦点交给输入框
   * （抽屉刚打开时也走这条路：组件挂载时引用已经在了）。
   * 比较的是**数量**：同一个对象被去重后数量不变 —— 那时用户还在看图，不该抢焦点。
   */
  let refsSeen = 0;
  $effect(() => {
    const n = agentState.contextRefs.length;
    if (n > refsSeen) textarea?.focus();
    refsSeen = n;
  });

  function retry(): void {
    for (let i = agentState.messages.length - 1; i >= 0; i--) {
      const m = agentState.messages[i];
      if (m?.role === 'user') {
        void agentState.send(m.text);
        return;
      }
    }
  }

  /* ------------------------------------------------------------- 附图 */

  function pickFiles(): void {
    fileInput?.click();
  }

  async function addFiles(files: ArrayLike<File> | null | undefined): Promise<void> {
    for (const file of Array.from(files ?? [])) {
      if (!file.type.startsWith('image/')) continue;
      if (agentState.attachments.length >= MAX_IMAGES) {
        appState.flash(tr('agent.imageLimit', { n: MAX_IMAGES }));
        break;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        appState.flash(tr('agent.imageTooLarge', { mb: 5 }), 'error');
        continue;
      }
      const url = await readAsDataUrl(file);
      const base64 = url.slice(url.indexOf(',') + 1);
      agentState.attachments = [
        ...agentState.attachments,
        { name: file.name || tr('agent.image'), mimeType: file.type || 'image/png', base64, url },
      ];
    }
    if (fileInput) fileInput.value = '';
  }

  function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function removeAttachment(i: number): void {
    agentState.attachments = agentState.attachments.filter((_, idx) => idx !== i);
  }

  /** 剪贴板里的图片（Ctrl+V）。只有真的带了图片才接管这次粘贴，纯文本照旧。 */
  function onPaste(e: ClipboardEvent): void {
    const dt = e.clipboardData;
    if (!dt) return;
    const files: File[] = [];
    for (const item of Array.from(dt.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const f = item.getAsFile();
      if (f) files.push(f);
    }
    if (!files.length) {
      for (const f of Array.from(dt.files ?? [])) {
        if (f.type.startsWith('image/')) files.push(f);
      }
    }
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files);
  }

  /** 从系统拖入图片作为参考图。 */
  let draggingFiles = $state(false);
  let dragDepth = 0;

  function hasDraggedFiles(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files');
  }

  function onDragEnter(e: DragEvent): void {
    if (!hasDraggedFiles(e)) return;
    dragDepth += 1;
    draggingFiles = true;
  }

  function onDragOver(e: DragEvent): void {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    draggingFiles = true;
  }

  function onDragLeave(e: DragEvent): void {
    if (!hasDraggedFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) draggingFiles = false;
  }

  function onDrop(e: DragEvent): void {
    dragDepth = 0;
    draggingFiles = false;
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = Array.from(dt.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    void addFiles(files);
  }

  /* ------------------------------------------------------------ 下拉菜单 */

  $effect(() => {
    if (!toolsMenuOpen) return;
    const onDown = (e: PointerEvent): void => {
      if (composerToolsEl && !composerToolsEl.contains(e.target as Node)) toolsMenuOpen = false;
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  });

  $effect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent): void => {
      if (menuEl && !menuEl.contains(e.target as Node)) menuOpen = false;
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  });

  /* ------------------------------------------------------- 右键菜单 */

  /**
   * 自绘右键菜单（原生菜单由 App 的全局 contextmenu 统一禁掉，输入框除外）。
   * 面板里的正文 / 工具结果是**可选中**的：这里只补「复制 / 全选 / 添加到输入框」，
   * 因为浏览器自己的菜单在这一页是被禁的，没有它就只能 Ctrl+C。
   */
  let ctxMenu = $state<{ x: number; y: number; text: string } | null>(null);

  function onContextMenu(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    // 输入框保留原生菜单（复制 / 粘贴 / 拼写检查是系统能力）。
    if (target?.closest('textarea, input')) return;
    e.preventDefault();
    ctxMenu = { x: e.clientX, y: e.clientY, text: window.getSelection()?.toString() ?? '' };
  }

  $effect(() => {
    if (!ctxMenu) return;
    const close = (ev: PointerEvent): void => {
      if (!(ev.target as HTMLElement | null)?.closest('.ctx-menu')) ctxMenu = null;
    };
    const onEsc = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') ctxMenu = null;
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onEsc, true);
    };
  });

  async function copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      appState.flash(tr('agent.copied'));
    } catch {
      appState.flash(tr('agent.copyFailed'), 'error');
    }
    ctxMenu = null;
  }

  function selectStream(): void {
    const el = scroller;
    if (el) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    ctxMenu = null;
  }

  function addSelectionToInput(): void {
    const text = ctxMenu?.text.trim();
    if (text) {
      agentState.input = agentState.input ? `${agentState.input}\n${text}` : text;
      textarea?.focus();
    }
    ctxMenu = null;
  }

  function copyConversation(): void {
    const text = agentState.messages
      .map((m) => {
        if (m.role === 'tool') return `[${m.toolName ?? 'tool'}] ${m.text}`;
        if (m.role === 'image') return `[image] ${m.text}`;
        return `${m.role}: ${m.text}`;
      })
      .join('\n\n');
    void copyText(text);
  }

  const ctxX = $derived(ctxMenu ? Math.min(ctxMenu.x, window.innerWidth - 190) : 0);
  const ctxY = $derived(ctxMenu ? Math.min(ctxMenu.y, window.innerHeight - 130) : 0);

  /* ------------------------------------------------------- 上下文环形 */

  const CTX_R = 6;
  const CTX_C = 2 * Math.PI * CTX_R;
  const ctxPct = $derived(
    Math.min(100, Math.round((agentState.context.tokens / Math.max(1, agentState.context.limit)) * 100)),
  );
  const ctxDash = $derived(CTX_C * (1 - ctxPct / 100));
  const ctxTone = $derived(ctxPct >= 90 ? 'danger' : ctxPct >= 75 ? 'warn' : 'idle');
  const ctxTitle = $derived(
    tr('agent.context.ring', {
      pct: ctxPct,
      used: fmtTokens(agentState.context.tokens),
      limit: fmtTokens(agentState.context.limit),
    }),
  );

  function fmtTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  /* ------------------------------------------------------------- 滚动 */

  let stick = $state(true);

  function onScroll(): void {
    const el = scroller;
    if (!el) return;
    stick = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  $effect(() => {
    // 依赖条数 + 最后一条文本 / 思考长度；贴底才跟随（用户往上翻时不抢滚动条）。
    // 上游 `agent-state` 已经把流式增量攒成一帧一次提交，所以这里每次 effect
    // 最多每帧读一次 scrollHeight（不再每 token 强制布局一次）。
    const n = agentState.messages.length;
    const tail = agentState.messages[n - 1];
    const tailLen = tail ? tail.text.length : 0;
    const subLen = tail?.subagent ? tail.subagent.text.length : 0;
    void n;
    void tailLen;
    void subLen;
    if (n === 0) stick = true;
    if (!stick) return;
    const el = scroller;
    if (el) el.scrollTop = el.scrollHeight;
  });

  /* ------------------------------------------------------------- 拖宽 */

  let resizing = $state(false);
  let dragStartX = 0;
  let dragStartW = 0;

  function startResize(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    resizing = true;
    dragStartX = e.clientX;
    dragStartW = appState.mediaPoolWidth;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent): void => {
      appState.setMediaPoolWidth(dragStartW + (ev.clientX - dragStartX));
    };
    const up = (ev: PointerEvent): void => {
      el.removeEventListener('pointermove', mv);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
      resizing = false;
    };
    el.addEventListener('pointermove', mv);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  /* ------------------------------------------------------------- 渲染 */

  const statusText = $derived.by(() => {
    switch (agentState.status) {
      case 'thinking':
        return tr('agent.status.thinking');
      case 'tool':
        return tr('agent.status.tool');
      case 'awaiting-approval':
        return tr('agent.status.approval');
      case 'awaiting-user':
        return tr('agent.status.awaitingUser');
      case 'suspended':
        return tr('agent.status.suspended');
      case 'error':
        return tr('agent.status.error');
      default:
        return '';
    }
  });

  const effortKey = $derived(EFFORT_LABEL[agentState.prefs.effort]);
  const totalTokens = $derived(
    agentState.usage ? agentState.usage.prompt + agentState.usage.completion : 0,
  );

  /* 缓存命中率：`null` = 这家不上报（不显示），不是 0%。 */
  const cachePct = $derived(agentState.lastCache ? Math.round(agentState.lastCache.rate * 100) : 0);
  const turnTps = $derived.by(() => {
    if (!theme.showDetails) return 0;
    const out = agentState.usage?.completion ?? 0;
    if (out <= 0 || agentState.lastMs <= 0) return 0;
    return Math.round(out / (agentState.lastMs / 1000));
  });
  const cacheTitle = $derived(
    agentState.lastCache
      ? tr('agent.cacheTip', {
          hit: fmtTokens(agentState.lastCache.hit),
          total: fmtTokens(agentState.lastCache.total),
        })
      : '',
  );

  /* 费用：`null` = 这家没有价目表（不显示）。金额小到 1e-3 以下时保留四位，别显示成 ¥0.00。 */
  const costText = $derived.by(() => {
    const c = agentState.lastCost;
    if (!c) return '';
    const amount = c.total < 0.01 ? c.total.toFixed(4) : c.total.toFixed(3);
    return tr('agent.cost', { amount: `${currencySymbol(c.currency)}${amount}` });
  });
  const costTitle = $derived.by(() => {
    const c = agentState.lastCost;
    if (!c) return '';
    return tr('agent.costTip', {
      tier: tr(c.peak ? 'agent.price.peak' : 'agent.price.idle'),
      miss: fmtTokens(c.miss),
      hit: fmtTokens(c.hit),
      out: fmtTokens(c.out),
      extra: c.perRequest
        ? tr('agent.costTipExtra', {
            amount: `${currencySymbol(c.currency)}${c.perRequest.toFixed(4)}`,
          })
        : '',
    });
  });
</script>

<aside
  class="agent-drawer"
  class:resizing
  class:preview-open={!!preview}
  class:dragging-files={draggingFiles}
  data-testid="agent-drawer"
  data-busy={agentState.busy}
  style:width={`${appState.mediaPoolWidth}px`}
  style:min-width={`${DENSITY.poolMinW}px`}
  oncontextmenu={onContextMenu}
  ondragenter={onDragEnter}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  {#if draggingFiles}
    <div class="drop-overlay" data-testid="agent-drop-overlay">
      <Icon name="image-plus" size={22} />
      <span>{tr('agent.dropImage')}</span>
    </div>
  {/if}
  <div
    class="drawer-resize"
    role="separator"
    aria-label={tr('pool.resizeWidth')}
    aria-orientation="vertical"
    data-testid="agent-drawer-resize"
    onpointerdown={startResize}
  ></div>

  <div class="drawer-head">
    <span class="drawer-title" title={tr('agent.railTip')}>
      <Icon name="sparkles" size={12} />
      {tr('agent.title')}
    </span>
    <span class="head-actions">
      <IconButton
        icon="message-circle-plus"
        label={tr('agent.newChat')}
        size="sm"
        testid="agent-clear"
        onclick={() => {
          // 在跑的时候点它 = 掐断这一轮，必须先问。
          if (agentState.busy) confirmNewChat = true;
          else agentState.clear();
        }}
      />
      <IconButton
        icon="history"
        label={tr('agent.history')}
        tipText={tr('agent.historyTip')}
        size="sm"
        testid="agent-history"
        active={agentState.historyOpen}
        onclick={() => agentState.openHistory()}
      />
      <!--
        计划入口：与历史 / 日志 / 设置同一排。**只在有计划时出现** —— 平时点开
        总是空弹窗的按钮是噪声。入口放在抽屉里而不是顶栏：它属于「这个 Agent
        的工作」，不属于「这份工程」。
      -->
      {#if appState.agentPlan}
        <IconButton
          icon="list"
          label={tr('agent.plan.open')}
          tipText={tr('agent.plan.openTip')}
          size="sm"
          testid="agent-plan"
          active={appState.planOpen}
          onclick={() => (appState.planOpen = !appState.planOpen)}
        />
      {/if}
      <IconButton
        icon="download"
        label={tr('agent.exportLog')}
        tipText={tr('agent.exportLogTip')}
        size="sm"
        testid="agent-export-log"
        onclick={() => agentState.exportLog()}
      />
      <IconButton
        icon="settings"
        label={tr('agent.settings')}
        size="sm"
        active={agentState.settingsOpen}
        testid="agent-settings"
        onclick={() => agentState.openSettings()}
      />
      <IconButton
        icon="x"
        label={tr('agent.collapse')}
        size="sm"
        testid="agent-drawer-toggle"
        onclick={() => {
          agentState.closeSettings();
          appState.setAgentOpen(false);
        }}
      />
    </span>
  </div>

  <div
    class="stream"
    class:hidden={!!viewing}
    bind:this={scroller}
    data-testid="agent-stream"
    onscroll={onScroll}
    style:padding-bottom={`${composerH + (subs.length ? 54 : 16)}px`}
  >
    {#if agentState.messages.length === 0}
      <div class="empty" data-testid="agent-empty">
        <div class="empty-brand">
          <Brand variant="word" size={22} />
          <span class="empty-brand-accent">{tr('agent.empty.brandAccent')}</span>
        </div>
        <div class="mode-switch" role="group" aria-label={tr('agent.mode.label')} data-testid="agent-mode-switch">
          <button
            type="button"
            class="mode-btn"
            class:active={agentState.mode === 'wish'}
            aria-pressed={agentState.mode === 'wish'}
            data-testid="agent-mode-wish"
            onclick={() => agentState.setMode('wish')}
          >
            <Icon name="sparkles" size={15} />
            <span class="mode-label">{tr('agent.mode.wish')}</span>
          </button>
          <button
            type="button"
            class="mode-btn"
            class:active={agentState.mode === 'edit'}
            aria-pressed={agentState.mode === 'edit'}
            data-testid="agent-mode-edit"
            onclick={() => agentState.setMode('edit')}
          >
            <Icon name="pen-line" size={15} />
            <span class="mode-label">{tr('agent.mode.edit')}</span>
          </button>
        </div>
        <div class="empty-mode-desc" data-testid="agent-mode-desc">{modeDesc}</div>
        {#if !agentState.ready}
          <Button
            label={tr('agent.emptyKeyCta')}
            variant="outline"
            testid="agent-open-settings"
            onclick={() => agentState.openSettings()}
          />
        {/if}
      </div>
    {/if}

    {#each agentState.messages as msg, i (msg.id)}
      {#if msg.role === 'user'}
        <div class="msg user" class:cv={i < agentState.messages.length - 1} data-testid="agent-msg-user">
          {#if msg.images?.length}
            <div class="user-images">
              {#each msg.images as img, j (j)}
                <AgentImage base64={img.base64} mimeType={img.mimeType} alt={tr('agent.attachImage')} />
              {/each}
            </div>
          {/if}
          {#if msg.text}
            <div class="bubble">{msg.text}</div>
          {/if}
        </div>
      {:else if msg.role === 'assistant'}
        <div class="msg assistant" class:cv={i < agentState.messages.length - 1} data-testid="agent-msg-assistant">
          {#if agentState.busy && i === agentState.messages.length - 1}
            <!-- 流式期间只显示纯文本（逐 token 重解析 Markdown 是 O(n²)）；完成一次再渲染。 -->
            <div class="text streaming">{msg.text}</div>
          {:else}
            <div class="text md">{@html renderMarkdown(msg.text)}</div>
          {/if}
        </div>
      {:else if msg.role === 'reasoning'}
        <ReasoningBlock
          text={msg.text}
          active={agentState.busy && i === agentState.messages.length - 1}
          startedAt={msg.startedAt}
          ms={msg.ms}
          tokens={msg.tokens}
          tps={msg.tps}
        />
      {:else if msg.role === 'tool'}
        <ToolCallCard {msg} />
      {:else if msg.role === 'subagent'}
        <SubagentCard {msg} />
      {:else if msg.role === 'ask'}
        {#if msg.id !== activeAsk?.id}<AskUserCard {msg} />{/if}
      {:else if msg.role === 'notice'}
        <div class="notice" class:cv={i < agentState.messages.length - 1} data-testid="agent-notice">{msg.text}</div>
      {:else if msg.role === 'image'}
        <!-- 从历史恢复的截图没有 base64（历史只存说明），退化成一行文字。 -->
        {#if msg.image}
          <button
            type="button"
            class="shot"
            class:cv={i < agentState.messages.length - 1}
            data-testid="agent-image"
            onclick={() =>
              preview = {
                base64: msg.image!.base64,
                mimeType: msg.image!.mimeType,
                caption: msg.text,
              }}
          >
            <AgentImage base64={msg.image.base64} mimeType={msg.image.mimeType} alt={msg.text} />
            <span class="shot-cap">{msg.text}</span>
          </button>
        {:else}
          <div class="shot-cap shot-note" data-testid="agent-image-note">{msg.text}</div>
        {/if}
      {:else if msg.role === 'error'}
        <div class="error" class:cv={i < agentState.messages.length - 1} data-testid="agent-error">
          <span>{msg.text}</span>
          <Button label={tr('agent.retry')} variant="ghost" size="sm" onclick={retry} />
        </div>
      {/if}
    {/each}

    <ReviewCard />

    <PluginApprovalCard />

    {#if agentState.busy && agentState.messages[agentState.messages.length - 1]?.role !== 'tool' && !agentState.pendingAsk}
      <div class="thinking" data-testid="agent-thinking-indicator">
        <span></span><span></span><span></span>
        <em>{statusText}</em>
      </div>
    {/if}

    {#if !agentState.busy && (totalTokens > 0 || agentState.lastMs > 0)}
      <div class="turn-foot" data-testid="agent-turn-foot">
        <span class="turn-meta">
          {#if totalTokens > 0}{tr('agent.usage', { prompt: agentState.usage?.prompt ?? 0, completion: agentState.usage?.completion ?? 0 })}{/if}
          {#if totalTokens > 0 && agentState.lastMs > 0}<span class="sep">·</span>{/if}
          {#if agentState.lastMs > 0}{tr('agent.turnTime', { s: (agentState.lastMs / 1000).toFixed(1) })}{/if}
          {#if turnTps > 0}<span class="sep">·</span><span data-testid="agent-turn-tps">{turnTps}tok/s</span>{/if}
          {#if agentState.lastCache}
            <span class="sep">·</span>
            <span
              class="cache"
              title={cacheTitle}
              data-testid="agent-cache"
              data-pct={cachePct}
            >{tr('agent.cache', { pct: cachePct })}</span>
          {/if}
          {#if agentState.lastCost}
            <span class="sep">·</span>
            <span class="cost" title={costTitle} data-testid="agent-cost">{costText}</span>
          {/if}
          {#if agentState.lastWrites > 0}
            <span class="sep">·</span>{tr('agent.writes', { n: agentState.lastWrites })}
          {/if}
        </span>
        {#if agentState.lastWrites > 0}
          <Button
            label={tr('agent.undoTurn')}
            variant="ghost"
            size="sm"
            testid="agent-undo-turn"
            onclick={() => void agentState.undoTurn()}
          />
        {/if}
      </div>
    {/if}
  </div>

  {#if viewing}
    <div
      class="stream subagent-view"
      data-testid="agent-subagent-view"
      style:padding-bottom="64px"
    >
      <div class="subagent-task" data-testid="agent-subagent-task">
        <div class="sub-from">
          <Icon name="bot" size={13} />
          <span>{tr('agent.subagent.mainAgent')}</span>
        </div>
        <div class="sub-task-bubble">{viewing.task}</div>
      </div>

      {#if viewing.tools.length}
        <SubagentTimeline items={viewing.tools} />
      {/if}

      {#if viewing.summary}
        <div class="msg assistant" data-testid="agent-subagent-summary">
          <div class="text md">{@html renderMarkdown(viewing.summary)}</div>
        </div>
      {:else if viewing.text && viewing.status !== 'running'}
        <div class="msg assistant" data-testid="agent-subagent-summary">
          <div class="text md">{@html renderMarkdown(viewing.text)}</div>
        </div>
      {/if}

      {#if viewing.status === 'running' && viewing.tools.length === 0}
        <div class="thinking" data-testid="agent-subagent-running">
          <span></span><span></span><span></span>
          <em>{subagentStatusLabel('running')}</em>
        </div>
      {/if}
    </div>
  {/if}

  {#if subs.length > 0 && !viewing}
    <SubagentDock {subs} bottom={composerH + 10} onOpen={(id) => (viewingId = id)} />
  {/if}

  {#if viewing}
    <div class="back-bar">
      <button
        type="button"
        class="back-btn"
        data-testid="agent-subagent-back"
        onclick={() => (viewingId = null)}
      >
        <Icon name="chevron-left" size={13} />
        <span>{tr('agent.subagent.back')}</span>
      </button>
    </div>
  {:else if activeAsk}
  <div class="composer ask-slot" bind:clientHeight={composerH} data-testid="agent-ask-slot">
    <AskUserCard msg={activeAsk} />
  </div>
  {:else}
  <!-- 悬浮输入框：绝对定位，消息区用它的真实高度留出底部空间。 -->
  <div class="composer" bind:clientHeight={composerH} data-testid="agent-composer">
    <!--
      插话队列：已经发出去但还在等本轮的下一次模型调用。放在输入框上沿而不是
      消息流里 —— 它还没进对话（可以改、可以撤），而消息流里的是历史。
    -->
    {#if agentState.queued.length}
      <div class="queued" data-testid="agent-queued">
        {#each agentState.queued as q (q.id)}
          <div class="queued-item" data-testid="agent-queued-item">
            <span class="queued-tag">{tr('agent.interject.waiting')}</span>
            <span class="queued-text">{q.text}</span>
            {#if q.images?.length}
              <span class="queued-n">{tr('agent.interject.images', { n: q.images.length })}</span>
            {/if}
            <button
              type="button"
              class="queued-btn"
              data-testid="agent-queued-edit"
              onclick={() => editQueued(q)}
            >{tr('agent.interject.edit')}</button>
            <button
              type="button"
              class="queued-btn"
              data-testid="agent-queued-cancel"
              onclick={() => agentState.removeQueued(q.id)}
            >{tr('agent.interject.cancel')}</button>
          </div>
        {/each}
      </div>
    {/if}

    {#if attachments.length}
      <div class="attachments">
        {#each attachments as a, i (i)}
          <div class="agent-thumb">
            <img src={a.url} alt={a.name} />
            <button
              type="button"
              class="agent-thumb-x"
              aria-label={tr('agent.removeImage')}
              data-testid="agent-remove-image"
              onclick={() => removeAttachment(i)}
            >
              <Icon name="x" size={10} />
            </button>
          </div>
        {/each}
      </div>
    {/if}

    {#if menuOpen}
      <div class="agent-menu" bind:this={menuEl} data-testid="agent-composer-menu">
        {#if showDrawerModelFilter}
          <input
            class="agent-menu-filter"
            type="text"
            autocomplete="off"
            spellcheck="false"
            data-exempt
            data-testid="agent-drawer-model-filter"
            placeholder={tr('agent.modelFilterPlaceholder')}
            value={modelFilter}
            oninput={(e) => (modelFilter = (e.currentTarget as HTMLInputElement).value)}
          />
        {/if}
        <div class="agent-menu-models">
          {#each drawerModels as m (m)}
            <button
              type="button"
              class="agent-menu-item"
              class:active={agentState.model === m}
              data-testid={`agent-model-option-${m}`}
              onclick={() => {
                agentState.setModel(m);
                modelFilter = '';
                menuOpen = false;
              }}
            >
              <span class="agent-grow">{m}</span>
              {#if agentState.model === m}<Icon name="check" size={11} />{/if}
            </button>
          {/each}
        </div>
        <div class="agent-menu-sep"></div>
        <div class="agent-menu-label">{tr('agent.composer.effort')}</div>
        {#each agentState.efforts as e (e)}
          <button
            type="button"
            class="agent-menu-item"
            class:active={agentState.prefs.effort === e}
            data-testid={`agent-effort-option-${e}`}
            onclick={() => {
              agentState.setPrefs({ effort: e });
              menuOpen = false;
            }}
          >
            <span class="agent-grow">{tr(EFFORT_LABEL[e])}</span>
            {#if agentState.prefs.effort === e}<Icon name="check" size={11} />{/if}
          </button>
        {/each}
        <div class="agent-menu-sep"></div>
        <!-- 换提供商在设置里做（那里有分组与品牌图）；这里只留一个入口。 -->
        <button
          type="button"
          class="agent-menu-item"
          data-testid="agent-menu-provider"
          onclick={() => {
            menuOpen = false;
            agentState.openSettings();
          }}
        >
          <ProviderLogo id={agentState.prefs.providerId} size={13} />
          &nbsp;<span class="agent-grow">{tr(agentState.provider.labelKey)}</span>
          <Icon name="chevron-right" size={11} />
        </button>
      </div>
    {/if}

    {#if slashOpen}
      <!--
        斜杠菜单：位置与模型菜单相同（输入框上方），宽度跟着抽屉走。
        高亮的是**键盘选中项**，所以用 `.selected` 而不是模型菜单那个表示
        「当前值」的 `.active` —— 两者语义不同，样式混用会让人以为已经改过设置。
      -->
      <div class="agent-menu slash-menu" data-testid="agent-slash-menu">
        {#each slashMatches as item, i (item.kind + ':' + item.id)}
          {@const hint = item.kind === 'command' ? tr(item.hintKey) : item.description}
          <button
            type="button"
            class="agent-menu-item slash-item"
            class:selected={i === slashIndex}
            data-testid={`agent-slash-${item.kind}-${item.id}`}
            onmouseenter={() => (slashIndex = i)}
            onclick={() => void pickSlash(item)}
          >
            <span class="slash-id">/{item.id}</span>
            <span class="slash-hint" title={hint}>{hint}</span>
          </button>
        {/each}
      </div>
    {/if}

    <div class="input-box">
      <!-- 标注进上下文的片段 / 排版元素：随这一条消息发出去，× 可单独撤掉。 -->
      {#if agentState.contextRefs.length}
        <div class="ctx-refs" data-testid="agent-context-refs">
          {#each agentState.contextRefs as ref (contextRefKey(ref))}
            <span class="ctx-ref" data-testid="agent-context-ref" data-kind={ref.kind}>
              <Icon name={ref.kind === 'clip' ? 'video' : 'type'} size={10} />
              <span
                class="ctx-ref-name"
                title={ref.kind === 'element'
                  ? tr('agent.contextRef.inClip', { name: ref.clipName })
                  : tr('agent.contextRef.clip')}
              >
                {ref.name || tr(ref.kind === 'clip' ? 'agent.contextRef.clip' : 'agent.contextRef.element')}
              </span>
              <button
                type="button"
                class="ctx-ref-x"
                aria-label={tr('agent.contextRef.remove')}
                data-testid="agent-context-ref-remove"
                onclick={() => agentState.removeContextRef(contextRefKey(ref))}
              >
                <Icon name="x" size={9} />
              </button>
            </span>
          {/each}
        </div>
      {/if}

      <!--
        用户点名的技能：与标注同一排的位置、同一套胶囊。区别是它带的是**打法**
        （正文直接进这条 user 消息），不是宾语。
      -->
      {#if agentState.skillRefs.length}
        <div class="ctx-refs" data-testid="agent-skill-refs">
          {#each agentState.skillRefs as name (name)}
            <span class="ctx-ref" data-testid="agent-skill-ref" data-kind="skill">
              <Icon name="wand-sparkles" size={10} />
              <span class="ctx-ref-name">/{name}</span>
              <button
                type="button"
                class="ctx-ref-x"
                aria-label={tr('agent.skill.remove')}
                data-testid="agent-skill-ref-remove"
                onclick={() => agentState.removeSkillRef(name)}
              >
                <Icon name="x" size={9} />
              </button>
            </span>
          {/each}
        </div>
      {/if}

      <textarea
        bind:this={textarea}
        bind:value={agentState.input}
        rows="2"
        spellcheck="false"
        data-exempt
        data-testid="agent-input"
        placeholder={tr('agent.placeholder')}
        onkeydown={onKeydown}
        oninput={autosize}
        onkeyup={syncSlash}
        onclick={syncSlash}
        onpaste={onPaste}
      ></textarea>

      <div class="input-foot">
        <input
          bind:this={fileInput}
          type="file"
          accept="image/*"
          multiple
          class="hidden-file"
          data-testid="agent-file-input"
          onchange={(e) => void addFiles((e.currentTarget as HTMLInputElement).files)}
        />
        <div class="composer-tools" bind:this={composerToolsEl}>
          <IconButton
            icon="plus"
            label={tr('agent.composer.moreTools')}
            size="sm"
            testid="agent-composer-plus"
            active={toolsMenuOpen}
            onclick={() => {
              toolsMenuOpen = !toolsMenuOpen;
              menuOpen = false;
            }}
          />
          {#if toolsMenuOpen}
            <div class="agent-menu tools-menu" role="menu" data-testid="agent-composer-tools-menu">
              <button
                type="button"
                class="agent-menu-item tools-item"
                role="menuitem"
                data-testid="agent-attach"
                onclick={() => {
                  toolsMenuOpen = false;
                  pickFiles();
                }}
              >
                <Icon name="image-plus" size={12} />
                <span>{tr('agent.attachImage')}</span>
              </button>
              <button
                type="button"
                class="agent-menu-item tools-item"
                class:active={agentState.prefs.reviewAfterTurn}
                role="menuitemcheckbox"
                aria-checked={agentState.prefs.reviewAfterTurn}
                data-testid="agent-review-toggle"
                onclick={() => {
                  agentState.setPrefs({ reviewAfterTurn: !agentState.prefs.reviewAfterTurn });
                  toolsMenuOpen = false;
                }}
              >
                <Icon name="microscope" size={12} />
                <span>{tr('agent.review.toggle')}</span>
                {#if agentState.prefs.reviewAfterTurn}
                  <span class="tools-check"><Icon name="check" size={11} /></span>
                {/if}
              </button>
            </div>
          {/if}
          <button
            type="button"
            class="profile-toggle"
            data-testid="agent-profile-toggle"
            data-state={agentState.profileChoice}
            data-profile={agentState.profile}
            aria-label={profileTip}
            use:tip={{ text: profileTip, placement: 'top' }}
            onclick={() => agentState.cycleProfile()}
          >
            <Icon name={PROFILE_ICON[agentState.profileChoice]} size={12} />
          </button>
        </div>
        <button
          type="button"
          class="model-chip"
          data-testid="agent-composer-meta"
          title={tr('agent.composer.more')}
          aria-expanded={menuOpen}
          onclick={() => {
            menuOpen = !menuOpen;
            toolsMenuOpen = false;
          }}
        >
          <ProviderLogo id={agentState.prefs.providerId} size={12} />
          <span class="model-name">{agentState.model}</span>
          <span class="sep">·</span>
          <span class="effort">{tr(effortKey)}</span>
          <Icon name="chevron-up" size={10} />
        </button>
        <span class="spacer"></span>
        <!-- 上下文用量：常驻在发送按钮左侧。75% 起琥珀、90% 起红色。 -->
        <span
          class="ctx-ring {ctxTone}"
          use:tip={{ text: ctxTitle, placement: 'top' }}
          aria-label={ctxTitle}
          data-testid="agent-context-ring"
          data-pct={ctxPct}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle class="track" cx="8" cy="8" r={CTX_R} />
            <circle
              class="agent-ring-fill"
              cx="8"
              cy="8"
              r={CTX_R}
              stroke-dasharray={CTX_C}
              stroke-dashoffset={ctxDash}
              transform="rotate(-90 8 8)"
            />
          </svg>
        </span>
        {#if agentState.busy}
          <!-- 停止与插话并存：运行期间仍然要能发（进队列），不能只剩「停」。 -->
          <IconButton
            icon="square"
            label={tr('agent.stop')}
            size="sm"
            testid="agent-stop"
            onclick={() => agentState.stop()}
          />
          <IconButton
            icon="corner-down-right"
            label={tr('agent.interject.send')}
            tipText={tr('agent.interject.tip')}
            size="sm"
            testid="agent-send"
            disabled={!canSend}
            onclick={send}
          />
        {:else}
          <IconButton
            icon="send"
            label={tr('agent.send')}
            size="sm"
            testid="agent-send"
            disabled={!canSend}
            onclick={send}
          />
        {/if}
      </div>
    </div>
  </div>
  {/if}
</aside>

<!-- 新会话会中断当前这一轮（`AgentChannel.clear()` → `session.clear()`）。 -->
{#if confirmNewChat}
  <ConfirmDialog
    title={tr('agent.newChatBusyTitle')}
    message={tr('agent.newChatBusyBody')}
    confirmLabel={tr('agent.newChatBusyConfirm')}
    cancelLabel={tr('app.back')}
    danger
    testid="confirm-agent-new-chat"
    onconfirm={() => {
      confirmNewChat = false;
      agentState.clear();
    }}
    oncancel={() => (confirmNewChat = false)}
  />
{/if}

{#if preview}
  <button type="button" class="lightbox" onclick={() => (preview = null)} aria-label={tr('agent.image')}>
    <AgentImage base64={preview.base64} mimeType={preview.mimeType} alt={preview.caption} />
  </button>
{/if}

{#if ctxMenu}
  <div
    class="ctx-menu"
    data-testid="agent-ctx-menu"
    style:left={`${ctxX}px`}
    style:top={`${ctxY}px`}
  >
    <button
      type="button"
      class="ctx-item"
      data-testid="agent-ctx-copy"
      disabled={!ctxMenu.text}
      onclick={() => void copyText(ctxMenu?.text ?? '')}
    >
      {tr('agent.ctx.copy')}
    </button>
    <button type="button" class="ctx-item" data-testid="agent-ctx-select-all" onclick={selectStream}>
      {tr('agent.ctx.selectAll')}
    </button>
    <button
      type="button"
      class="ctx-item"
      data-testid="agent-ctx-to-input"
      disabled={!ctxMenu.text}
      onclick={addSelectionToInput}
    >
      {tr('agent.ctx.toInput')}
    </button>
    <div class="ctx-sep"></div>
    <button type="button" class="ctx-item" data-testid="agent-ctx-copy-all" onclick={copyConversation}>
      {tr('agent.ctx.copyAll')}
    </button>
  </div>
{/if}

<style>
  .agent-drawer {
    position: relative;
    z-index: var(--z-drawer);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--drawer-bg);
    border-right: 1px solid var(--drawer-border);
    overflow: hidden;
  }
  .agent-drawer.resizing {
    user-select: none;
  }
  /* 拖入图片时的落点提示：盖住整条抽屉，给一个明确的可放手区域。 */
  .drop-overlay {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    background: color-mix(in srgb, var(--surface-0) 82%, transparent);
    border: 2px dashed var(--accent);
    color: var(--accent);
    font-size: var(--fs-sm);
    pointer-events: none;
  }
  .agent-drawer.dragging-files {
    outline: 1px dashed var(--accent);
    outline-offset: -1px;
  }
  /* 截图放大是「全屏浮层」：抽屉自带的 z-index 会被右侧检查器盖住，临时抬到
     modal 之下 —— 只在这一刻抬，平时仍守 z-drawer 的层级。 */
  .agent-drawer.preview-open {
    z-index: calc(var(--z-modal, 150) - 1);
  }
  .drawer-resize {
    position: absolute;
    right: 0;
    top: 0;
    bottom: 0;
    width: 4px;
    cursor: ew-resize;
    z-index: 1;
  }
  .drawer-resize:hover,
  .resizing .drawer-resize {
    background: var(--accent);
  }
  .drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    flex-shrink: 0;
    height: var(--topbar-h);
    padding: 0 var(--sp-2) 0 var(--sp-4);
    border-bottom: 1px solid var(--drawer-border);
  }
  .drawer-title {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .head-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .stream {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: 6px;
    /* 全局 app.css 把 UI 文本设为不可选；对话内容必须可选（复制 / 右键菜单）。 */
    user-select: text;
    -webkit-user-select: text;
  }
  .stream.hidden {
    display: none;
  }
  .subagent-view {
    padding-bottom: 64px;
  }
  .subagent-task {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sub-from {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--accent);
    font-size: 11px;
    font-weight: 500;
  }
  .sub-task-bubble {
    padding: 8px 10px;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .back-bar {
    position: absolute;
    left: calc(var(--sp-2) + 0.75rem);
    right: calc(var(--sp-2) + 0.75rem);
    bottom: var(--sp-2);
    z-index: 2;
    display: flex;
    justify-content: center;
  }
  .back-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 55%;
    max-width: 100%;
    height: 38px;
    padding: 0 18px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-1);
    color: var(--text-primary);
    font-size: 12px;
    cursor: pointer;
  }
  .back-btn:hover {
    background: var(--surface-hover);
  }
  .back-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  /* 禁止收缩：否则消息互相压扁、滚动条永远不出现（见文件头第 2 条）。 */
  .stream > * {
    flex: 0 0 auto;
  }
  /*
   * 长对话里屏外的旧消息不做布局 / 绘制（先别上真虚拟列表）。
   * **只给非最后一条**加：流式中的最后一条往往比视口高，给它 content-visibility
   * 会让滚动容器按固有尺寸估高/收起，`scrollTop = scrollHeight` 看起来没贴底。
   */
  .cv {
    content-visibility: auto;
    contain-intrinsic-size: auto 80px;
  }

  .empty {
    margin: auto 0;
    padding: var(--sp-3) 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .empty-brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .empty-brand-accent {
    /* 字标本身是 Outfit 轮廓；「Harness」用同一字体族与字重对齐。 */
    color: var(--accent);
    font-family: 'Outfit', var(--font-ui);
    font-size: 30px;
    letter-spacing: -1.5px;
    font-weight: 400;
    line-height: 1;
    white-space: nowrap;
  }
  .mode-switch {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .mode-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 34px;
    padding: 0 9px;
    border: none;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text-secondary);
    cursor: pointer;
    overflow: hidden;
    white-space: nowrap;
    transition:
      background-color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out),
      color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out),
      padding var(--motion-duration-enter, 120ms) var(--motion-ease, ease-out);
  }
  .mode-btn:hover:not(.active) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .mode-btn.active {
    padding: 0 12px;
    background: var(--accent-weak);
    color: var(--accent);
  }
  .mode-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .mode-label {
    max-width: 0;
    margin-left: 0;
    overflow: hidden;
    opacity: 0;
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
    transition:
      max-width var(--motion-duration-enter, 120ms) var(--motion-ease, ease-out),
      margin-left var(--motion-duration-enter, 120ms) var(--motion-ease, ease-out),
      opacity var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out);
  }
  .mode-btn.active .mode-label {
    max-width: 80px;
    margin-left: 6px;
    opacity: 1;
  }
  .empty-mode-desc {
    min-height: 16px;
    color: var(--text-muted);
    font-size: 11px;
    text-align: center;
    text-wrap: pretty;
  }

  .msg.user {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .user-images {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 4px;
    max-width: 88%;
  }
  .user-images :global(img) {
    width: 72px;
    height: 72px;
    object-fit: cover;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }
  .bubble {
    max-width: 88%;
    padding: 6px var(--sp-3);
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .msg.assistant {
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.6;
  }
  /*
   * 正文是 Markdown 渲染出来的 HTML，**不在 Svelte 的模板里** —— 所以每条规则
   * 都必须走 `:global()`，否则编译器给模板元素加的那个作用域类不会出现在
   * 注入的节点上，规则一条都不生效（表现是「有结构但完全没有样式」）。
   */
  .msg.assistant .md {
    word-break: break-word;
  }
  .msg.assistant .streaming {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .md :global(p) {
    margin: 0 0 6px;
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 4px 0 6px;
    padding-left: 18px;
  }
  .md :global(li) {
    margin: 2px 0;
  }
  .md :global(li::marker) {
    color: var(--text-muted);
  }
  .md :global(h1),
  .md :global(h2),
  .md :global(h3),
  .md :global(h4) {
    margin: 8px 0 4px;
    font-size: var(--fs-sm);
    font-weight: 600;
    line-height: 1.4;
  }
  .md :global(code) {
    padding: 1px 3px;
    background: var(--surface-2);
    border-radius: 3px;
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 10px;
  }
  .md :global(pre) {
    margin: 6px 0;
    padding: var(--sp-2);
    max-height: 260px;
    overflow: auto;
    background: var(--surface-0);
    border: 1px solid var(--border);
    border-radius: 3px;
  }
  .md :global(pre code) {
    padding: 0;
    background: transparent;
    color: var(--text-secondary);
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .md :global(a) {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .md :global(blockquote) {
    margin: 4px 0;
    padding-left: 8px;
    border-left: 2px solid var(--border);
    color: var(--text-muted);
  }
  .md :global(table) {
    margin: 6px 0;
    border-collapse: collapse;
    font-size: 10px;
  }
  .md :global(th),
  .md :global(td) {
    padding: 2px 6px;
    border: 1px solid var(--border);
    text-align: left;
  }
  .md :global(hr) {
    margin: 8px 0;
    border: 0;
    border-top: 1px solid var(--border);
  }
  .md :global(.md-img-alt) {
    color: var(--text-muted);
    font-style: italic;
  }

  .notice {
    padding: 2px var(--sp-2);
    border-left: 2px solid var(--warning);
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.5;
  }

  .shot {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    cursor: zoom-in;
  }
  /* 覆盖 app.css 的全局 button:hover 底色：图片块悬停只该有缩放指针，不带填充。 */
  button.shot:hover:not(:disabled),
  button.shot:focus-visible {
    background: transparent;
  }
  .shot :global(img) {
    display: block;
    width: 100%;
    height: auto;
    max-height: 240px;
    object-fit: contain;
    border-radius: 10px;
  }
  .shot-cap {
    padding: 3px var(--sp-2);
    background: var(--surface-1);
    color: var(--text-muted);
    font-size: 10px;
    text-align: left;
  }
  .shot-note {
    border: 1px dashed var(--border);
    border-radius: var(--radius-sm);
  }

  .error {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 6px var(--sp-2);
    border: 1px solid var(--border);
    border-left: 2px solid var(--danger);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    color: var(--text-primary);
    font-size: 11px;
    line-height: 1.5;
  }

  .thinking {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--text-muted);
    font-size: 10px;
  }
  .thinking span {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--text-muted);
    animation: agent-dot 1s ease-in-out infinite;
  }
  .thinking span:nth-child(2) {
    animation-delay: 0.15s;
  }
  .thinking span:nth-child(3) {
    animation-delay: 0.3s;
  }
  .thinking em {
    margin-left: 4px;
    font-style: normal;
  }
  @keyframes agent-dot {
    0%,
    100% {
      opacity: 0.25;
    }
    50% {
      opacity: 1;
    }
  }

  .turn-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding-top: 2px;
    color: var(--text-muted);
    font-size: 10px;
  }
  /*
   * 这一行是 token / 耗时 / 缓存 / 费用 / 写入次数拼起来的，很容易超出抽屉宽度。
   * 原来 nowrap + ellipsis 会把最后的「≈¥0.00xx」直接吞掉（用户看不到花了多少）；
   * 现在允许换行：完整信息比一行整齐重要。
   */
  .turn-meta {
    min-width: 0;
    overflow-wrap: anywhere;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
  }
  .turn-foot {
    align-items: flex-start;
  }
  .sep {
    margin: 0 3px;
  }

  /* --------------------------------------------------------- 悬浮输入框 */
  /*
   * 右侧多让出 ~0.75rem：抽屉的滚动条压在内容区右缘，输入框贴到 right: 4px 时
   * 会被滚动条盖住一截。左侧同步收窄，保持视觉居中。
   */
  .composer {
    position: absolute;
    left: calc(var(--sp-2) + 0.75rem);
    right: calc(var(--sp-2) + 0.75rem);
    bottom: var(--sp-2);
    z-index: 2;
  }
  .input-box {
    background: var(--surface-1);
    border: 1px solid var(--border-strong, var(--border));
    border-radius: var(--radius-md);
    padding: 6px 6px 4px;
  }
  .input-box:focus-within {
    border-color: var(--accent);
  }
  /*
   * 标注胶囊。与附图缩略图是两种东西：附图是**内容**（要模型看），胶囊是
   * **宾语**（这句话在说谁）—— 所以用 accent 淡底而不是缩略图边框。
   */
  .ctx-refs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 2px var(--sp-2) 4px;
  }
  .ctx-ref {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    max-width: 100%;
    padding: 1px 2px 1px 5px;
    background: var(--accent-weak);
    border: 1px solid var(--accent-border);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: 10px;
    line-height: 16px;
  }
  .ctx-ref-name {
    min-width: 0;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ctx-ref-x {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: 50%;
    color: var(--text-muted);
    cursor: pointer;
  }
  .ctx-ref-x:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  /*
   * 插话卡片：**虚线**边框 —— 它不是消息流里的历史，而是「还没送出去的话」，
   * 跟输入框是一伙的。实线会让人以为它已经进了对话。
   */
  .queued {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 0 0 var(--sp-2);
  }
  .queued-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px var(--sp-2);
    background: var(--surface-2);
    border: 1px dashed var(--border);
    border-radius: var(--radius-sm);
    font-size: 11px;
    color: var(--text-secondary);
  }
  .queued-tag {
    flex: none;
    color: var(--text-muted);
    font-size: 10px;
  }
  .queued-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .queued-n {
    flex: none;
    color: var(--text-muted);
    font-size: 10px;
  }
  .queued-btn {
    flex: none;
    padding: 0 4px;
    background: transparent;
    border: none;
    color: var(--text-muted);
    font-size: 10px;
    cursor: pointer;
  }
  .queued-btn:hover {
    color: var(--text-primary);
  }
  .cache {
    color: var(--text-secondary);
  }
  /* 费用：与缓存命中率同一行、同一视觉权重（都是「这轮花了多少」的注脚）。 */
  .cost {
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    cursor: help;
  }
  textarea {
    display: block;
    width: 100%;
    min-height: 40px;
    max-height: 132px;
    padding: 2px var(--sp-2);
    background: transparent;
    border: none;
    color: var(--text-primary);
    font-family: inherit;
    font-size: var(--fs-sm);
    line-height: 1.5;
    resize: none;
  }
  textarea:focus {
    outline: none;
  }
  textarea::placeholder {
    color: var(--text-muted);
  }
  .input-foot {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 2px;
  }
  .hidden-file {
    display: none;
  }
  .composer-tools {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .tools-menu {
    min-width: 168px;
    padding: 4px;
  }
  .tools-item {
    gap: 6px;
  }
  .tools-check {
    display: inline-flex;
    align-items: center;
    margin-left: auto;
    color: var(--accent);
  }
  .profile-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    cursor: pointer;
  }
  .profile-toggle:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .profile-toggle[data-state='auto'] {
    color: var(--text-secondary);
  }
  .profile-toggle[data-state='minimal'] {
    background: var(--accent-weak);
    color: var(--accent);
  }
  .profile-toggle[data-state='full'] {
    color: var(--text-muted);
  }
  .model-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 60%;
    padding: 2px var(--sp-2);
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 10px;
    cursor: pointer;
    overflow: hidden;
  }
  .model-chip:hover {
    background: var(--surface-hover);
    color: var(--text-secondary);
  }
  .model-name,
  .effort {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .spacer {
    flex: 1;
  }

  /* 上下文环形：常驻、不占位（16px），颜色只在 75% / 90% 变。 */
  .ctx-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    color: var(--text-muted);
  }
  .ctx-ring .track {
    fill: none;
    stroke: var(--border);
    stroke-width: 2;
  }
  .ctx-ring .agent-ring-fill {
    fill: none;
    /* 关键：让弧从 12 点方向开始（配合 rotate(-90)） */
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.3s ease;
  }
  .ctx-ring.warn {
    color: var(--warning);
  }
  .ctx-ring.danger {
    color: var(--danger);
  }

  .ctx-menu {
    position: fixed;
    z-index: var(--z-modal, 150);
    min-width: 168px;
    padding: 3px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    user-select: none;
  }
  .ctx-item {
    display: block;
    width: 100%;
    padding: 4px var(--sp-3);
    background: transparent;
    border: none;
    border-radius: 3px;
    color: var(--text-secondary);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .ctx-item:hover:not(:disabled) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .ctx-item:disabled {
    color: var(--text-muted);
    opacity: 0.5;
    cursor: default;
  }
  .ctx-sep {
    height: 1px;
    margin: 3px 2px;
    background: var(--border);
  }

  .attachments {
    display: flex;
    gap: 4px;
    padding: 0 2px var(--sp-2);
    overflow-x: auto;
  }
  .agent-thumb {
    position: relative;
    flex-shrink: 0;
  }
  .agent-thumb img {
    display: block;
    width: 48px;
    height: 48px;
    object-fit: cover;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }
  .agent-thumb-x {
    position: absolute;
    top: -5px;
    right: -5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    padding: 0;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 50%;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .agent-menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 4px);
    min-width: 190px;
    padding: var(--sp-2);
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    z-index: 3;
  }
  .agent-menu-label {
    padding: 2px var(--sp-2);
    color: var(--text-muted);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .agent-menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 4px var(--sp-2);
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .agent-menu-item:hover:not(.active) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .agent-menu-item.active {
    color: var(--accent);
  }
  /* 斜杠菜单吃满抽屉宽度：技能 id（`/beat-sync-edit`）比模型名长得多。 */
  .slash-menu {
    right: 0;
    min-width: 0;
    max-height: 260px;
    overflow-y: auto;
  }
  .slash-item {
    gap: var(--sp-2);
  }
  /* 键盘选中项。`/` 前缀单独染色：它是这个菜单的语法，不是名字的一部分。 */
  .slash-item.selected {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .slash-id {
    flex: none;
    color: var(--text-primary);
  }
  .slash-item.selected .slash-id {
    color: var(--accent);
  }
  .slash-hint {
    min-width: 0;
    overflow: hidden;
    color: var(--text-muted);
    font-size: 10px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agent-menu-sep {
    height: 1px;
    margin: var(--sp-2) 0;
    background: var(--border);
  }
  .agent-menu-models {
    max-height: 220px;
    overflow-y: auto;
  }
  .agent-menu-filter {
    width: 100%;
    height: 22px;
    margin-bottom: var(--sp-2);
    padding: 0 var(--sp-2);
    background: var(--surface-0);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: 11px;
  }
  .agent-menu-filter:focus {
    outline: none;
    border-color: var(--accent);
  }
  .agent-grow {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lightbox {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal, 150);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4vh 4vw;
    background: color-mix(in srgb, var(--surface-0) 88%, transparent);
    border: none;
    cursor: zoom-out;
  }
  .lightbox :global(img) {
    max-width: 100%;
    max-height: 100%;
    border: 1px solid var(--border);
  }

  @media (prefers-reduced-motion: reduce) {
    .thinking span {
      animation: none;
    }
  }
</style>
