import { describe, expect, it } from 'vitest';
import { isQuotaExceededError, sanitizeOpfsDirName } from '../../src/project/fs';

describe('OPFS 托管辅助', () => {
  it('isQuotaExceededError 按 name 判定而非 instanceof', () => {
    expect(isQuotaExceededError({ name: 'QuotaExceededError' })).toBe(true);
    expect(isQuotaExceededError(new DOMException('quota', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaExceededError(new Error('nope'))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
  });

  it('sanitizeOpfsDirName 清洗非法字符与边界情况', () => {
    expect(sanitizeOpfsDirName('My / Project:*?"<>|')).toBe('My-Project');
    expect(sanitizeOpfsDirName('...hidden')).toBe('hidden');
    expect(sanitizeOpfsDirName('   ')).toBe('project');
    expect(sanitizeOpfsDirName('演示 工程 01')).toBe('演示-工程-01');
  });
});
