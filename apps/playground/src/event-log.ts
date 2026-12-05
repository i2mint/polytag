/**
 * The backend's event log: what the page's storage and network were asked to do on behalf of a
 * backend, so a person can see their document being read, written, or refused. It wraps a
 * `BackendEnv`, so every backend (and the library's own open/save) is observed without the
 * backend knowing. An event names the operation and where (a storage key, or a request's host
 * alone), never the content, a URL's path or query, or a header: a credential has no way into
 * the log, and an error's text is replaced by a fixed word, because a library's error can quote
 * the address it failed on.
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
  /** Called after each event is added or the log cleared. */
  onChange(listener: () => void): void;
}

/** The log as the wrapper sees it: it can add. */
export interface WritableEventLog extends EventLog {
  add(op: string, target: string, result: string): void;
}

const MAX_EVENTS = 100;
const SHORT = 80;

/** Where a request went: the host only. A path can be a capability (a secret id, a presigned name), as can a query, a fragment or userinfo; the backend's address is a secret field, so no part of it but the host is shown. */
export function whereOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host.slice(0, SHORT) : '(not an http address)';
  } catch {
    return '(not an address)';
  }
}

export function createEventLog(now: () => number = Date.now): WritableEventLog {
  const events: LogEvent[] = [];
  const listeners: (() => void)[] = [];
  const changed = (): void => listeners.forEach((l) => l());
  return {
    events,
    clear: () => { events.length = 0; changed(); },
    onChange: (l) => { listeners.push(l); },
    add(op, target, result) {
      events.push({ at: now(), op, target: target.slice(0, SHORT), result: result.slice(0, SHORT) });
      if (events.length > MAX_EVENTS) events.shift();
      changed();
    },
  };
}

/** `env` with its storage and fetch reporting to `log`. What the backends do is unchanged. */
export function logged(env: BackendEnv, log: WritableEventLog): BackendEnv {
  /** Run `fn`, log it as `op key` with `describe(result)`, or as failed (the error itself is rethrown, never logged). */
  function tried<T>(op: string, key: string, fn: () => T, describe: (v: T) => string): T {
    try {
      const v = fn();
      log.add(op, key, describe(v));
      return v;
    } catch (e) {
      log.add(op, key, 'failed');
      throw e;
    }
  }
  const storage: StorageLike | undefined = env.storage && {
    getItem: (k) => tried('read', k, () => env.storage!.getItem(k), (v) => (v === null ? 'nothing stored' : 'ok')),
    setItem: (k, v) => tried('write', k, () => env.storage!.setItem(k, v), () => 'ok'),
    ...(env.storage.removeItem ? { removeItem: (k: string) => tried('remove', k, () => env.storage!.removeItem!(k), () => 'ok') } : {}),
  };
  const fetch: FetchLike | undefined = env.fetch && (async (url, init) => {
    try {
      const reply = await env.fetch!(url, init);
      log.add(init.method, whereOf(url), String(reply.status));
      return reply;
    } catch (e) {
      log.add(init.method, whereOf(url), 'failed');
      throw e;
    }
  });
  return { ...env, ...(storage ? { storage } : {}), ...(fetch ? { fetch } : {}) };
}
