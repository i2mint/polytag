import { describe, expect, it } from 'vitest';
import { createEventLog, logged, whereOf } from '../src/event-log.js';

describe('the backend event log', () => {
  it('records reads, writes and requests, never content, query or headers', async () => {
    const log = createEventLog(() => 1000);
    const mem = new Map<string, string>();
    const env = logged({
      storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
      fetch: async (url, init) => (init.method === 'PUT' ? Promise.reject(new Error('offline')) : { status: 404, ok: false, text: async () => '', headers: { get: () => null } }) as never,
    }, log);
    env.storage!.getItem('doc');
    env.storage!.setItem('doc', 'SECRET CONTENT');
    await env.fetch!('https://example.org/d.json?token=abc#frag', { method: 'GET', headers: { authorization: 'Bearer xyz' } });
    await expect(env.fetch!('https://user:pw@example.org/d.json?token=abc', { method: 'PUT', body: 'SECRET CONTENT' })).rejects.toThrow('offline');
    expect(log.events.map((e) => `${e.op} ${e.target}: ${e.result}`)).toEqual([
      'read doc: nothing stored',
      'write doc: ok',
      'GET example.org: 404',
      'PUT example.org: failed',
    ]);
    const all = JSON.stringify(log.events);
    expect(all).not.toContain('d.json'); // a path can be a capability
    for (const secret of ['SECRET CONTENT', 'token', 'abc', 'xyz', 'pw', 'secret-id', 'offline']) expect(all).not.toContain(secret);
  });

  it('keeps the latest 100, can be cleared, and tells listeners', () => {
    const log = createEventLog();
    let n = 0;
    log.onChange(() => n++);
    for (let i = 0; i < 130; i++) log.add('read', `k${i}`, 'ok');
    expect(log.events.length).toBe(100);
    expect(log.events[0]!.target).toBe('k30');
    log.clear();
    expect(log.events.length).toBe(0);
    expect(n).toBe(131);
    expect(whereOf('not a url')).toBe('(not an address)');
    expect(whereOf('data:text/plain,SECRET')).toBe('(not an http address)');
  });

  it('logs a storage failure as failed (never its text), rethrows it, and logs removeItem; a missing removeItem stays missing', () => {
    const log = createEventLog();
    const boom = { getItem: () => { throw new Error('SECRET quota text'); }, setItem: () => undefined, removeItem: () => undefined };
    const env = logged({ storage: boom }, log);
    expect(() => env.storage!.getItem('k')).toThrow('SECRET quota text');
    env.storage!.removeItem!('k');
    expect(log.events.map((e) => `${e.op} ${e.target}: ${e.result}`)).toEqual(['read k: failed', 'remove k: ok']);
    expect(logged({ storage: { getItem: () => null, setItem: () => undefined } }, log).storage!.removeItem).toBeUndefined();
  });
});
