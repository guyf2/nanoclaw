/**
 * Tests for the ack module — immediate AI-generated acknowledgment.
 *
 * Covers 6 acceptance criteria:
 * 1. ACK_ENABLED not set → sendAck returns immediately, no fetch, no delivery
 * 2. ACK_ENABLED=true, ANTHROPIC_API_KEY not set → same no-op
 * 3. ACK_ENABLED=true, key present, fetch succeeds → deliver() called with ack text
 * 4. ACK_ENABLED=true, fetch throws → error logged, no throw
 * 5. ACK_ENABLED=true, delivery throws → error logged, no throw
 * 6. wake=false guard lives in router.ts — sendAck itself has no wake param;
 *    covered by caller-level test (not ack module responsibility)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- mock delivery adapter ---
const mockDeliver = vi.fn();
vi.mock('../../delivery.js', () => ({
  getDeliveryAdapter: () => ({ deliver: mockDeliver }),
}));

// --- mock env reader ---
// vi.hoisted ensures mockReadEnvFile is initialized before module-level
// side effects run (initAck() fires at import time in the module).
const { mockReadEnvFile } = vi.hoisted(() => ({
  mockReadEnvFile: vi.fn().mockReturnValue({}),
}));
vi.mock('../../env.js', () => ({
  readEnvFile: (keys: string[]) => mockReadEnvFile(keys),
}));

// --- mock log ---
const mockLogError = vi.fn();
vi.mock('../../log.js', () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: (msg: string, ctx?: unknown) => mockLogError(msg, ctx),
  },
}));

// import AFTER mocks are set up
// We import a fresh module per group using dynamic import with cache-busting
// because initAck reads env once at module load. Instead, we expose
// sendAck and initAck and call initAck explicitly in each test group.
import { initAck, sendAck } from './index.js';

describe('ack module — no-op when disabled', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset global fetch mock
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scenario 1: ACK_ENABLED not set → returns immediately, no fetch, no deliver', async () => {
    mockReadEnvFile.mockReturnValue({}); // neither key present
    initAck();

    await sendAck('telegram', 'plat-1', 'thread-1', 'Hello there');

    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it('scenario 2: ACK_ENABLED=true but ANTHROPIC_API_KEY missing → no-op', async () => {
    mockReadEnvFile.mockReturnValue({ ACK_ENABLED: 'true' }); // no API key
    initAck();

    await sendAck('telegram', 'plat-1', 'thread-1', 'Hello there');

    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  });
});

describe('ack module — enabled path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadEnvFile.mockReturnValue({ ACK_ENABLED: 'true', ANTHROPIC_API_KEY: 'test-key-abc' });
    initAck();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scenario 3: fetch succeeds → deliver() called with ack text from API', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: 'Looking into your question about schedules now.' }],
      }),
    });
    vi.stubGlobal('fetch', fakeFetch);

    await sendAck('telegram', 'plat-1', 'thread-1', 'What time does the event start?');

    expect(fakeFetch).toHaveBeenCalledOnce();
    // Verify model and API key in the request
    const [url, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('claude-haiku-4-5-20251001');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('test-key-abc');

    expect(mockDeliver).toHaveBeenCalledOnce();
    const deliverArgs = mockDeliver.mock.calls[0];
    expect(deliverArgs[0]).toBe('telegram'); // channelType
    expect(deliverArgs[1]).toBe('plat-1'); // platformId
    expect(deliverArgs[2]).toBe('thread-1'); // threadId
    expect(deliverArgs[3]).toBe('chat'); // kind
    const delivered = JSON.parse(deliverArgs[4] as string);
    expect(delivered.text).toBe('Looking into your question about schedules now.');
  });

  it('scenario 4: fetch throws → error logged, no throw, deliver not called', async () => {
    const fakeFetch = vi.fn().mockRejectedValue(new Error('Network error'));
    vi.stubGlobal('fetch', fakeFetch);

    // Must not throw
    await expect(sendAck('telegram', 'plat-1', 'thread-1', 'some message')).resolves.toBeUndefined();

    expect(mockLogError).toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it('scenario 5: deliver throws → error logged, no throw', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: 'On it!' }],
      }),
    });
    vi.stubGlobal('fetch', fakeFetch);
    mockDeliver.mockRejectedValue(new Error('Delivery failed'));

    await expect(sendAck('telegram', 'plat-1', 'thread-1', 'urgent question')).resolves.toBeUndefined();

    expect(mockLogError).toHaveBeenCalled();
  });
});

describe('ack module — message truncation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadEnvFile.mockReturnValue({ ACK_ENABLED: 'true', ANTHROPIC_API_KEY: 'test-key-abc' });
    initAck();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('truncates user message to 500 chars before sending to API', async () => {
    const longMessage = 'x'.repeat(600);
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: 'Got it.' }] }),
    });
    vi.stubGlobal('fetch', fakeFetch);

    await sendAck('telegram', 'plat-1', 'thread-1', longMessage);

    const [, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    const userContent = body.messages[0].content as string;
    expect(userContent.length).toBe(500);
  });
});
