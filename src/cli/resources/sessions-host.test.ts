/**
 * Tests for upsertHostDestination:
 *   - inserts the correct row
 *   - is idempotent (calling twice doesn't duplicate or error)
 *
 * Tests for sessions-send-host-message handler:
 *   - rejects non-host callers
 *
 * Tests for sessions-get-host-replies handler:
 *   - returns buffered replies and clears buffer
 *   - rejects non-host callers
 *   - returns empty array when no replies
 */
import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { upsertHostDestination } from '../../db/session-db.js';
import { lookup } from '../registry.js';
import type { CallerContext } from '../frame.js';
import { bufferHostReply, popHostReplies } from '../../channels/host-replies.js';

// Ensure the command is registered
import './sessions-host.js';

const DEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS destinations (
  name            TEXT PRIMARY KEY,
  display_name    TEXT,
  type            TEXT NOT NULL,
  channel_type    TEXT,
  platform_id     TEXT,
  agent_group_id  TEXT
);
`;

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(DEST_SCHEMA);
});

afterEach(() => {
  db.close();
});

describe('sessions-send-host-message handler', () => {
  it('rejects non-host callers', async () => {
    const cmd = lookup('sessions-send-host-message');
    expect(cmd).toBeDefined();

    const agentCtx: CallerContext = {
      caller: 'agent',
      sessionId: 'sess-test',
      agentGroupId: 'ag-test',
      messagingGroupId: 'mg-test',
    };

    const result = await cmd!.handler({ id: 'sess-test', text: 'hello' }, agentCtx);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('restricted') });
  });
});

describe('sessions-get-host-replies handler', () => {
  it('rejects non-host callers', async () => {
    const cmd = lookup('sessions-get-host-replies');
    expect(cmd).toBeDefined();

    const agentCtx: CallerContext = {
      caller: 'agent',
      sessionId: 'sess-test',
      agentGroupId: 'ag-test',
      messagingGroupId: 'mg-test',
    };

    const result = await cmd!.handler({ id: 'sess-test' }, agentCtx);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('host') });
  });

  it('returns empty array when no replies have been buffered', async () => {
    const cmd = lookup('sessions-get-host-replies');
    expect(cmd).toBeDefined();

    // Clear any prior state
    popHostReplies('sess-empty-replies');

    const hostCtx: CallerContext = { caller: 'host' };

    // Mock getSession to return a minimal session object
    const sessionsModule = await import('../../db/sessions.js');
    vi.spyOn(sessionsModule, 'getSession').mockReturnValue({
      id: 'sess-empty-replies',
      agent_group_id: 'ag-test',
      messaging_group_id: 'mg-test',
      thread_id: null,
      agent_provider: null,
      status: 'active',
      created_at: new Date().toISOString(),
      last_active: null,
      container_status: 'running',
    } as ReturnType<typeof sessionsModule.getSession>);

    const result = await cmd!.handler({ id: 'sess-empty-replies' }, hostCtx);
    expect(result).toMatchObject({ ok: true, replies: [] });
  });

  it('returns buffered replies and clears the buffer', async () => {
    const cmd = lookup('sessions-get-host-replies');
    expect(cmd).toBeDefined();

    // Pre-populate the buffer
    bufferHostReply('sess-with-replies', 'Reply A');
    bufferHostReply('sess-with-replies', 'Reply B');

    const hostCtx: CallerContext = { caller: 'host' };

    const sessionsModule = await import('../../db/sessions.js');
    vi.spyOn(sessionsModule, 'getSession').mockReturnValue({
      id: 'sess-with-replies',
      agent_group_id: 'ag-test',
      messaging_group_id: 'mg-test',
      thread_id: null,
      agent_provider: null,
      status: 'active',
      created_at: new Date().toISOString(),
      last_active: null,
      container_status: 'running',
    } as ReturnType<typeof sessionsModule.getSession>);

    const result = await cmd!.handler({ id: 'sess-with-replies' }, hostCtx);
    expect(result).toMatchObject({ ok: true, replies: ['Reply A', 'Reply B'] });

    // Buffer should be cleared — second call returns empty
    const second = await cmd!.handler({ id: 'sess-with-replies' }, hostCtx);
    expect(second).toMatchObject({ ok: true, replies: [] });
  });
});

describe('upsertHostDestination', () => {
  it('inserts a destinations row with name=Claude Code, type=channel, channel_type=host, platform_id=host', () => {
    upsertHostDestination(db);

    const row = db.prepare('SELECT * FROM destinations WHERE name = ?').get('Claude Code') as
      | Record<string, unknown>
      | undefined;

    expect(row).toBeDefined();
    expect(row!.name).toBe('Claude Code');
    expect(row!.display_name).toBe('Claude Code');
    expect(row!.type).toBe('channel');
    expect(row!.channel_type).toBe('host');
    expect(row!.platform_id).toBe('host');
    expect(row!.agent_group_id).toBeNull();
  });

  it('is idempotent — calling twice produces exactly one row', () => {
    upsertHostDestination(db);
    upsertHostDestination(db);

    const rows = db.prepare("SELECT COUNT(*) as count FROM destinations WHERE channel_type = 'host'").get() as {
      count: number;
    };

    expect(rows.count).toBe(1);
  });
});
