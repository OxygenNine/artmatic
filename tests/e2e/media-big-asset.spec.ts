/**
 * media-big-asset.spec.ts — 超预算的图片 / 音频**明说**，不静默吃内存（0.4.0 A3）。
 *
 * 判据是两件事：
 *  1. 超过 `capacity.inlineAssetMB` 的**复制进工程**的音频 → 弹一次确认；
 *  2. 没超过（或本来就是引用的）→ 一句话都不问。
 *
 * 为什么用真实字节走导入而不是直接塞 `appState.pendingBigAssets`：断言的是
 * 「阈值判在导入那条路上」，把状态塞进去等于把被测逻辑换成了一段桩。
 * 素材是真的（WAV 头 + 静音 PCM），解码 / 指纹 / 登记全走生产路径。
 */

import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './_stage';

type W = {
  __artmatic: {
    capacity: { set(patch: { inlineAssetMB?: number }): unknown };
    importAudioBytes(
      name: string,
      bytes: Uint8Array,
      target?: { trackId?: string | null; start?: number },
    ): Promise<{ assetId: string } | null>;
    assets: { modeOf(id: string): 'linked' | 'bundled' | 'generated' | null };
    appState: { pendingBigAssets: { assetId: string; bytes: number }[] };
  };
};

/** 整份 9 MB 的 PCM 数据（44.1 kHz 立体声 16 bit ⇒ 约 53 秒静音）。 */
const BIG_DATA = 9 * 1024 * 1024;
/** 差额要靠一次**小**导入兜住：阈值以下不许问。 */
const SMALL_DATA = 44_100 * 4;

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as never as W).__artmatic);
  await openDemo(page);
}

/**
 * 在**页面里**造一份合法 WAV 并走真实导入。
 *
 * 在页面里造而不是从 Node 传 `number[]`：9 M 个数字过一遍 JSON 比被测逻辑还慢，
 * 而且 `Uint8Array` 直接就能喂给导入函数。
 */
async function importWav(page: Page, name: string, dataBytes: number): Promise<string> {
  const id = await page.evaluate(
    async (args) => {
      const A = (window as never as W).__artmatic;
      // 8 MB 是 `inlineAssetMB` 的下界（RANGE 里定的），这里贴着下界测。
      A.capacity.set({ inlineAssetMB: 8 });

      const sr = 44100;
      const ch = 2;
      const bits = 16;
      const blockAlign = ch * (bits / 8);
      const total = 44 + args.dataBytes;
      const buf = new ArrayBuffer(total);
      const v = new DataView(buf);
      const put = (o: number, s: string): void => {
        for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
      };
      put(0, 'RIFF');
      v.setUint32(4, total - 8, true);
      put(8, 'WAVE');
      put(12, 'fmt ');
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); // PCM
      v.setUint16(22, ch, true);
      v.setUint32(24, sr, true);
      v.setUint32(28, sr * blockAlign, true);
      v.setUint16(32, blockAlign, true);
      v.setUint16(34, bits, true);
      put(36, 'data');
      v.setUint32(40, args.dataBytes, true);

      const out = await A.importAudioBytes(args.name, new Uint8Array(buf), {});
      return out?.assetId ?? '';
    },
    { name, dataBytes },
  );
  expect(id, '导入应当成功（WAV 是合法的）').toBeTruthy();
  return id;
}

test('超过单条预算的音频导入后问一次，阈值以下不问', async ({ page }) => {
  await boot(page);

  const bigId = await importWav(page, 'big.wav', BIG_DATA);
  const prompt = page.locator('[data-testid=asset-big-prompt]');
  await expect(prompt).toBeVisible();

  // 提示归提示，素材已经进来了：默认仍是「复制进工程」。
  const mode = await page.evaluate(
    (id) => (window as never as W).__artmatic.assets.modeOf(id),
    bigId,
  );
  expect(mode).toBe('bundled');

  // 「保持复制」= 不出队到别处，只是关掉这次提问。
  await page.click('[data-testid=asset-big-prompt-cancel]');
  await expect(prompt).toBeHidden();
  const queued = await page.evaluate(
    () => (window as never as W).__artmatic.appState.pendingBigAssets.length,
  );
  expect(queued, '问过的那条不该留在队列里').toBe(0);

  // 同一条路上再来一份小的：一句话都不该弹。
  await importWav(page, 'small.wav', SMALL_DATA);
  await expect(prompt).toBeHidden();
  expect(
    await page.evaluate(() => (window as never as W).__artmatic.appState.pendingBigAssets.length),
  ).toBe(0);
});
