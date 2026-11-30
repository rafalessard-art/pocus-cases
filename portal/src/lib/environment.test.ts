import { describe, expect, it } from 'vitest';
import { isEnvironmentMismatch } from './environment';

describe('isEnvironmentMismatch (review build fail-closed check)', () => {
  it('never applies to builds without an expected environment', () => {
    expect(isEnvironmentMismatch(null, 'u1', 'u1', 'development')).toBe(false);
    expect(isEnvironmentMismatch(null, 'u1', 'u1', null)).toBe(false);
  });
  it('passes when the database reports the expected environment', () => {
    expect(isEnvironmentMismatch('review', 'u1', 'u1', 'review')).toBe(false);
  });
  it('fails closed when the database reports another environment', () => {
    expect(isEnvironmentMismatch('review', 'u1', 'u1', 'development')).toBe(true);
    expect(isEnvironmentMismatch('review', 'u1', 'u1', 'production')).toBe(true);
  });
  it('fails closed when the database cannot report its environment (older or unrelated database)', () => {
    expect(isEnvironmentMismatch('review', 'u1', 'u1', null)).toBe(true);
    expect(isEnvironmentMismatch('review', 'u1', 'u1', undefined)).toBe(true);
  });
  it('waits until the database has answered for this session', () => {
    expect(isEnvironmentMismatch('review', 'u1', null, undefined)).toBe(false);
    expect(isEnvironmentMismatch('review', 'u2', 'u1', 'review')).toBe(false);
    expect(isEnvironmentMismatch('review', null, null, undefined)).toBe(false);
  });
});
