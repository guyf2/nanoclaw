/**
 * Telegram Actions module — host-side delivery handlers for container-initiated
 * Telegram group forum topic operations.
 *
 * Three delivery actions:
 *   create_telegram_topic  — blocking (writes result to inbound.db, wakes container)
 *   close_telegram_topic   — fire-and-forget
 *   delete_telegram_topic  — fire-and-forget
 *
 * The container calls these via MCP tools in mcp-tools/telegram.ts. The bot
 * token is read from .env (TELEGRAM_BOT_TOKEN) at call time.
 */
import { registerDeliveryAction } from '../../delivery.js';
import { readEnvFile } from '../../env.js';
import { log } from '../../log.js';
import { writeSessionMessage } from '../../session-manager.js';
import { wakeContainer } from '../../container-runner.js';
import { getSession } from '../../db/sessions.js';
import type { Session } from '../../types.js';

async function callTelegramApi(
  token: string,
  method: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; description?: string }> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<{
    ok: boolean;
    result?: unknown;
    description?: string;
  }>;
}

function getTelegramToken(): string | null {
  const env = readEnvFile(['TELEGRAM_BOT_TOKEN']);
  return env.TELEGRAM_BOT_TOKEN ?? null;
}

/** Normalize chatId — strip 'telegram:' prefix if present, return numeric string. */
function normalizeChatId(raw: unknown): string {
  const s = String(raw);
  return s.startsWith('telegram:') ? s.slice('telegram:'.length) : s;
}

function respondToAgent(session: Session, requestId: string, payload: Record<string, unknown>): void {
  writeSessionMessage(session.agent_group_id, session.id, {
    id: `tg-resp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'system',
    timestamp: new Date().toISOString(),
    platformId: session.agent_group_id,
    channelType: 'agent',
    threadId: null,
    content: JSON.stringify({
      type: 'telegram_action_result',
      requestId,
      ...payload,
    }),
  });
  const fresh = getSession(session.id);
  if (fresh) {
    wakeContainer(fresh).catch((err) =>
      log.error('Failed to wake container after telegram action result', {
        err,
      }),
    );
  }
}

async function handleCreateTelegramTopic(content: Record<string, unknown>, session: Session): Promise<void> {
  const requestId = content.requestId as string;
  const chatId = normalizeChatId(content.chatId);
  const name = content.name as string;

  const token = getTelegramToken();
  if (!token) {
    log.error('create_telegram_topic: TELEGRAM_BOT_TOKEN not configured');
    respondToAgent(session, requestId, {
      error: 'TELEGRAM_BOT_TOKEN not configured',
    });
    return;
  }

  log.info('Creating Telegram forum topic', {
    chatId,
    name,
    sessionId: session.id,
  });
  const resp = await callTelegramApi(token, 'createForumTopic', {
    chat_id: chatId,
    name,
  });

  if (!resp.ok) {
    log.warn('createForumTopic failed', {
      chatId,
      name,
      description: resp.description,
    });
    respondToAgent(session, requestId, {
      error: resp.description ?? 'createForumTopic failed',
    });
    return;
  }

  const result = resp.result as { message_thread_id: number; name: string };
  log.info('Telegram forum topic created', {
    chatId,
    topicId: result.message_thread_id,
    name: result.name,
  });
  respondToAgent(session, requestId, {
    topicId: result.message_thread_id,
    chatId,
    name: result.name,
  });
}

async function handleCloseTelegramTopic(content: Record<string, unknown>, _session: Session): Promise<void> {
  const chatId = normalizeChatId(content.chatId);
  const topicId = content.topicId as number;

  const token = getTelegramToken();
  if (!token) return;

  const resp = await callTelegramApi(token, 'closeForumTopic', {
    chat_id: chatId,
    message_thread_id: topicId,
  });
  if (!resp.ok) {
    log.warn('closeForumTopic failed', {
      chatId,
      topicId,
      description: resp.description,
    });
  } else {
    log.info('Telegram forum topic closed', { chatId, topicId });
  }
}

async function handleDeleteTelegramTopic(content: Record<string, unknown>, _session: Session): Promise<void> {
  const chatId = normalizeChatId(content.chatId);
  const topicId = content.topicId as number;

  const token = getTelegramToken();
  if (!token) return;

  const resp = await callTelegramApi(token, 'deleteForumTopic', {
    chat_id: chatId,
    message_thread_id: topicId,
  });
  if (!resp.ok) {
    log.warn('deleteForumTopic failed', {
      chatId,
      topicId,
      description: resp.description,
    });
  } else {
    log.info('Telegram forum topic deleted', { chatId, topicId });
  }
}

registerDeliveryAction('create_telegram_topic', handleCreateTelegramTopic);
registerDeliveryAction('close_telegram_topic', handleCloseTelegramTopic);
registerDeliveryAction('delete_telegram_topic', handleDeleteTelegramTopic);
