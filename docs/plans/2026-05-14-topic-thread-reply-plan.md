# Topic Thread Reply — Implementation Plan

> **For Claude:** REQUIRED: Follow this plan task-by-task using TDD.
> **Design:** See `docs/plans/2026-05-14-topic-thread-reply-design.md` for full specification.

**Goal:** Fix Jarvis thread routing so messages in the Telegram main group chat reuse the existing null-thread session instead of creating orphaned sessions, while topic-thread messages continue to create per-thread sessions.

**Architecture:** Add a 4-line normalization block immediately after the existing `supportsThreads` check in `src/router.ts`. When the incoming `threadId` exactly equals `"${channelType}:${platformId}"` (the encoding the Chat SDK uses for the main-group channel), reset it to `null` before any session lookup. Topic thread IDs (`"telegram:-chatId:topicId"`) have a `:topicId` numeric suffix and never match this condition, so they pass through unchanged. No other files need changes.

**Tech Stack:** TypeScript strict, Vitest, better-sqlite3, the nanoclaw session/DB layer.

**Prerequisites:**
- Branch `feat/topic-thread-reply` already created from `main_guy` and checked out.
- Baseline: 343/343 tests pass (4 pre-existing failures in `resetStuckProcessingRows` x2 and credential-proxy OAuth x2 — do NOT count as regressions).
- Working directory for all commands: `/home/guy/code_projects/nanoclaw`.

**Durable Decisions:**
- Change scope: exactly 1 production file (`src/router.ts`) + 1 test file (`src/host-core.test.ts`).
- Normalization lives in `routeInbound`, immediately after the `!adapter.supportsThreads` block (router.ts line 168), before the `const isMention` line.
- New tests use the `describe('router', ...)` block that already exists in `src/host-core.test.ts` — no new test file.
- Tests assert session `thread_id` by calling `findSession(mgId, null)` vs `findSession(mgId, threadId)` after `routeInbound()`, not by inspecting internal router state.
- Test messaging group must use `channel_type: 'telegram'` and `platform_id: '-1003825817759'` to match the real-world case. The seed `beforeEach` in the existing `router` describe block uses `discord`/`chan-123` — the new tests create their own groups, keeping them fully isolated from the pre-existing tests.

---

## Relevant Codebase Files

### Core files
- `src/router.ts:158-168` — `routeInbound` function, insertion point immediately after the `if (adapter && !adapter.supportsThreads)` block
- `src/host-core.test.ts:360-538` — existing `describe('router', ...)` block with beforeEach setup and all router tests; new tests append here
- `src/db/sessions.ts:19-28` — `findSession(messagingGroupId, threadId)` — the query used to assert session lookup after routing
- `src/db/index.ts` — exports `initTestDb`, `runMigrations`, `closeDb`, `createAgentGroup`, `createMessagingGroup`, `createMessagingGroupAgent` used by test beforeEach (tests import via `.js` extension under ESM interop, but the source file is `.ts`)

### Patterns to follow
- `src/host-core.test.ts:394-427` — canonical router test: create event → call `routeInbound()` → assert `findSession()` result
- `src/host-core.test.ts:360-392` — beforeEach pattern: `createAgentGroup`, `createMessagingGroup`, `createMessagingGroupAgent` before each router test
- `src/host-core.test.ts:54-66` — outer beforeEach: `initTestDb() + runMigrations()` before all tests

---

## Phase 1: Router Normalization (Production Change)

> **Exit Criteria:** `src/router.ts` contains the normalization block; `npx vitest run src/host-core.test.ts` passes all pre-existing router tests (no regressions).

### Task 1: Insert normalization block in `src/router.ts`

**Files:**
- Modify: `src/router.ts:168` (insert after `event = { ...event, threadId: null };` closing brace)

**Step 1: Locate exact insertion point**

Read `src/router.ts` lines 163–170 to confirm the `!adapter.supportsThreads` block and the line immediately following the closing `}`.

The block currently ends at line 168 (the closing `}`). Insert the new block starting at line 169, before `const isMention`.

**Step 2: Write the normalization block**

After the existing block:
```typescript
  if (adapter && !adapter.supportsThreads) {
    event = { ...event, threadId: null };
  }
```

Insert immediately below it (before `const isMention`):
```typescript
  // Normalize base-channel thread encoding to null.
  // Adapters with supportsThreads=true encode the main channel as
  // "{channelType}:{platformId}" (no topic suffix). This is not a real
  // sub-thread — keep null-thread session semantics so existing sessions
  // are not orphaned when a thread-aware adapter is in use.
  if (event.threadId === `${event.channelType}:${event.platformId}`) {
    event = { ...event, threadId: null };
  }
```

The result after both blocks:
```typescript
  // 0. Apply the adapter's thread policy. Non-threaded adapters (Telegram,
  //    WhatsApp, iMessage, email) collapse threads to the channel.
  const adapter = getChannelAdapter(event.channelType);
  if (adapter && !adapter.supportsThreads) {
    event = { ...event, threadId: null };
  }

  // Normalize base-channel thread encoding to null.
  // Adapters with supportsThreads=true encode the main channel as
  // "{channelType}:{platformId}" (no topic suffix). This is not a real
  // sub-thread — keep null-thread session semantics so existing sessions
  // are not orphaned when a thread-aware adapter is in use.
  if (event.threadId === `${event.channelType}:${event.platformId}`) {
    event = { ...event, threadId: null };
  }

  const isMention = event.message.isMention === true;
```

**Step 3: Run pre-existing router tests to confirm no regression**

Run: `cd /home/guy/code_projects/nanoclaw && npx vitest run src/host-core.test.ts`
Expected: All pre-existing tests PASS. The 3 new tests do not exist yet, so no new failures.

**Step 4: Commit**

```bash
cd /home/guy/code_projects/nanoclaw
git add src/router.ts
git commit -m "fix(router): normalize base-channel threadId to null for thread-aware adapters

When a thread-aware adapter (supportsThreads=true) receives a main-group
message, the Chat SDK encodes the thread as '{channelType}:{platformId}'
(no topic suffix). This is not a real sub-thread. Without normalization,
resolveSession looks for thread_id='{channelType}:{platformId}', finds no
match (existing sessions have thread_id=null), and creates an orphaned session.

Topic thread IDs include a ':topicId' numeric suffix and never match this
condition, so they continue to get per-thread sessions as expected."
```

---

## Phase 2: New Tests

> **Exit Criteria:** 3 new tests added to `src/host-core.test.ts`; `npx vitest run src/host-core.test.ts` shows 3 new passing tests; full suite `npx vitest run` shows 346+ tests passing (343 baseline + 3 new).

### Task 2: Write 3 new router tests in `src/host-core.test.ts`

**Files:**
- Modify: `src/host-core.test.ts` — append 3 new `it(...)` blocks inside the existing `describe('router', ...)` block, after the last existing test in that describe block.

**Background — test scaffolding pattern:**

Each new test uses a fresh messaging group (different `id` and `platform_id` from the seed `mg-1`). The describe's `beforeEach` already creates `ag-1`, the default `mg-1` (discord/chan-123), and `mga-1`. New tests create additional rows via `createMessagingGroup` + `createMessagingGroupAgent` for the Telegram-specific group.

The channel registry has no Telegram adapter registered in the test environment (adapters are registered at runtime by the channel setup). With no registered adapter, `getChannelAdapter('telegram')` returns `undefined`, so `adapter?.supportsThreads === true` is `false` — the existing `!supportsThreads` block does NOT null out the threadId. This means the normalization check `event.threadId === \`${event.channelType}:${event.platformId}\`` fires without interference.

**Critical session_mode constraint (verified in `src/session-manager.ts:115`):**
`resolveSession` stores `thread_id` based on `sessionMode`: `const lookupThreadId = sessionMode === 'per-thread' ? threadId : null`. With no telegram adapter registered, `adapterSupportsThreads=false`, so `effectiveSessionMode` equals the wiring's `session_mode` directly. This means:
- **Test A** (main-group normalization) must use `session_mode: 'shared'` — the normalization sets `threadId=null` before `resolveSession`, so `thread_id=null` is stored regardless. Correct.
- **Test B** (topic thread preserved) must use `session_mode: 'per-thread'` — without this, `resolveSession` stores `thread_id=null` even when `threadId='telegram:-1003825817759:115'` is passed, making `findSession('mg-tg2', topicThreadId)` return `undefined` and the test fail.
- **Test C** (non-matching prefix) must use `session_mode: 'per-thread'` — same reason: the foreign threadId must be stored in the DB row for the assertion to work.

**Step 1: Write Test A — main-chat normalization**

Test: `'normalizes main-group threadId (telegram:-chatId) to null so existing null-thread sessions are reused'`

```typescript
it('normalizes main-group threadId (telegram:-chatId) to null so existing null-thread sessions are reused', async () => {
  const { routeInbound } = await import('./router.js');

  // Create a Telegram messaging group + wiring for this test.
  createMessagingGroup({
    id: 'mg-tg',
    channel_type: 'telegram',
    platform_id: '-1003825817759',
    name: 'Telegram Group',
    is_group: 1,
    unknown_sender_policy: 'public',
    created_at: now(),
  });
  createMessagingGroupAgent({
    id: 'mga-tg',
    messaging_group_id: 'mg-tg',
    agent_group_id: 'ag-1',
    engage_mode: 'pattern',
    engage_pattern: '.',
    sender_scope: 'all',
    ignored_message_policy: 'drop',
    session_mode: 'shared',
    priority: 0,
    created_at: now(),
  });

  // First message: main-group threadId ("telegram:-chatId") → must normalize to null.
  await routeInbound({
    channelType: 'telegram',
    platformId: '-1003825817759',
    threadId: 'telegram:-1003825817759',
    message: {
      id: 'msg-tg-1',
      kind: 'chat',
      content: JSON.stringify({ sender: 'User', text: 'Hello main chat' }),
      timestamp: now(),
    },
  });

  // Session must have thread_id = null (not 'telegram:-1003825817759').
  const session1 = findSession('mg-tg', null);
  expect(session1).toBeDefined();

  // Second message: same encoding → must REUSE the same session (no new session created).
  await routeInbound({
    channelType: 'telegram',
    platformId: '-1003825817759',
    threadId: 'telegram:-1003825817759',
    message: {
      id: 'msg-tg-2',
      kind: 'chat',
      content: JSON.stringify({ sender: 'User', text: 'Second message' }),
      timestamp: now(),
    },
  });

  const session2 = findSession('mg-tg', null);
  expect(session2).toBeDefined();
  expect(session2!.id).toBe(session1!.id);  // same session — not orphaned
});
```

Run: `cd /home/guy/code_projects/nanoclaw && npx vitest run src/host-core.test.ts`
Expected: Test A passes; all pre-existing tests still pass.

**Step 2: Write Test B — topic thread preserved**

Test: `'preserves topic thread ID (telegram:-chatId:topicId) — creates a separate per-thread session'`

```typescript
it('preserves topic thread ID (telegram:-chatId:topicId) — creates a separate per-thread session', async () => {
  const { routeInbound } = await import('./router.js');

  createMessagingGroup({
    id: 'mg-tg2',
    channel_type: 'telegram',
    platform_id: '-1003825817759',
    name: 'Telegram Group 2',
    is_group: 1,
    unknown_sender_policy: 'public',
    created_at: now(),
  });
  createMessagingGroupAgent({
    id: 'mga-tg2',
    messaging_group_id: 'mg-tg2',
    agent_group_id: 'ag-1',
    engage_mode: 'pattern',
    engage_pattern: '.',
    sender_scope: 'all',
    ignored_message_policy: 'drop',
    session_mode: 'per-thread',  // REQUIRED: no telegram adapter in tests → effectiveSessionMode='per-thread' → resolveSession stores threadId in DB row
    priority: 0,
    created_at: now(),
  });

  const topicThreadId = 'telegram:-1003825817759:115';

  await routeInbound({
    channelType: 'telegram',
    platformId: '-1003825817759',
    threadId: topicThreadId,
    message: {
      id: 'msg-topic-1',
      kind: 'chat',
      content: JSON.stringify({ sender: 'User', text: 'Hello topic 115' }),
      timestamp: now(),
    },
  });

  // Session must have thread_id = topicThreadId (NOT null — not normalized).
  const topicSession = findSession('mg-tg2', topicThreadId);
  expect(topicSession).toBeDefined();

  // No null-thread session should exist — topic thread did not collapse to main chat.
  const nullSession = findSession('mg-tg2', null);
  expect(nullSession).toBeUndefined();
});
```

Run: `cd /home/guy/code_projects/nanoclaw && npx vitest run src/host-core.test.ts`
Expected: Tests A and B pass.

**Step 3: Write Test C — non-matching prefix not normalized**

Test: `'does not normalize threadId when channelType/platformId do not match the thread prefix'`

```typescript
it('does not normalize threadId when channelType/platformId do not match the thread prefix', async () => {
  const { routeInbound } = await import('./router.js');

  // Messaging group with channelType='telegram', platformId='-1003825817759'.
  createMessagingGroup({
    id: 'mg-tg3',
    channel_type: 'telegram',
    platform_id: '-1003825817759',
    name: 'Telegram Group 3',
    is_group: 1,
    unknown_sender_policy: 'public',
    created_at: now(),
  });
  createMessagingGroupAgent({
    id: 'mga-tg3',
    messaging_group_id: 'mg-tg3',
    agent_group_id: 'ag-1',
    engage_mode: 'pattern',
    engage_pattern: '.',
    sender_scope: 'all',
    ignored_message_policy: 'drop',
    session_mode: 'per-thread',  // REQUIRED: must store foreign threadId in DB row so assertion findSession(mgId, foreignThreadId) works
    priority: 0,
    created_at: now(),
  });

  // threadId has a DIFFERENT channel-type prefix (slack) — must NOT normalize.
  const foreignThreadId = 'slack:C123:456';

  await routeInbound({
    channelType: 'telegram',
    platformId: '-1003825817759',
    threadId: foreignThreadId,
    message: {
      id: 'msg-foreign-1',
      kind: 'chat',
      content: JSON.stringify({ sender: 'User', text: 'cross-channel confusion' }),
      timestamp: now(),
    },
  });

  // The session must carry the original threadId — it was NOT normalized to null.
  const session = findSession('mg-tg3', foreignThreadId);
  expect(session).toBeDefined();

  const nullSession = findSession('mg-tg3', null);
  expect(nullSession).toBeUndefined();
});
```

Run: `cd /home/guy/code_projects/nanoclaw && npx vitest run src/host-core.test.ts`
Expected: All 3 new tests + all pre-existing tests pass.

**Step 4: Run full suite to confirm 343 + 3 baseline**

Run: `cd /home/guy/code_projects/nanoclaw && npx vitest run`
Expected: 346+ tests pass (343 baseline + 3 new). The 4 pre-existing failures (`resetStuckProcessingRows x2`, `credential-proxy OAuth x2`) continue to appear — do NOT treat them as regressions.

**Step 5: Commit**

```bash
cd /home/guy/code_projects/nanoclaw
git add src/host-core.test.ts
git commit -m "test(router): add 3 tests for thread normalization and topic-thread preservation

- main-group threadId (telegram:-chatId) normalizes to null → existing
  null-thread session reused across messages
- topic thread ID (telegram:-chatId:topicId) preserved → per-thread session
  created and not collapsed to main chat
- foreign-prefix threadId (slack:C123:456 on telegram channel) not normalized
  → session carries original threadId"
```

---

## Risks

| Risk | P | I | Score | Mitigation |
|------|---|---|-------|------------|
| Test isolation collision: two new tests use `platform_id: '-1003825817759'` each in their own group (mg-tg, mg-tg2, mg-tg3) but all wire to `ag-1` which already has an existing null-thread session from test A when test B/C runs | 3 | 3 | 9 | Each test uses a distinct `messaging_group_id` (`mg-tg`, `mg-tg2`, `mg-tg3`) — `findSession` is always scoped to `messaging_group_id`, so cross-contamination is impossible. |
| `vi.importActual` module caching: dynamic `import('./router.js')` inside `it()` blocks may return a stale module if the previous test imported it | 2 | 2 | 4 | Pre-existing router tests already use this pattern successfully (`src/host-core.test.ts:395-396`). Follow the same pattern. |
| `session_mode: 'shared'` on the wiring would prevent per-thread sessions from being created in Tests B and C | — | — | RESOLVED | Verified at `src/session-manager.ts:115`: `resolveSession` stores `thread_id = null` when `sessionMode !== 'per-thread'`. Tests B and C use `session_mode: 'per-thread'` explicitly so the topic/foreign threadId is stored in the DB row and `findSession(mgId, threadId)` succeeds. |

---

## Success Criteria

- [ ] `src/router.ts` contains the 4-line normalization block after the `!supportsThreads` block
- [ ] `src/host-core.test.ts` contains 3 new tests named as specified above
- [ ] `npx vitest run src/host-core.test.ts` passes ALL tests (pre-existing + 3 new)
- [ ] `npx vitest run` shows 346+ passing (343 baseline + 3 new); the 4 pre-existing failures are unchanged
- [ ] `git log --oneline feat/topic-thread-reply` shows exactly 2 new commits on top of the baseline
- [ ] Commits are on `feat/topic-thread-reply`, not on `main` or `main_guy`
