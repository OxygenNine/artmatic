import { describe, expect, it } from 'vitest';
import {
  DEF_SYNONYMS,
  ambiguousAliases,
  defAliasTables,
  resolveDefId,
} from '../../src/agent/def-aliases';
import { listEffects } from '../../src/effects/registry';
import { listGenerators } from '../../src/algos/registry';
import { listTransitions } from '../../src/effects/transitions/registry';

/**
 * def 别名表（「辉光」→ `glow`）。
 *
 * 这张表有两个消费者，错法各不相同：
 * - 控制平面靠它把用户 / 模型的词折回 id —— 折错 = 挂了另一个特效，画面不对但没报错；
 * - 能力清单把它整份吐给模型 —— 同一个别名挂两个 id 时模型两边都看见，选哪边是随机的。
 *
 * 所以守卫钉两件事：**每条同义词都得指向真实存在的 id**、**没有别名是歧义的**。
 */

describe('def 别名表', () => {
  it('每个内置 def 都至少有一个别名（显示名自动派生）', () => {
    const tables = defAliasTables();
    const effectIds = new Set(Object.values(tables.effects));
    const generatorIds = new Set(Object.values(tables.generators));
    const transitionIds = new Set(Object.values(tables.transitions));

    // 插件可以一条别名都没有（名字来自插件自己），内置的不行：漏一条的表现是
    // 「模型照着清单写中文名，控制平面说不存在」。
    const missingEffects = listEffects()
      .filter((e) => !e.pluginId)
      .map((e) => e.id)
      .filter((id) => !effectIds.has(id));
    expect(missingEffects).toEqual([]);
    // 归档的生成器只留「点过一个不熟的 id 时能查到」这一条用途，它的中文名
    // 通常被替代它的那版占着（`黑洞` → black-hole-three），不参与这条断言。
    expect(
      listGenerators()
        .filter((g) => !g.archived && !g.pluginId)
        .map((g) => g.id)
        .filter((id) => !generatorIds.has(id)),
    ).toEqual([]);
    expect(
      listTransitions()
        .map((t) => t.id)
        .filter((id) => !transitionIds.has(id)),
    ).toEqual([]);
  });

  it('没有别名同时指向两个 id', () => {
    expect(ambiguousAliases()).toEqual([]);
  });

  it('手工同义词的键都是真的 id（写错就等于没写）', () => {
    const ids = {
      effect: new Set(listEffects().map((e) => e.id)),
      generator: new Set(listGenerators().map((g) => g.id)),
      transition: new Set(listTransitions().map((t) => t.id)),
    };
    for (const kind of ['effect', 'generator', 'transition'] as const) {
      for (const id of Object.keys(DEF_SYNONYMS[kind])) {
        expect(ids[kind].has(id), `${kind} 同义词表里的 ${id} 不是合法 id`).toBe(true);
      }
    }
  });

  it('中文与同义词都能折回 id；合法 id 原样返回', () => {
    expect(resolveDefId('effect', '辉光')).toBe('glow');
    expect(resolveDefId('effect', '老电视')).toBe('vhs');
    expect(resolveDefId('effect', '马赛克')).toBe('pixelate');
    expect(resolveDefId('generator', '生命游戏')).toBe('game-of-life');
    expect(resolveDefId('generator', '兰顿蚂蚁')).toBe('langtons-ant');
    // id 优先：永远不劫持一个真 id。
    expect(resolveDefId('effect', 'blur')).toBe('blur');
    expect(resolveDefId('transition', 'CrossZoom')).toBe('CrossZoom');
    // 归一化：大小写与空白不参与比较。
    expect(resolveDefId('effect', ' ASCII 滤镜 ')).toBe('ascii');
  });

  it('认不出来的输入原样返回（让 not-found 照旧报错并列出 validIds）', () => {
    expect(resolveDefId('effect', '不存在的特效')).toBe('不存在的特效');
    expect(resolveDefId('generator', '')).toBe('');
  });
});
