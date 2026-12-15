import { describe, expect, it } from 'vitest';
import { ARCHIVE_EFFECT_GROUP, EFFECT_CATALOG, isEffectArchived } from '../../src/effects/catalog';
import {
  EFFECT_INTENTS,
  EFFECT_INTENT_BY_ID,
  effectIntentOf,
} from '../../src/effects/taxonomy';
import { getEffect, listBuiltinEffects } from '../../src/effects/registry';
import { THUMB_BASES, isThumbGeneratorId, thumbGeneratorId } from '../../src/effects/thumbnails/bases';
import { LOCALES } from '../../src/i18n/locales';

/**
 * 目录表（`effects/catalog.ts`）的守卫。
 *
 * 目录是**第三个**每新增特效都要碰的地方（def + glsl + 这里），所以摩擦必须
 * 变成一声明确的报错，而不是「缩略图缺一张、筛选里少一个」这种要肉眼才发现的事。
 *
 * 刻意**不写**的一条：断言 `descKey` 在文案表里存在。`descKey` 的类型是
 * `MessageKey`（= 全部合法键的联合），拼错在 `svelte-check` 就报了 ——
 * 再写一条永远绿的断言，只会让人以为这里有防线。
 *
 * 遍历用 `listBuiltinEffects()` 而**不是** `listEffects()`：目录表是构建期
 * 随内置特效一起发出去的，插件特效自带元数据（`entry.meta`），本来就不该出现在
 * 这张表里。用全量清单的话，运行期挂一个插件就会让这条守卫误报。
 */

const EFFECTS = listBuiltinEffects().map((e) => e.id);

describe('特效目录：覆盖完整', () => {
  it('注册表非空（守卫本身要有覆盖面）', () => {
    expect(EFFECTS.length).toBeGreaterThan(50);
  });

  it('每个注册的特效都有目录条目', () => {
    const missing = EFFECTS.filter((id) => !EFFECT_CATALOG[id]);
    expect(
      missing,
      '这些特效没有缩略图底图 / 说明 / 分类 → 在选择器里会缺图或漏筛',
    ).toEqual([]);
  });

  it('目录里没有孤儿（每个条目都对应真实特效）', () => {
    const known = new Set(EFFECTS);
    const orphans = Object.keys(EFFECT_CATALOG).filter((id) => !known.has(id));
    expect(orphans, '目录里有已被删除/改名的特效').toEqual([]);
  });

  it('每条目录都有 Agent 专用详细说明，不是界面短 gloss 的复读', () => {
    const locale = LOCALES['zh-CN'] as Record<string, string>;
    const problems: string[] = [];
    const seen = new Map<string, string>();
    for (const [id, entry] of Object.entries(EFFECT_CATALOG)) {
      const agent = locale[entry.agentDescKey];
      const gloss = locale[entry.descKey];
      if (!agent || !agent.trim()) problems.push(`${id}: 缺 ${entry.agentDescKey}`);
      else if (agent === gloss) problems.push(`${id}: 与短 gloss 相同`);
      else if (agent.length < 40) problems.push(`${id}: 太短（${agent.length} 字）`);
      else if (seen.has(agent)) problems.push(`${id}: 与 ${seen.get(agent)} 重复`);
      else seen.set(agent, id);
    }
    expect(problems, 'Agent 描述缺失 / 照抄 / 过短').toEqual([]);
  });

  it('每个内置特效恰好落在一个合法画面意图上，且没有未知组', () => {
    const valid = new Set(EFFECT_INTENTS.map((x) => x.id));
    for (const id of EFFECTS) {
      const intent = effectIntentOf(id);
      expect(valid, `${id} 的意图非法：${intent}`).toContain(intent);
      expect(EFFECT_INTENT_BY_ID[id], `${id} 没有在 taxonomy 里登记`).toBeTruthy();
    }
    const unknown = Object.keys(EFFECT_INTENT_BY_ID).filter((id) => !EFFECTS.includes(id));
    expect(unknown, 'taxonomy 里有不存在 / 改名的特效').toEqual([]);
  });

  it('每个画面意图都有文案，且非空组大小合理', () => {
    const locale = LOCALES['zh-CN'] as Record<string, string>;
    for (const def of EFFECT_INTENTS) {
      expect(locale[def.labelKey], `缺文案 ${def.labelKey}`).toBeTruthy();
      expect(locale[def.descKey], `缺文案 ${def.descKey}`).toBeTruthy();
    }
    const counts = new Map<string, number>();
    for (const id of EFFECTS) {
      if (isEffectArchived(id)) continue;
      const k = effectIntentOf(id);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    for (const def of EFFECT_INTENTS) {
      if (def.id === 'other') continue;
      const n = counts.get(def.id) ?? 0;
      expect(n, `${def.labelKey} 是空组`).toBeGreaterThan(0);
      expect(n, `${def.labelKey} 组太大（${n}），继续拆`).toBeLessThanOrEqual(20);
    }
    expect(ARCHIVE_EFFECT_GROUP).toBe('archive');
  });
});

describe('缩略图底图', () => {
  it('每条目录的底图都是已定义的底图', () => {
    const ids = new Set(THUMB_BASES.map((b) => b.id));
    const bad = Object.entries(EFFECT_CATALOG)
      .filter(([, e]) => !ids.has(e.base))
      .map(([id, e]) => `${id} → ${e.base}`);
    expect(bad).toEqual([]);
  });

  // 每张底图都要有人用 —— 没人用的底图是白写的，而且它占着「择图理由表」一行，
  // 会让下一个人以为那条路径被验证过。加底图就要有特效用它。
  it('每张底图都至少被一个特效用到', () => {
    const used = new Set(Object.values(EFFECT_CATALOG).map((e) => e.base));
    const unused = THUMB_BASES.map((b) => b.id).filter((id) => !used.has(id));
    expect(unused, '这些底图没有任何特效在用').toEqual([]);
  });

  // 需求明确点名的两条择图要求，钉死在测试里：它们最容易在后续调整中被"顺手改掉"，
  // 而改坏的观感是「缩略图看不出变化」，非常容易被当成"这个特效本来就这样"。
  it('去饱和度用高饱和彩条，不用灰阶底图', () => {
    expect(EFFECT_CATALOG['bleach']!.base).toBe('bars');
  });

  it('通道错位用纯黑白底图（彩条上看不出通道分离）', () => {
    expect(EFFECT_CATALOG['channel-split']!.base).toBe('mandel');
    expect(EFFECT_CATALOG['channel-split-prism']!.base).toBe('mandel');
  });

  // 运动类特效在**静止**底图上运动量恒为 0 —— 缩略图会是纯黑。所以它们必须
  // 落在会动的底图上。这条守的是「底图选错 = 缩略图空白」这一类。
  it('按运动量工作的特效落在会动的底图上', () => {
    for (const id of ['motion-mask', 'fast-mosh', 'kino-datamosh', 'optical-flow']) {
      expect(EFFECT_CATALOG[id]!.base, `${id} 在静止底图上什么都看不到`).toBe('scroll');
    }
  });

  it('伪 generator id 有前缀，且能被识别', () => {
    expect(thumbGeneratorId('bars')).toBe('thumb:bars');
    expect(isThumbGeneratorId('thumb:bars')).toBe(true);
    expect(isThumbGeneratorId('bars')).toBe(false);
    // 底图 id 不许和真生成器撞（撞了就会被 resolver 误判成真生成器）
    for (const b of THUMB_BASES) expect(isThumbGeneratorId(b.id)).toBe(false);
  });

  /*
   * `previewParams` 的键必须是这个特效**真的有的**参数。
   *
   * 写错一个键不会报任何错：`?? defaultValue` 会静默忽略它，于是缩略图又回到
   * 「默认参数下的样子」—— 而给时域特效配这条配方的唯一理由就是默认参数下
   * 看不出特效，所以漏掉之后**症状与没写一模一样**。
   */
  it('previewParams 只写真实存在的参数键', () => {
    const bad: string[] = [];
    for (const [id, entry] of Object.entries(EFFECT_CATALOG)) {
      if (!entry.previewParams) continue;
      const keys = new Set(getEffect(id)!.params.map((p) => p.key));
      for (const k of Object.keys(entry.previewParams)) {
        if (!keys.has(k)) bad.push(`${id}.${k}`);
      }
    }
    expect(bad, '这些缩略图配方写了不存在的参数 → 静默忽略').toEqual([]);
  });
});

describe('意图覆盖', () => {
  it('用户举例的归类落在对应意图上', () => {
    expect(effectIntentOf('melt')).toBe('distort');
    expect(effectIntentOf('fiber-displace')).toBe('distort');
    expect(effectIntentOf('swirl')).toBe('distort');
    expect(effectIntentOf('composite')).toBe('degrade');
    expect(effectIntentOf('soviet-quality')).toBe('degrade');
    expect(effectIntentOf('channel-split')).toBe('channel-split');
    expect(effectIntentOf('slices')).toBe('tear');
    expect(effectIntentOf('jitter')).toBe('jitter');
    expect(effectIntentOf('pixel-sort')).toBe('fragment');
  });

  it('插件没有声明意图时落到 other，而不是猜一个内置组', () => {
    expect(effectIntentOf('my-plugin/scanline')).toBe('other');
  });
});
