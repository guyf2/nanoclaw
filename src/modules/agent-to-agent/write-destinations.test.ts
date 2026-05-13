/**
 * Tests for writeDestinations — verifies that the host destination row
 * is always present after writeDestinations runs, even though
 * replaceDestinations first wipes all rows.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { ensureSchema } from '../../db/session-db.js';

// ---- test constants --------------------------------------------------------
const TEST_DIR = '/tmp/nanoclaw-test-write-destinations';
const AGENT_GROUP_ID = 'ag-wd-test';
const SESSION_ID = 'sess-wd-test';

// ---- mock DATA_DIR so openInboundDb / inboundDbPath point to TEST_DIR ------
vi.mock('../../config.js', async () => {
  const actual = await vi.importActual('../../config.js');
  return { ...actual, DATA_DIR: TEST_DIR };
});

// ---- mock agent-destinations so we don't need the central DB ---------------
vi.mock('./db/agent-destinations.js', () => ({
  getDestinations: vi.fn().mockReturnValue([]),
}));

// ---- mock container-runner (not needed for this test) ----------------------
vi.mock('../../container-runner.js', () => ({
  wakeContainer: vi.fn(),
  isContainerRunning: vi.fn().mockReturnValue(false),
  getActiveContainerCount: vi.fn().mockReturnValue(0),
  killContainer: vi.fn(),
}));

// The session-manager's initSessionFolder creates the inbound DB.
import { initSessionFolder, inboundDbPath } from '../../session-manager.js';

// ---- DB init mock (session-manager uses getDb internally for routing) ------
vi.mock('../../db/connection.js', () => ({
  getDb: vi.fn(),
  hasTable: vi.fn().mockReturnValue(false),
  initDb: vi.fn(),
}));
vi.mock('../../db/sessions.js', () => ({
  getSession: vi.fn().mockReturnValue(null),
  createSession: vi.fn(),
  findSessionByAgentGroup: vi.fn().mockReturnValue(null),
  findSessionForAgent: vi.fn().mockReturnValue(null),
  updateSession: vi.fn(),
}));
vi.mock('../../db/messaging-groups.js', () => ({
  getMessagingGroup: vi.fn().mockReturnValue(null),
}));
vi.mock('../../db/agent-groups.js', () => ({
  getAgentGroup: vi.fn().mockReturnValue(null),
}));

function getHostRow(db: Database.Database): Record<string, unknown> | undefined {
  return db.prepare("SELECT * FROM destinations WHERE channel_type = 'host'").get() as
    | Record<string, unknown>
    | undefined;
}

describe('writeDestinations', () => {
  let dbPath: string;

  beforeEach(() => {
    // Create minimal inbound.db manually (schema only, no messages_in table needed)
    fs.mkdirSync(path.join(TEST_DIR, 'v2-sessions', AGENT_GROUP_ID, SESSION_ID), {
      recursive: true,
    });
    dbPath = path.join(TEST_DIR, 'v2-sessions', AGENT_GROUP_ID, SESSION_ID, 'inbound.db');
    // Use the real inbound schema so migrateMessagesInTable doesn't fail
    ensureSchema(dbPath, 'inbound');
  });

  afterEach(() => {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  });

  it('keeps the host destination row after writeDestinations wipes and rewrites', async () => {
    const { writeDestinations } = await import('./write-destinations.js');
    writeDestinations(AGENT_GROUP_ID, SESSION_ID);

    const db = new Database(dbPath, { readonly: true });
    const row = getHostRow(db);
    db.close();

    expect(row).toBeDefined();
    expect(row!.name).toBe('Claude Code');
    expect(row!.channel_type).toBe('host');
  });

  it('host row survives a second writeDestinations call', async () => {
    const { writeDestinations } = await import('./write-destinations.js');
    writeDestinations(AGENT_GROUP_ID, SESSION_ID);
    writeDestinations(AGENT_GROUP_ID, SESSION_ID);

    const db = new Database(dbPath, { readonly: true });
    const rows = db.prepare("SELECT COUNT(*) as count FROM destinations WHERE channel_type = 'host'").get() as {
      count: number;
    };
    db.close();

    expect(rows.count).toBe(1);
  });
});
