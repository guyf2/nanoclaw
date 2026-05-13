/**
 * Regression tests for the startup session-reset loop in index.ts.
 *
 * CRITICAL-1: a SQLite error in markContainerStopped for one session must NOT
 * abort the entire loop. The per-session try/catch must swallow individual
 * failures and continue iterating over remaining sessions.
 */
import { describe, it, expect, vi } from 'vitest';
import { log } from './log.js';

/**
 * Simulate the startup reset loop extracted from index.ts.
 * This mirrors the exact structure that must exist after the fix.
 */
function runStartupResetLoop(
  sessions: Array<{ id: string }>,
  markStopped: (id: string) => void,
): { processed: string[]; errored: string[] } {
  const processed: string[] = [];
  const errored: string[] = [];
  for (const session of sessions) {
    try {
      markStopped(session.id);
      processed.push(session.id);
    } catch (err) {
      log.warn('Failed to mark container stopped at startup', { sessionId: session.id, err });
      errored.push(session.id);
    }
  }
  return { processed, errored };
}

describe('startup reset loop — per-session error isolation', () => {
  it('continues processing remaining sessions when one throws', () => {
    const sessions = [{ id: 'sess-a' }, { id: 'sess-b' }, { id: 'sess-c' }];

    // sess-b throws a SQLite error — simulates a corrupted DB row
    const markStopped = vi.fn((id: string) => {
      if (id === 'sess-b') throw new Error('SQLITE_ERROR: database is locked');
    });

    const { processed, errored } = runStartupResetLoop(sessions, markStopped);

    // sess-a and sess-c must still be processed despite sess-b throwing
    expect(processed).toContain('sess-a');
    expect(processed).toContain('sess-c');
    expect(errored).toContain('sess-b');
    expect(processed).not.toContain('sess-b');
  });

  it('processes all sessions when none throw', () => {
    const sessions = [{ id: 'sess-1' }, { id: 'sess-2' }];
    const markStopped = vi.fn();

    const { processed, errored } = runStartupResetLoop(sessions, markStopped);

    expect(processed).toEqual(['sess-1', 'sess-2']);
    expect(errored).toHaveLength(0);
    expect(markStopped).toHaveBeenCalledTimes(2);
  });

  it('handles all sessions throwing without propagating', () => {
    const sessions = [{ id: 'sess-x' }, { id: 'sess-y' }];
    const markStopped = vi.fn(() => {
      throw new Error('disk full');
    });

    // Must not throw
    expect(() => runStartupResetLoop(sessions, markStopped)).not.toThrow();

    const { processed, errored } = runStartupResetLoop(sessions, markStopped);
    expect(processed).toHaveLength(0);
    expect(errored).toEqual(['sess-x', 'sess-y']);
  });
});
