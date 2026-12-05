/**
 * The backend's event log: what the page's storage and network were asked to do on behalf of a
 * backend, so a person can see their document being read, written, or refused. It wraps a
 * `BackendEnv`, so every backend (and the library's own open/save) is observed without the
 * backend knowing. An event names the operation and where, never the content, a URL's query,
 * or a header: a credential has no way into the log.
 */
import type { BackendEnv, FetchLike, StorageLike } from 'polytag/backends';

/** One thing a backend did. */
export interface LogEvent {
  readonly at: number;
  readonly op: string;
  readonly target: string;
  /** `ok`, an HTTP status, or the error's message. */
  readonly result: string;
}

export interface EventLog {
  readonly events: readonly LogEvent[];
  clear(): void;
  /** Called after each event is added. */
  onChange(listener: () => void): void;
}

const MAX_EVENTS = 100;
const SHORT = 80;

/** A URL without its query, fragment or credentials: where a request went, nothing that could carry a secret. */
export function whereOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`.slice(0, SHORT);
  } catch {
    return '(not a URL)';
  }
}

export function createEventLog(now: () => number = Date.now): EventLog {
  const events: LogEvent[] = [];
  const listeners: (() => void)[] = [];
  return Object.assign(
    {
      events,
      clear: () => { events.length = 0; listeners.forEach((l) => l()); },
      onChange: (l: () => void) => { listeners.push(l); },
    },
    { add(op: string, target: string, result: string) { events.push({ at: now(), op, target: target.slice(0, SHORT), result: result.slice(0, SHORT) }); if (events.length > MAX_EVENTS) events.shift(); listeners.forEach((l) => l()); } },
  ) as EventLog & { add(op: string, target: string, result: string): void };
}

/** `env` with its storage and fetch reporting to `log`. What the backends do is unchanged. */
export function logged(env: BackendEnv, log: EventLog & { add(op: string, target: string, result: string): void }): BackendEnv {
  const storage: StorageLike | undefined = env.storage && {
    getItem: (k) => { const v = env.storage!.getItem(k); log.add('read', k, v === null ? 'nothing stored' : 'ok'); return v; },
    setItem: (k, v) => { try { env.storage!.setItem(k, v); log.add('write', k, 'ok'); } catch (e) { log.add('write', k, e instanceof Error ? e.message : 'failed'); throw e; } },
    ...(env.storage.removeItem ? { removeItem: (k: string) => { env.storage!.removeItem!(k); log.add('remove', k, 'ok'); } } : {}),
  };
  const fetch: FetchLike | undefined = env.fetch && (async (url, init) => {
    try {
      const reply = await env.fetch!(url, init);
      log.add(init.method, whereOf(url), String(reply.status));
      return reply;
    } catch (e) {
      log.add(init.method, whereOf(url), e instanceof Error ? e.message : 'failed');
      throw e;
    }
  });
  return { ...env, ...(storage ? { storage } : {}), ...(fetch ? { fetch } : {}) };
}
