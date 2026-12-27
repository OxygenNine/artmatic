import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FIREFOX_MIN_VERSION,
  detectCapabilityGap,
  isFirefox,
  parseFirefoxVersion,
} from '../../src/ui/capability-gate';

function mockEnv(opts: {
  ua: string;
  webgl2?: boolean;
  opfs?: boolean;
  webcodecs?: boolean;
}): void {
  vi.stubGlobal('navigator', {
    userAgent: opts.ua,
    storage: opts.opfs === false ? {} : { getDirectory: () => Promise.resolve({}) },
  });
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: (kind: string) => (kind === 'webgl2' && opts.webgl2 !== false ? {} : null),
    }),
  });
  if (opts.webcodecs === false) {
    vi.stubGlobal('VideoDecoder', undefined);
    vi.stubGlobal('VideoEncoder', undefined);
  } else {
    vi.stubGlobal('VideoDecoder', function VideoDecoder() {});
    vi.stubGlobal('VideoEncoder', function VideoEncoder() {});
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('capability-gate', () => {
  it('parseFirefoxVersion 提取主版本号', () => {
    expect(parseFirefoxVersion('Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0')).toBe(162);
    expect(parseFirefoxVersion('Mozilla/5.0 (Windows NT 10.0; rv:115.0) Gecko/20100101 Firefox/115.0')).toBe(115);
    expect(parseFirefoxVersion('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36')).toBeNull();
  });

  it('isFirefox 判断 UA', () => {
    expect(isFirefox('Mozilla/5.0 Gecko/20100101 Firefox/140.0')).toBe(true);
    expect(isFirefox('Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36')).toBe(false);
  });

  it('拦截低于基线的 Firefox 版本', () => {
    expect(FIREFOX_MIN_VERSION).toBe(130);
    mockEnv({ ua: 'Mozilla/5.0 Gecko/20100101 Firefox/115.0' });
    expect(detectCapabilityGap()).toBe('firefox-outdated');

    mockEnv({ ua: 'Mozilla/5.0 Gecko/20100101 Firefox/129.0' });
    expect(detectCapabilityGap()).toBe('firefox-outdated');
  });

  it('放行具备硬能力的 Firefox 130+ 与 Chrome', () => {
    mockEnv({ ua: 'Mozilla/5.0 Gecko/20100101 Firefox/130.0' });
    expect(detectCapabilityGap()).toBeNull();

    mockEnv({ ua: 'Mozilla/5.0 Gecko/20100101 Firefox/162.0' });
    expect(detectCapabilityGap()).toBeNull();

    mockEnv({ ua: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36' });
    expect(detectCapabilityGap()).toBeNull();
  });

  it('缺少硬能力时返回对应缺口', () => {
    mockEnv({ ua: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36', webgl2: false });
    expect(detectCapabilityGap()).toBe('no-webgl2');

    mockEnv({ ua: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36', opfs: false });
    expect(detectCapabilityGap()).toBe('no-opfs');

    mockEnv({ ua: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36', webcodecs: false });
    expect(detectCapabilityGap()).toBe('no-webcodecs');

    mockEnv({ ua: 'Mozilla/5.0 Gecko/20100101 Firefox/140.0', webcodecs: false });
    expect(detectCapabilityGap()).toBe('firefox-outdated');
  });
});
