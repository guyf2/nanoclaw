import { getSession } from '../../db/sessions.js';
import { wakeContainer } from '../../container-runner.js';
import { writeSessionMessage } from '../../session-manager.js';
import { register } from '../registry.js';
import type { CallerContext } from '../frame.js';
import { log } from '../../log.js';
import { popHostReplies } from '../../channels/host-replies.js';

register({
  name: 'sessions-send-host-message',
  description:
    'Send a trusted host message to a session (Claude Code → agent). Writes to inbound.db as channel_type=host and wakes the container.',
  access: 'open',
  resource: 'sessions',
  parseArgs(raw) {
    const id = raw.id ?? raw.session_id;
    const text = raw.text ?? raw.message;
    if (typeof id !== 'string' || !id) throw new Error('id is required');
    if (typeof text !== 'string' || !text) throw new Error('text is required');
    return { id, text };
  },
  async handler({ id, text }: { id: string; text: string }, ctx: CallerContext) {
    if (ctx.caller !== 'host') {
      return { ok: false, error: 'sessions-send-host-message is restricted to the host process' };
    }
    const session = getSession(id);
    if (!session) return { ok: false, error: `Session ${id} not found` };

    const msgId = `host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeSessionMessage(session.agent_group_id, session.id, {
      id: msgId,
      kind: 'chat',
      timestamp: new Date().toISOString(),
      platformId: 'host',
      channelType: 'host',
      threadId: null,
      content: JSON.stringify({ text, sender: 'Claude Code', senderId: 'host' }),
      processAfter: null,
      recurrence: null,
      trigger: 1,
    });

    const woke = await wakeContainer(session);
    log.info('Host message sent', { sessionId: id, woke });
    return { ok: true, messageId: msgId, woke };
  },
});

register({
  name: 'sessions-get-host-replies',
  description:
    'Read and clear buffered replies from Jarvis to host-channel messages. Returns an array of reply strings and clears the buffer.',
  access: 'open',
  resource: 'sessions',
  parseArgs(raw) {
    const id = raw.id ?? raw.session_id;
    if (typeof id !== 'string' || !id) throw new Error('id is required');
    return { id };
  },
  async handler({ id }: { id: string }, ctx: CallerContext) {
    if (ctx.caller !== 'host') {
      return { ok: false, error: 'sessions-get-host-replies is restricted to the host process' };
    }
    const session = getSession(id);
    if (!session) return { ok: false, error: `Session ${id} not found` };
    const replies = popHostReplies(id);
    return { ok: true, replies };
  },
});
