/**
 * agent-model-probe.test.ts — 上游 `/models` 探测解析、端点拼接与缓存键守卫。
 */

import { describe, expect, it } from 'vitest';
import { assembleBaseUrl } from '../../src/agent/llm/providers/endpoint';
import {
  modelsEndpointTail,
  modelsHeaders,
  parseProbedModels,
  probeCacheKey,
} from '../../src/agent/llm/providers/model-probe';
import { providerOf } from '../../src/agent/llm/providers/registry';
import { resolveProviderDef } from '../../src/agent/llm/providers/routing';
import { DEFAULT_LLM_CONFIG } from '../../src/agent/llm/types';

describe('parseProbedModels', () => {
  it('解析 OpenAI / Anthropic 标准 { data: [{ id }] } 并去重', () => {
    const payload = {
      data: [{ id: 'gpt-5' }, { id: 'gpt-4.1' }, { id: 'gpt-5' }, { id: '' }, { nope: 1 }],
    };
    expect(parseProbedModels(payload, 'openai')).toEqual(['gpt-5', 'gpt-4.1']);
    expect(parseProbedModels({ data: ['claude-a', 'claude-b'] }, 'anthropic')).toEqual([
      'claude-a',
      'claude-b',
    ]);
  });

  it('解析 Gemini 原生 { models: [...] }：剥离 models/ 前缀并过滤非 generateContent', () => {
    const payload = {
      models: [
        {
          name: 'models/gemini-2.5-pro',
          supportedGenerationMethods: ['generateContent', 'countTokens'],
        },
        {
          name: 'models/text-embedding-004',
          supportedGenerationMethods: ['embedContent'],
        },
        {
          name: 'models/gemini-2.5-flash',
        },
      ],
    };
    expect(parseProbedModels(payload, 'gemini')).toEqual([
      'gemini-2.5-pro',
      'gemini-2.5-flash',
    ]);
  });

  it('支持裸数组并安全忽略坏数据', () => {
    expect(parseProbedModels([{ id: 'm1' }, 'm2'], 'openai')).toEqual(['m1', 'm2']);
    expect(parseProbedModels(['models/g1'], 'gemini')).toEqual(['g1']);
    for (const bad of [null, undefined, 42, 'oops', {}, { data: 'bad' }]) {
      expect(parseProbedModels(bad, 'openai')).toEqual([]);
    }
  });
});

describe('modelsEndpointTail 与 modelsHeaders', () => {
  it('Gemini 探测 /models 时剥除 alt=sse 并补 pageSize=100', () => {
    const gemini = providerOf('gemini');
    expect(modelsEndpointTail(gemini)).toBe('/models?pageSize=100');
    const headers = modelsHeaders(
      { ...DEFAULT_LLM_CONFIG, providerId: 'gemini', apiKey: 'AIza-test' },
      gemini,
    );
    expect(headers).toEqual({ Accept: 'application/json', 'x-goog-api-key': 'AIza-test' });
  });

  it('Anthropic 探测 /models 补 limit=100', () => {
    const anthropic = providerOf('anthropic');
    expect(modelsEndpointTail(anthropic)).toBe('/models?limit=100');
  });

  it('Azure Foundry 走 /openai/v1/models，Classic 带 api-version', () => {
    const azure = providerOf('azure');
    const foundry = resolveProviderDef(azure, { endpointMode: 'foundry', baseUrl: '' });
    expect(modelsEndpointTail(foundry)).toBe('/openai/v1/models');
    const classic = resolveProviderDef(azure, {
      endpointMode: 'classic',
      baseUrl: '',
      fields: { apiVersion: '2025-01-01-preview' },
    });
    expect(modelsEndpointTail(classic)).toBe('/openai/models?api-version=2025-01-01-preview');
  });

  it('Cloudflare 探测走 /compat/models', () => {
    expect(modelsEndpointTail(providerOf('cloudflare'))).toBe('/compat/models');
  });
});

describe('probeCacheKey', () => {
  it('按 provider + 归一 baseUrl + protocol + endpointMode 区分', () => {
    const a = probeCacheKey({
      providerId: 'custom',
      baseUrl: 'https://gw.example.com/v1/',
      protocol: 'openai',
    });
    const b = probeCacheKey({
      providerId: 'custom',
      baseUrl: 'https://GW.EXAMPLE.COM/v1',
      protocol: 'openai',
    });
    const c = probeCacheKey({
      providerId: 'custom',
      baseUrl: 'https://gw.example.com/v1',
      protocol: 'anthropic',
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('assembleBaseUrl', () => {
  it('Cloudflare 自动拼接 accountId + gatewayId', () => {
    const cf = providerOf('cloudflare');
    expect(assembleBaseUrl(cf, { accountId: 'acc123', gatewayId: 'my-gw' })).toBe(
      'https://gateway.ai.cloudflare.com/v1/acc123/my-gw',
    );
    expect(assembleBaseUrl(cf, { accountId: 'acc123' })).toBe('');
  });

  it('Azure Foundry / Classic 自动拼接并清洗粘贴的域名', () => {
    const azure = providerOf('azure');
    expect(assembleBaseUrl(azure, { resourceName: 'my-res' }, 'foundry')).toBe(
      'https://my-res.services.ai.azure.com',
    );
    expect(
      assembleBaseUrl(azure, { resourceName: 'https://my-res.openai.azure.com/openai/v1' }, 'classic'),
    ).toBe('https://my-res.openai.azure.com');
    expect(
      assembleBaseUrl(azure, { resourceName: 'my-res.services.ai.azure.com' }, 'foundry'),
    ).toBe('https://my-res.services.ai.azure.com');
    expect(assembleBaseUrl(azure, { resourceName: '  ' }, 'foundry')).toBe('');
  });
});
