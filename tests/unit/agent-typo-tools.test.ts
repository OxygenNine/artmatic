/**
 * 排版工具面的集成守卫（一次性反馈里的 1 / 2 / 4 / 5 / 6）。
 *
 * 用真的 `ProjectStore` + 真的控制平面：这几条要守的恰恰是「写入怎么落库、
 * 返回什么、撤销栈怎么记」——拿替身测等于把被测对象换掉。渲染 / DOM 在
 * Node 里不存在，所以 `typo_measure` 走估算分支（`estimated:true`），
 * 这也是它必须如实标注的原因。
 */

import { describe, expect, it } from 'vitest';
import { createControlPlane, type AgentControlPlane } from '../../src/agent/control-plane';
import type { ControlContext, ControlResult } from '../../src/agent/types';
import { ProjectStore } from '../../src/core/project-store';
import { createBlankProject } from '../../src/core/demo-project';
import type { Project } from '../../src/core/schema';
import { ICON_STROKE_WIDTH } from '../../src/typography/icon-shapes';
import { TOOL_BY_NAME, toolParameters } from '../../src/agent/tools';

interface Harness {
  store: ProjectStore;
  cp: AgentControlPlane;
}

function harness(project: Project = createBlankProject('typo-tools')): Harness {
  const store = new ProjectStore(project);
  const ctx: ControlContext = {
    getStore: () => store,
    getRenderer: () => null,
    getAssets: () => null,
    getPlayT: () => 0,
    setPlayT: () => {},
    getAudioBuffer: () => null,
    listProjects: () => [],
    saveProject: async () => false,
    openProject: async () => false,
    newProject: async () => null,
    cancelPendingGesture: () => {},
    refreshPreview: () => {},
  };
  return { store, cp: createControlPlane(ctx) };
}

async function ok<T>(p: Promise<ControlResult<T>>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(`期望成功，实际失败：${r.error.code} / ${r.error.message}`);
  return r.data;
}

async function code<T>(p: Promise<ControlResult<T>>): Promise<string> {
  const r = await p;
  if (r.ok) throw new Error(`期望失败，实际成功：${JSON.stringify(r.data)}`);
  return r.error.code;
}

/** 建一个文本片段，返回 clipId。 */
async function textClip(h: Harness): Promise<string> {
  const track = h.store.project.tracks.find((t) => t.kind === 'visual');
  if (!track) throw new Error('空白工程应当有一条视觉轨');
  const r = await ok(h.cp.addClip(track.id, { kind: 'text', start: 0, end: 4 }));
  return r.clipId;
}

describe('排版批量写', () => {
  it('typo_add_elements：一次调用一笔撤销，数组顺序即 z 序，回显落库值', async () => {
    const h = harness();
    const clipId = await textClip(h);

    const added = await ok(
      h.cp.addTypographyElements(clipId, [
        { kind: 'text', text: 'BODY', frame: { x: 100, y: 100, w: 260, h: 24 }, style: { fontSize: 20 } },
        {
          kind: 'shape',
          shape: 'frame',
          frame: { x: 60, y: 60, w: 400, h: 300 },
          stroke: { color: '#ffffff', width: 2 },
        },
        { kind: 'text', text: 'TITLE', frame: { x: 120, y: 110, w: 240, h: 40 }, style: { fontSize: 28 } },
      ]),
    );

    expect(added.elementIds).toHaveLength(3);
    expect(added.elements).toHaveLength(3);
    // 1) 形状给了 stroke 没给 fill ⇒ none；2) 顺序即 z 序。
    expect((added.elements[1] as { fill?: unknown }).fill).toEqual({ kind: 'none' });
    expect(added.elements.map((e) => e.id)).toEqual(added.elementIds);

    const doc = await ok(h.cp.getTypographyDoc(clipId, 'ids'));
    expect(doc.elements.map((e) => e.id)).toEqual(added.elementIds);
    expect(h.store.canUndo()).toBe(true);

    // 一笔撤销回到「空文档」，片段本身还在 —— 批量写只占一条记录。
    await ok(h.cp.undo());
    const afterUndo = await ok(h.cp.getTypographyDoc(clipId, 'ids'));
    expect(afterUndo.elements).toHaveLength(0);
    expect(h.store.findClip(clipId)).not.toBeNull();
  });

  it('typo_update_elements：全部 id 先校验，回显改后的元素', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const added = await ok(
      h.cp.addTypographyElements(clipId, [
        { kind: 'text', text: 'ONE', frame: { x: 0, y: 0, w: 200, h: 40 } },
        { kind: 'text', text: 'TWO', frame: { x: 0, y: 80, w: 200, h: 40 } },
      ]),
    );
    const [a, b] = added.elementIds as [string, string];

    const updated = await ok(
      h.cp.updateTypographyElements(clipId, [
        { elementId: a, patch: { frame: { h: 200 }, opacity: 0.5 } },
        { elementId: b, patch: { name: 'renamed' } },
      ]),
    );
    expect(updated.changed).toBe(2);
    expect(updated.elements[0]!.frame.h).toBe(200);
    expect(updated.elements[0]!.opacity).toBe(0.5);
    expect(updated.elements[1]!.name).toBe('renamed');

    // 一个坏 id 让整次调用在写入之前失败。
    const before = JSON.stringify(h.store.project);
    expect(
      await code(
        h.cp.updateTypographyElements(clipId, [
          { elementId: a, patch: { opacity: 1 } },
          { elementId: 'missing', patch: { opacity: 1 } },
        ]),
      ),
    ).toBe('not-found');
    expect(JSON.stringify(h.store.project)).toBe(before);
  });
});

describe('typo_measure', () => {
  it('给出文字溢出、相交与出画，并且纯读（不动版本）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const canvas = (await ok(h.cp.getTypographyDoc(clipId, 'ids'))).size;
    const added = await ok(
      h.cp.addTypographyElements(clipId, [
        // 长文 + 很矮的框：估算必然溢出。
        {
          kind: 'text',
          text: 'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG AND KEEPS RUNNING',
          frame: { x: 100, y: 100, w: 220, h: 20 },
          style: { fontSize: 20 },
          // autoHeight 会让高随内容、vertical overflow 记为 0；要测溢出就钉死高度。
          autoHeight: false,
        },
        // 与上一块相交。
        { kind: 'shape', shape: 'rect', frame: { x: 150, y: 110, w: 120, h: 120 } },
        // 出画：右边超出画布 180px。
        { kind: 'shape', shape: 'rect', frame: { x: canvas.w - 20, y: 0, w: 200, h: 100 } },
      ]),
    );
    const [body, overlap, outside] = added.elementIds as [string, string, string];

    const v0 = h.store.version;
    const before = JSON.stringify(h.store.project);
    const m = await ok(h.cp.measureTypography(clipId));
    expect(h.store.version).toBe(v0);
    expect(JSON.stringify(h.store.project)).toBe(before);

    expect(m.summary.elements).toBe(3);
    expect(m.summary.textOverflow).toContain(body);
    expect(m.summary.outside).toContain(outside);
    expect(m.summary.overlapPairs).toBeGreaterThan(0);
    expect(m.overlaps.some((p) => (p.a === body && p.b === overlap) || (p.a === overlap && p.b === body))).toBe(true);

    const text = m.elements.find((e) => e.id === body);
    expect(text?.text?.estimated).toBe(true);
    expect(text?.text?.overflowY).toBeGreaterThan(0);

    // 过滤 + 未知 id。
    const only = await ok(h.cp.measureTypography(clipId, [body]));
    expect(only.elements.map((e) => e.id)).toEqual([body]);
    expect(await code(h.cp.measureTypography(clipId, ['missing']))).toBe('not-found');
  });
});

describe('sceneVersion', () => {
  it('内容变化才让版本前进（给重复调用判据用）', async () => {
    const h = harness();
    const v0 = await ok(h.cp.sceneVersion());
    expect(v0.version).toBe(h.store.version);

    const clipId = await textClip(h);
    const v1 = await ok(h.cp.sceneVersion());
    expect(v1.version).toBeGreaterThan(v0.version);

    await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'x' }));
    const v2 = await ok(h.cp.sceneVersion());
    expect(v2.version).toBeGreaterThan(v1.version);

    // 纯读不推进版本。
    await ok(h.cp.getTypographyDoc(clipId, 'ids'));
    expect((await ok(h.cp.sceneVersion())).version).toBe(v2.version);
  });
});

/* ------------------------------------------------------------ 镜头与深度 */

describe('镜头（typo_set_camera）与元素景深', () => {
  it('镜头按出现的键合并，复位 = 删字段；都是一笔撤销', async () => {
    const h = harness();
    const clipId = await textClip(h);

    const a = await ok(h.cp.setTypographyCamera(clipId, { zoom: 1.6 }));
    expect(a.camera).toEqual({ x: 0, y: 0, zoom: 1.6, rot: 0 });

    // 只给 x —— zoom 必须保留（补默认值会把「只改一个键」变成「重置整份」）。
    const b = await ok(h.cp.setTypographyCamera(clipId, { x: 40 }));
    expect(b.camera).toEqual({ x: 40, y: 0, zoom: 1.6, rot: 0 });

    // 复位：字段整个删掉，读回不再给 camera。
    const reset = await ok(h.cp.setTypographyCamera(clipId, null));
    expect(reset.camera).toBeNull();
    const doc = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    expect((doc as { camera?: unknown }).camera).toBeUndefined();

    await ok(h.cp.undo());
    expect((await ok(h.cp.getTypographyDoc(clipId, 'full')) as { camera?: unknown }).camera).toEqual({
      x: 40,
      y: 0,
      zoom: 1.6,
      rot: 0,
    });
  });

  it('形状不对报 invalid-argument（不静默当复位）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    expect(await code(h.cp.setTypographyCamera(clipId, 'zoom'))).toBe('invalid-argument');
    expect(await code(h.cp.setTypographyCamera(clipId, 3))).toBe('invalid-argument');
  });

  it('depth 走 typo_update_element，回显成 0..1；null 删字段', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'T' }));

    const set = await ok(h.cp.updateTypographyElement(clipId, el.elementId, { depth: 1 }));
    expect((set.element as { depth?: number }).depth).toBe(1);
    // 越界夹到 1。
    const clamped = await ok(h.cp.updateTypographyElement(clipId, el.elementId, { depth: 4 }));
    expect((clamped.element as { depth?: number }).depth).toBe(1);
    const cleared = await ok(h.cp.updateTypographyElement(clipId, el.elementId, { depth: null }));
    expect((cleared.element as { depth?: number }).depth).toBeUndefined();
  });

  it('typo_replace_doc 把 camera 与 depth 一起搬（读回形状可原样写回）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'T' }));
    await ok(h.cp.updateTypographyElement(clipId, el.elementId, { depth: 0.6 }));
    await ok(h.cp.setTypographyCamera(clipId, { zoom: 1.4, rot: 12 }));

    const before = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    await ok(h.cp.replaceTypographyDoc(clipId, before));
    const after = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    expect((after as { camera?: unknown }).camera).toEqual({ x: 0, y: 0, zoom: 1.4, rot: 12 });
    expect((after.elements[0] as { depth?: number }).depth).toBe(0.6);
  });
});

describe('镜头关键帧（typo_set_camera_animation）', () => {
  it('整条通道覆盖写，读回在 cameraTracks；null / [] 删轨道', async () => {
    const h = harness();
    const clipId = await textClip(h);

    const w = await ok(h.cp.setTypographyCameraAnimation(clipId, 'zoom', [
      { t: 0, v: 1 },
      { t: 2, v: 2 },
    ]));
    expect(w.channel).toBe('zoom');
    expect(w.keys).toHaveLength(2);

    const full = (await ok(h.cp.getTypographyDoc(clipId, 'full'))) as {
      cameraTracks?: Record<string, unknown>;
    };
    expect(full.cameraTracks?.zoom).toEqual([
      { t: 0, v: 1 },
      { t: 2, v: 2 },
    ]);

    // 覆盖写：旧的两帧不留。
    await ok(h.cp.setTypographyCameraAnimation(clipId, 'zoom', [{ t: 1, v: 1.5 }]));
    const after = (await ok(h.cp.getTypographyDoc(clipId, 'full'))) as {
      cameraTracks?: Record<string, unknown>;
    };
    expect(after.cameraTracks?.zoom).toEqual([{ t: 1, v: 1.5 }]);

    // 删：读回不再给这个通道。
    await ok(h.cp.setTypographyCameraAnimation(clipId, 'zoom', null));
    const gone = (await ok(h.cp.getTypographyDoc(clipId, 'full'))) as {
      cameraTracks?: Record<string, unknown>;
    };
    expect(gone.cameraTracks).toBeUndefined();
  });

  it('通道名两种写法都收（zoom / camera.zoom）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const r = await ok(
      h.cp.setTypographyCameraAnimation(clipId, 'camera.rot', [{ t: 0, v: 15 }]),
    );
    expect(r.channel).toBe('rot');
  });

  it('通道 / 关键帧形状不对 = invalid-argument（不静默当成删轨道）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    expect(await code(h.cp.setTypographyCameraAnimation(clipId, 'pan', [{ t: 0, v: 1 }]))).toBe(
      'invalid-argument',
    );
    expect(await code(h.cp.setTypographyCameraAnimation(clipId, 'zoom', 'nope'))).toBe(
      'invalid-argument',
    );
    expect(
      await code(h.cp.setTypographyCameraAnimation(clipId, 'zoom', [{ t: 'x', v: 1 }])),
    ).toBe('invalid-argument');
    // 一帧都不合法就不许写进去（半途失败会留下用户没见过的状态）。
    const doc = (await ok(h.cp.getTypographyDoc(clipId, 'full'))) as { cameraTracks?: unknown };
    expect(doc.cameraTracks).toBeUndefined();
  });

  it('typo_replace_doc 原样搬 cameraTracks', async () => {
    const h = harness();
    const clipId = await textClip(h);
    await ok(
      h.cp.setTypographyCameraAnimation(clipId, 'x', [
        { t: 0, v: -40, ease: 'ease-in-out' },
        { t: 1.5, v: 40 },
      ]),
    );
    const before = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    await ok(h.cp.replaceTypographyDoc(clipId, before));
    const after = (await ok(h.cp.getTypographyDoc(clipId, 'full'))) as {
      cameraTracks?: Record<string, unknown>;
    };
    expect(after.cameraTracks?.x).toEqual([
      { t: 0, v: -40, ease: 'ease-in-out' },
      { t: 1.5, v: 40 },
    ]);
  });
});

/* ------------------------------------------------ 元素动画（Agent 反馈 10） */

describe('元素动画', () => {
  it('预设动画落库成结构化轨道，读回时给完整字段（不是只有 kind+duration）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'T' }));

    const r = await ok(
      h.cp.setTypographyAnimation(clipId, el.elementId, { preset: 'slide-in-up', duration: 0.8, loop: 'infinite' }),
    );
    const anims = (r.element as { animations?: Record<string, unknown>[] }).animations ?? [];
    // slide-in-up 动 transform.translateY + opacity ⇒ **每条一个属性**。
    expect(anims.map((a) => [a.kind, a.prop])).toEqual([
      ['tracks', 'y'],
      ['tracks', 'opacity'],
    ]);
    expect(anims[0]!.keys).toEqual([
      { t: 0, v: 80, ease: null },
      { t: 0.8, v: 0, ease: null },
    ]);
    expect(anims[0]!.duration).toBeCloseTo(0.8, 6);
    expect(anims[0]!.iterations).toBe('infinite');
  });

  it('旧式 keys 的 { beat } 按工程 BPM 换算成绝对秒（120BPM ⇒ 一拍 0.5s）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'T' }));
    // 工程默认 120BPM / offset 0；动画时长 1s ⇒ beat 1 = 0.5s。
    await ok(
      h.cp.setTypographyAnimation(clipId, el.elementId, {
        duration: 1,
        keys: [
          { at: { beat: 0 }, opacity: 0 },
          { at: { beat: 1 }, opacity: 1 },
        ],
      }),
    );
    const doc = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    const anim = (doc.elements[0] as { animations?: { kind?: string; prop?: string; keys?: unknown }[] })
      .animations?.[0];
    expect(anim?.kind).toBe('tracks');
    expect(anim?.prop).toBe('opacity');
    expect(anim?.keys).toEqual([
      { t: 0, v: 0, ease: null },
      { t: 0.5, v: 1, ease: null },
    ]);
  });

  it('预设名拼错时报 invalid-argument（不静默忽略）', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'T' }));
    expect(await code(h.cp.setTypographyAnimation(clipId, el.elementId, { preset: 'slideInUp' }))).toBe(
      'invalid-argument',
    );
    // animation:null 清空不需要合法预设。
    await ok(h.cp.setTypographyAnimation(clipId, el.elementId, null));
  });

  it('typo_add_element 可以一次就把动画带上', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const el = await ok(
      h.cp.addTypographyElement(clipId, {
        kind: 'text',
        text: 'T',
        animation: { preset: 'fade-in', duration: 0.5 },
      } as never),
    );
    const anims = (el.element as { animations?: unknown[] }).animations ?? [];
    expect(anims).toHaveLength(1);
  });
});

/**
 * 图标插入（`typo_search_icons` / `typo_add_icons`）。
 *
 * 这里跑到的是**真的 Lucide 数据**（`typography/icon-library.ts` 的 `?raw`
 * 懒加载在 vitest 里工作）—— 换成替身就等于不测「名字对不对、路径转得出来吗」，
 * 而那正是模型唯一会踩的两件事。
 */
describe('排版图标', () => {
  it('搜索：多词 AND、空查询从头列、非拉丁字母查询返回空', async () => {
    const h = harness();

    const hit = await ok(h.cp.searchTypographyIcons('arrow up', 5));
    expect(hit.total).toBeGreaterThan(0);
    expect(hit.names.length).toBeLessThanOrEqual(5);
    // 前缀命中排最前、名字短的在前面 ⇒ 一定含 `arrow-up` 自己。
    expect(hit.names).toContain('arrow-up');

    const start = await ok(h.cp.searchTypographyIcons('', 3));
    expect(start.names).toHaveLength(3);
    expect(start.total).toBeGreaterThan(1000);

    // 中文查询不命中任何 kebab-case 名字 —— 返回全量才是「搜索没反应」的假象。
    expect((await ok(h.cp.searchTypographyIcons('箭头'))).names).toEqual([]);
  });

  it('插入：元素名 = 图标名、默认无填充 + 等比描边、一笔撤销', async () => {
    const h = harness();
    const clipId = await textClip(h);

    const added = await ok(h.cp.addTypographyIcons(clipId, { names: ['arrow-up', 'search'] }));
    expect(added.elementIds).toHaveLength(2);
    expect(added.elements.map((e) => e.name)).toEqual(['arrow-up', 'search']);

    const first = added.elements[0] as unknown as {
      shape?: string;
      fill?: unknown;
      stroke?: { width: number };
      frame: { x: number; y: number; w: number; h: number };
      path?: string;
    };
    expect(first.shape).toBe('svg');
    expect(first.fill).toEqual({ kind: 'none' });
    // 线宽是 24 单位制里的 2 换算到 0..100 盒（100/12）—— 不是字面量 2。
    expect(first.stroke?.width).toBeCloseTo(ICON_STROKE_WIDTH, 5);
    expect(first.path).toBeTruthy();

    // 两个图标排成网格，不叠在同一处。
    const second = added.elements[1] as unknown as { frame: { x: number; y: number } };
    expect(second.frame.x === first.frame.x && second.frame.y === first.frame.y).toBe(false);

    // 一次调用一笔撤销。
    await ok(h.cp.undo());
    const after = await ok(h.cp.getTypographyDoc(clipId, 'ids'));
    expect(after.elements).toHaveLength(0);
  });

  it('插入：未知名字在改动之前报错，并把错名全列出来', async () => {
    const h = harness();
    const clipId = await textClip(h);
    const before = JSON.stringify(h.store.project);

    const r = await h.cp.addTypographyIcons(clipId, { names: ['arrow-up', 'not-an-icon'] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('not-found');
    // 一条合法名字也不许先落地（「先全部加载成功再写」）。
    expect(JSON.stringify(r.error)).toContain('not-an-icon');
    expect(JSON.stringify(h.store.project)).toBe(before);
  });

  it('插入：`frame` 只在单个图标时生效（多个会叠在一起）', async () => {
    const h = harness();
    const clipId = await textClip(h);

    const one = await ok(
      h.cp.addTypographyIcons(clipId, { names: ['star'], frame: { x: 10, y: 20, w: 64, h: 64 } }),
    );
    const frame = (one.elements[0] as unknown as { frame: { x: number; y: number; w: number } }).frame;
    expect([frame.x, frame.y, frame.w]).toEqual([10, 20, 64]);

    const many = await ok(
      h.cp.addTypographyIcons(clipId, { names: ['star', 'heart'], frame: { x: 10, y: 20, w: 64, h: 64 } }),
    );
    const spots = many.elements.map((e) => (e as unknown as { frame: { x: number; y: number; w: number } }).frame);
    // 多个图标走 iconGridFrames 的居中网格，`frame` 不会被套在每一格上。
    expect(spots.every((f) => !(f.x === 10 && f.y === 20 && f.w === 64))).toBe(true);
    expect(spots[0]!.x).not.toBe(spots[1]!.x);
  });
});

describe('排版嵌套 payload 的 JSON Schema', () => {
  it('typo_replace_doc.doc / typo_add_element.element 给出真实对象形状而不是任意 JSON', () => {
    const docParam = (toolParameters(TOOL_BY_NAME.get('typo_replace_doc')!).properties as Record<string, { doc?: unknown }>).doc as {
      type?: unknown;
      properties?: Record<string, unknown>;
    };
    expect(docParam.type).toBe('object');
    expect(docParam.properties?.elements).toBeTruthy();
    expect(docParam.properties?.size).toBeTruthy();
    expect(docParam.properties?.background).toBeTruthy();

    const addParam = (toolParameters(TOOL_BY_NAME.get('typo_add_element')!).properties as Record<string, unknown>)
      .element as { properties?: Record<string, unknown> } | undefined;
    expect(addParam?.properties?.kind).toBeTruthy();
    expect(addParam?.properties?.frame).toBeTruthy();
    expect(addParam?.properties?.style).toBeTruthy();
    expect(addParam?.properties?.autoHeight).toBeTruthy();
    // 阴影单位在 schema 描述里也能看到
    expect(JSON.stringify(addParam)).toContain('MULTIPLES of fontSize');
  });

  it('typo_layout 的 margin 描述覆盖 align 与默认边距', () => {
    const spec = TOOL_BY_NAME.get('typo_layout')!;
    expect(spec.description).toContain('align');
    expect(spec.description).toContain('0.06');
    const margin = spec.params.find((p) => p.key === 'margin');
    expect(margin?.desc).toContain('align');
  });
});

/**
 * 图片元素工具（滤镜等效果字段 + 裁剪 / 对齐 / 裁剪为形状）。
 *
 * 这些动作原先只有编辑器 Ribbon 够得着；这里钉住控制平面这一侧的形状、回读与
 * 校验前置，保证「用户能点的图片工具，Agent 都能用」。
 */
describe('排版图片工具', () => {
  function imageProject(): { h: Harness; clipId: string; imgId: string; assetId: string } {
    const project = createBlankProject('img-tools');
    project.assets['img1'] = { id: 'img1', kind: 'image', name: 'pic.png', size: { w: 400, h: 200 } };
    return { h: harness(project), clipId: '', imgId: '', assetId: 'img1' };
  }

  async function addImage(
    h: Harness,
    clipId: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const added = await ok(
      h.cp.addTypographyElement(clipId, {
        kind: 'image',
        assetId: 'img1',
        frame: { x: 0, y: 0, w: 400, h: 200 },
        ...extra,
      } as never),
    );
    return added.elementId;
  }

  it('typo_update_element：crop 可写、crop:null 恢复整图（与编辑器「恢复整图」同一语义）', async () => {
    const { h, assetId } = imageProject();
    const clipId = await textClip(h);
    const id = await addImage(h, clipId);

    const cropped = await ok(
      h.cp.updateTypographyElement(clipId, id, { crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 } }),
    );
    expect(cropped.changed).toBe(true);
    expect((cropped.element as { crop?: unknown }).crop).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 });

    const restored = await ok(h.cp.updateTypographyElement(clipId, id, { crop: null }));
    expect(restored.changed).toBe(true);
    expect((restored.element as { crop?: unknown }).crop).toBeUndefined();

    const bad = await h.cp.updateTypographyElement(clipId, id, { crop: { x: 0, y: 0, w: 1 } } as never);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('invalid-argument');
    expect(assetId).toBe('img1');
  });

  it('typo_add_element：图片可以一次带上效果字段；图形可以带 imageFill', async () => {
    const { h } = imageProject();
    const clipId = await textClip(h);
    const imageId = await addImage(h, clipId, {
      fit: 'cover',
      adjust: { brightness: 20 },
      recolor: { color: '#ff0000', shadow: '#0000ff', amount: 0.7 },
      border: { color: '@accent1', width: 6 },
      filter: { id: 'duotone', amount: 0.8, shadow: '#112233', highlight: '#aabbcc' },
    });
    const doc = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    const img = doc.elements.find((e) => e.id === imageId) as unknown as {
      fit?: string;
      adjust?: unknown;
      recolor?: unknown;
      border?: unknown;
      filter?: unknown;
    };
    expect(img.fit).toBe('cover');
    expect(img.adjust).toEqual({
      brightness: 20,
      contrast: 0,
      saturation: 0,
      sharpen: 0,
      soften: 0,
    });
    expect(img.recolor).toEqual({ color: '#ff0000', shadow: '#0000ff', amount: 0.7 });
    expect(img.border).toEqual({ color: '@accent1', width: 6 });
    expect(img.filter).toEqual({
      id: 'duotone',
      amount: 0.8,
      shadow: '#112233',
      highlight: '#aabbcc',
    });

    const shape = await ok(
      h.cp.addTypographyElement(clipId, {
        kind: 'shape',
        shape: 'ellipse',
        frame: { x: 0, y: 0, w: 200, h: 200 },
        imageFill: { assetId: 'img1', fit: 'cover' },
      } as never),
    );
    expect((shape.element as { imageFill?: unknown }).imageFill).toEqual({ assetId: 'img1', fit: 'cover' });
  });

  it('typo_image_op crop-aspect / crop-reset：居中裁剪、contain 提成 cover、恢复整图', async () => {
    const { h, assetId } = imageProject();
    const clipId = await textClip(h);
    const id = await addImage(h, clipId);

    // 400×200 裁成 1:1：源图取中间 200×200 的窗口 → x=0.25,w=0.5。
    const res = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'crop-aspect', elementIds: [id], ratio: 1 }),
    );
    expect(res).toEqual({ elementIds: [id], changed: 1 });
    const after = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    const el = after.elements.find((e) => e.id === id) as unknown as {
      crop?: unknown;
      fit?: string;
    };
    expect(el.crop).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
    // 默认 contain 会留边 → 提到 cover。
    expect(el.fit).toBe('cover');

    // 裁成 2:1（原比例）：整图窗口，crop 仍是四边 0..1。
    const wide = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'crop-aspect', elementIds: [id], ratio: 2 }),
    );
    expect(wide.changed).toBe(1);
    const wideEl = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      crop?: { x: number; y: number; w: number; h: number };
    };
    expect(wideEl.crop!.x).toBeCloseTo(0, 5);
    expect(wideEl.crop!.w).toBeCloseTo(1, 5);

    const reset = await ok(h.cp.imageTypographyOp(clipId, { op: 'crop-reset', elementIds: [id] }));
    expect(reset).toEqual({ elementIds: [id], changed: 1 });
    const finalEl = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      crop?: unknown;
    };
    expect(finalEl.crop).toBeUndefined();
    expect(assetId).toBe('img1');
  });

  it('typo_image_op crop-box：局部裁剪框缩小 frame 并写 crop', async () => {
    const { h } = imageProject();
    const clipId = await textClip(h);
    const id = await addImage(h, clipId);

    const box = { x0: 0, y0: 0, x1: 200, y1: 200 };
    const res = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'crop-box', elementIds: [id], box }),
    );
    expect(res.changed).toBe(1);
    const el = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      frame: { x: number; y: number; w: number; h: number; rot: number };
      crop?: { x: number; y: number; w: number; h: number };
      fit?: string;
    };
    expect(el.frame.w).toBeCloseTo(200, 2);
    expect(el.frame.h).toBeCloseTo(200, 2);
    expect(el.crop!.x).toBeCloseTo(0, 4);
    expect(el.crop!.w).toBeCloseTo(0.5, 4);
    expect(el.fit).toBe('contain');

    // 只允许恰好一个元素。
    const bad = await h.cp.imageTypographyOp(clipId, { op: 'crop-box', elementIds: [id, id], box });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('invalid-argument');
  });

  it('typo_image_op clip-shape：就地变成图形 + imageFill，保留 id / 动画 / 组', async () => {
    const { h } = imageProject();
    const clipId = await textClip(h);
    const id = await addImage(h, clipId, {
      animation: { preset: 'fade-in', duration: 0.5 },
    });

    const res = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'clip-shape', elementIds: [id], shape: 'ellipse' }),
    );
    expect(res).toEqual({ elementIds: [id], changed: 1 });
    const el = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      id: string;
      kind: string;
      shape?: string;
      imageFill?: unknown;
      animations?: unknown[];
      fill?: unknown;
    };
    expect(el.id).toBe(id);
    expect(el.kind).toBe('shape');
    expect(el.shape).toBe('ellipse');
    expect(el.imageFill).toEqual({ assetId: 'img1', fit: 'cover' });
    expect(el.fill).toEqual({ kind: 'none' });
    expect(el.animations?.length).toBe(1);

    // line 没有面积，必须拒绝且不改文档。
    const before = JSON.stringify(h.store.project);
    const line = await h.cp.imageTypographyOp(clipId, {
      op: 'clip-shape',
      elementIds: [id],
      shape: 'line',
    });
    expect(line.ok).toBe(false);
    if (!line.ok) expect(line.error.code).toBe('invalid-argument');
    expect(JSON.stringify(h.store.project)).toBe(before);
  });

  it('typo_image_op align-canvas：center / stretch 与模式校验', async () => {
    const { h } = imageProject();
    const clipId = await textClip(h);
    const id = await addImage(h, clipId, { frame: { x: 10, y: 20, w: 400, h: 200 } });
    const doc0 = await ok(h.cp.getTypographyDoc(clipId, 'full'));
    const canvas = doc0.size;

    const centered = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'align-canvas', elementIds: [id], mode: 'center' }),
    );
    expect(centered.changed).toBe(1);
    let el = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      frame: { x: number; y: number; w: number; h: number };
    };
    expect(el.frame.x).toBeCloseTo((canvas.w - 400) / 2, 2);
    expect(el.frame.y).toBeCloseTo((canvas.h - 200) / 2, 2);

    const stretched = await ok(
      h.cp.imageTypographyOp(clipId, { op: 'align-canvas', elementIds: [id], mode: 'stretch' }),
    );
    expect(stretched.changed).toBe(1);
    const after = (await ok(h.cp.getTypographyDoc(clipId, 'full'))).elements.find((e) => e.id === id) as unknown as {
      frame: { x: number; y: number; w: number; h: number };
      fit?: string;
    };
    expect(after.frame).toMatchObject({ x: 0, y: 0, w: canvas.w, h: canvas.h });
    expect(after.fit).toBe('fill');

    const bad = await h.cp.imageTypographyOp(clipId, {
      op: 'align-canvas',
      elementIds: [id],
      mode: 'diagonal' as never,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('invalid-argument');

    // 不是图片 / 不存在的 id 在改动之前报错。
    const textId = (await ok(h.cp.addTypographyElement(clipId, { kind: 'text', text: 'X' }))).elementId;
    await ok(
      h.cp.addTypographyElement(clipId, {
        kind: 'shape',
        shape: 'rect',
        frame: { x: 0, y: 0, w: 10, h: 10 },
      }),
    );
    const lines = await code(
      h.cp.imageTypographyOp(clipId, { op: 'align-canvas', elementIds: [textId], mode: 'center' }),
    );
    expect(lines).toBe('invalid-argument');
  });
});
