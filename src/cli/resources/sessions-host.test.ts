/**
 * Tests for upsertHostDestination:
 *   - inserts the correct row
 *   - is idempotent (calling twice doesn't duplicate or error)
 *
 * Tests for sessions-send-host-message handler:
 *   - rejects non-host callers
 */
import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { upsertHostDestination } from '../../db/session-db.js';
import { lookup } from '../registry.js';
import type { CallerContext } from '../frame.js';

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
