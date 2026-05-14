# Topic Thread Reply Design

## Purpose
Users message Jarvis in either the Telegram main group chat or a topic sub-thread and Jarvis responds in the same context (main chat → main chat, topic 115 → topic 115). Currently Jarvis does not correctly distinguish these contexts because the Chat SDK encodes the main-group channel as `"telegram:-chatId"` (no topic suffix) rather than `null`, causing main-chat messages to create new orphaned sessions instead of matching existing null-thread sessions.

## Users
Telegram group members who interact with Jarvis in any context — main group chat or topic threads.

## Success Criteria
- [ ] Message sent in main group chat → Jarvis replies in main group chat (existing null-thread session reused, no orphaned sessions)
- [ ] Message sent in topic thread 115 → Jarvis replies in topic thread 115
- [ ] Message sent in a different topic thread (e.g., 186) → Jarvis replies in topic thread 186
- [ ] Prior main-chat sessions (`thread_id = null`) are not orphaned by new messages
- [ ] All 343 existing tests continue to pass; 3+ new tests added

## Constraints
- Backward compatible: existing sessions with `thread_id = null` must not be orphaned
- No schema migrations (sessions table already has `thread_id` column)
- No change to ChannelAdapter interface or Chat SDK behavior
- Working directory: `/home/guy/code_projects/nanoclaw`; branch: `feat/topic-thread-reply` from `main_guy`

## Out of Scope
- Adding new engage modes (current `pattern + '.'` already responds to all messages)
- DM thread handling (already works; `is_group=0` collapses sub-threads)
- Slash-command topic routing
- Multi-agent topic threading

## Resolved Facts (from codebase analysis)
- `src/channels/telegram.ts:211` — `supportsThreads: true` ✅
- `src/router.ts:163-168` — threadId preserved since `supportsThreads=true` ✅
- `src/router.ts:410-413` — `effectiveSessionMode = 'per-thread'` for group chats with thread-aware adapters ✅
- `src/db/sessions.ts:19-53` — `findSessionForAgent` uses `thread_id` in SQL ✅
- `src/session-manager.ts:115` — `resolveSession` stores `thread_id` in session row ✅
- `src/delivery.ts:370-377` — delivery passes `msg.thread_id` to the adapter ✅
- Container `send_message` tool reads `session_routing.thread_id` → writes to `messages_out.thread_id` ✅
- Current wiring: `engage_mode = 'pattern'`, `engage_pattern = '.'` (all messages), `session_mode = 'shared'` (auto-overridden to `'per-thread'` by router) ✅

## Root Cause

The Chat SDK's Telegram adapter encodes thread IDs as:
- **Main group chat** (no `message_thread_id`): `"telegram:-1003825817759"` — same as `channelType + ":" + platformId`
- **Topic thread 115**: `"telegram:-1003825817759:115"` — has a `:topicId` numeric suffix

With `supportsThreads: true`, the router preserves this threadId. For main-chat messages, `event.threadId = "telegram:-1003825817759"` (not null). `resolveSession` with `effectiveSessionMode = 'per-thread'` looks for `thread_id = "telegram:-1003825817759"`, finds no match (existing sessions use `thread_id = null`), and creates a new session — orphaning the old conversation.

## Approach Chosen: Router Normalization (One-Line Fix)

After the existing `supportsThreads` check in `src/router.ts`, add a normalization step:
```typescript
// Normalize base-channel thread encoding to null.
// Adapters encode the main channel as "{channelType}:{platformId}" (no topic suffix).
// This is not a real sub-thread — keep null-thread session semantics so existing
// sessions are not orphaned when a thread-aware adapter is in use.
if (event.threadId === `${event.channelType}:${event.platformId}`) {
  event = { ...event, threadId: null };
}
```

This is generic (works for any adapter) and requires no adapter interface changes.

**Why this works:**
- Main chat: `"telegram:-1003825817759" === "telegram" + ":" + "-1003825817759"` → true → normalized to null → existing null-thread session found ✅
- Topic 115: `"telegram:-1003825817759:115" !== "telegram:-1003825817759"` → false → kept → per-thread session created ✅

## Architecture

```
Telegram update (message_thread_id: 115)
    │
    ▼
Chat SDK adapter
    encodeThreadId → "telegram:-1003825817759:115"
    │
    ▼
chat-sdk-bridge.ts onNewMessage(thread, message)
    onInbound(channelId="-1003825817759", threadId="telegram:-1003825817759:115", msg)
    │
    ▼
router.ts routeInbound(event)
    [0] supportsThreads check → preserved (supportsThreads=true)
    [NEW] base-channel normalization → "telegram:-chatId" → null; topic IDs kept
    [1] messaging group lookup by platformId
    deliverToAgent → effectiveSessionMode = 'per-thread' (group + threads)
    resolveSession(agentGroupId, mgId, "telegram:-1003825817759:115", 'per-thread')
    → creates/finds session with thread_id = "telegram:-1003825817759:115"
    writeSessionMessage(... threadId = "telegram:-1003825817759:115" ...)
    │
    ▼
container (Jarvis)
    session_routing.thread_id = "telegram:-1003825817759:115"
    send_message → messages_out.thread_id = "telegram:-1003825817759:115"
    │
    ▼
delivery.ts → adapter.deliver(platformId, "telegram:-1003825817759:115", msg)
    │
    ▼
chat-sdk-bridge.ts deliver()
    tid = "telegram:-1003825817759:115"
    adapter.postMessage(tid, ...) → Telegram API: message_thread_id = 115
    │
    ▼
Telegram → reply appears in topic thread 115 ✅
```

## Components

| Component | Change | File |
|-----------|--------|------|
| Router thread normalization | +4 lines after `supportsThreads` check | `src/router.ts:168` |
| Router tests | 2-3 new tests for normalization + topic session | `src/router.test.ts` or equivalent |

All other components (delivery, session-manager, container tools, chat-sdk-bridge) already handle topic threads correctly and require NO changes.

## Data Flow

**Main chat message:**
1. `event.threadId = "telegram:-1003825817759"` → normalization → `null`
2. `resolveSession(..., null, 'per-thread')` → finds existing `thread_id = null` session
3. Session routing: `thread_id = null`
4. Container reply: `messages_out.thread_id = null`
5. Delivery: `adapter.deliver(platformId, null, msg)` → `tid = null ?? platformId = "-1003825817759"` → main chat reply ✅

**Topic thread message (topic 115):**
1. `event.threadId = "telegram:-1003825817759:115"` → normalization skipped
2. `resolveSession(..., "telegram:-1003825817759:115", 'per-thread')` → creates new per-thread session
3. Session routing: `thread_id = "telegram:-1003825817759:115"`
4. Container reply: `messages_out.thread_id = "telegram:-1003825817759:115"`
5. Delivery: `adapter.deliver(platformId, "telegram:-1003825817759:115", msg)` → topic 115 reply ✅

## Error Handling

- If `resolveSession` fails to create a session for a topic thread, the error propagates to `deliverToAgent`'s caller which logs and exits `routeInbound`. No crash.
- If container cannot start for a new topic session, the topic message is left pending. Host sweep will retry on the next tick.
- Normalization is a pure string equality check with no side effects; cannot throw.

## Testing Strategy

### New tests (in `src/router.test.ts` or existing test file):

1. **Main-chat normalization**: Given `channelType="telegram"`, `platformId="-1003825817759"`, `threadId="telegram:-1003825817759"` → after routing, session lookup uses `threadId=null`.
2. **Topic thread preserved**: Given `threadId="telegram:-1003825817759:115"` → after routing, session lookup uses `threadId="telegram:-1003825817759:115"` (not normalized).
3. **Non-matching prefix not normalized**: Given `threadId="slack:C123:456"` and `channelType="telegram"`, `platformId="-1003825817759"` → NOT normalized (different types don't match).

### Regression check:
- `npx vitest run` from `/home/guy/code_projects/nanoclaw` → 343+ tests pass

## Questions Resolved
- Q: Does the container write the correct thread_id to messages_out?
  A: Yes — `core.ts:resolveRouting()` reads `getSessionRouting()` which returns `session_routing.thread_id` written by `writeSessionRouting`. If session has `thread_id = "telegram:-1003825817759:115"`, the reply goes to topic 115.
- Q: Does evaluateEngage require @mention for topic threads?
  A: No — current wiring uses `engage_mode='pattern'` with `'.'` which matches all messages.
- Q: What is the main-chat threadId from the Chat SDK?
  A: `"telegram:{chatId}"` (no `:topicId` suffix) — which equals `channelType + ":" + platformId`. This is the normalization trigger.
- Q: Do existing null-thread sessions get orphaned?
  A: They would without the fix. The normalization prevents this.
