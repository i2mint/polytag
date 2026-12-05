import { describe, expect, it } from 'vitest';
import { createEventLog, logged, whereOf } from '../src/event-log.js';

describe('the backend event log', () => {
  it('records reads, writes and requests, never content, query or headers', async () => {
    const log = createEventLog(() => 1000) as ReturnType<typeof createEventLog> & { add: (a: string, b: string, c: string) => void };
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
      'GET https://example.org/d.json: 404',
      'PUT https://example.org/d.json: offline',
    ]);
    const all = JSON.stringify(log.events);
    for (const secret of ['SECRET CONTENT', 'token', 'abc', 'xyz', 'pw']) expect(all).not.toContain(secret);
  });

  it('keeps the latest 100, can be cleared, and tells listeners', () => {
    const log = createEventLog() as ReturnType<typeof createEventLog> & { add: (a: string, b: string, c: string) => void };
    let n = 0;
    log.onChange(() => n++);
    for (let i = 0; i < 130; i++) log.add('read', `k${i}`, 'ok');
    expect(log.events.length).toBe(100);
    expect(log.events[0]!.target).toBe('k30');
    log.clear();
    expect(log.events.length).toBe(0);
    expect(n).toBe(131);
    expect(whereOf('not a url')).toBe('(not a URL)');
  });
});
