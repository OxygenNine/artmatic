import { describe, expect, it } from 'vitest';
import {
  TRANSITION_INTENTS,
  TRANSITION_INTENT_BY_ID,
  transitionIntentOf,
} from '../../src/effects/taxonomy';
import { listTransitions } from '../../src/effects/transitions/registry';
import { LOCALES } from '../../src/i18n/locales';

describe('转场画面意图', () => {
  const ids = listTransitions().map((t) => t.id);

  it('每个注册转场都有合法意图，且没有未知键', () => {
    const valid = new Set(TRANSITION_INTENTS.map((x) => x.id));
    for (const id of ids) {
      expect(TRANSITION_INTENT_BY_ID[id], `${id} 没有登记意图`).toBeTruthy();
      expect(valid).toContain(transitionIntentOf(id));
    }
    expect(Object.keys(TRANSITION_INTENT_BY_ID).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('每组都有文案，且不是空组', () => {
    const locale = LOCALES['zh-CN'] as Record<string, string>;
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(transitionIntentOf(id), (counts.get(transitionIntentOf(id)) ?? 0) + 1);
    for (const def of TRANSITION_INTENTS) {
      expect(locale[def.labelKey], `缺文案 ${def.labelKey}`).toBeTruthy();
      expect(locale[def.descKey], `缺文案 ${def.descKey}`).toBeTruthy();
      if (def.id === 'other') continue;
      expect(counts.get(def.id) ?? 0, `${def.id} 是空组`).toBeGreaterThan(0);
    }
  });

  it('未知转场 id 落到 other', () => {
    expect(transitionIntentOf('some-brand-new-transition')).toBe('other');
  });
});
