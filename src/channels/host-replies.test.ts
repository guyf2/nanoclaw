/**
 * Tests for the host-reply in-memory buffer.
 *   - bufferHostReply adds text to the buffer
 *   - popHostReplies returns all buffered replies and clears the buffer
 *   - popHostReplies returns empty array when no replies buffered
 *   - separate session IDs are independent
 */
import { describe, it, expect, beforeEach } from 'vitest';

import { bufferHostReply, popHostReplies, clearHostReplies } from './host-replies.js';

describe('host-replies buffer', () => {
  // Clear any state leaked from other tests by popping before each case
  beforeEach(() => {
    popHostReplies('sess-a');
    popHostReplies('sess-b');
  });

  it('returns empty array when no replies have been buffered', () => {
    const replies = popHostReplies('sess-empty');
    expect(replies).toEqual([]);
  });

  it('buffers a reply and returns it via popHostReplies', () => {
    bufferHostReply('sess-a', 'Hello from Jarvis');
    const replies = popHostReplies('sess-a');
    expect(replies).toEqual(['Hello from Jarvis']);
  });

  it('popHostReplies clears the buffer — second pop returns empty', () => {
    bufferHostReply('sess-a', 'First reply');
    popHostReplies('sess-a');
    const second = popHostReplies('sess-a');
    expect(second).toEqual([]);
  });

  it('buffers multiple replies in order', () => {
    bufferHostReply('sess-a', 'Reply 1');
    bufferHostReply('sess-a', 'Reply 2');
    bufferHostReply('sess-a', 'Reply 3');
    const replies = popHostReplies('sess-a');
    expect(replies).toEqual(['Reply 1', 'Reply 2', 'Reply 3']);
  });

  it('clearHostReplies removes buffered entries without returning them', () => {
    bufferHostReply('sess-c', 'hello');
    clearHostReplies('sess-c');
    expect(popHostReplies('sess-c')).toEqual([]);
  });

  it('separate session IDs are independent', () => {
    bufferHostReply('sess-a', 'For A');
    bufferHostReply('sess-b', 'For B');

    const repliesA = popHostReplies('sess-a');
    const repliesB = popHostReplies('sess-b');

    expect(repliesA).toEqual(['For A']);
    expect(repliesB).toEqual(['For B']);
  });
});
