/**
 * Act on a command's result when it arrives: at once for a synchronous view model (so the DOM
 * changes in the same tick, as before), when the Promise settles for an asynchronous one (ADR 0004 §4).
 * Internal to the renderers. Tag-agnostic.
 */
import type { CommandResult, MaybePromise } from './model.js';

export function whenDone(result: MaybePromise<CommandResult>, then: (result: CommandResult) => void): void {
  if (typeof (result as { then?: unknown }).then === 'function') {
    // a rejection (a bug: refusals are results) still reaches `then`, as a failed result, so a pending control is released
    void (result as Promise<CommandResult>).then(then, (error: unknown) => {
      console.error('polytag: a command failed', error);
      then({ ok: false, messages: [{ kind: 'error', text: error instanceof Error ? error.message : String(error) }] });
    });
  } else then(result as CommandResult);
}
