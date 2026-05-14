/**
 * Telegram MCP tools — forum topic management for group chats.
 *
 *   create_telegram_topic  — blocking: host creates the topic, returns topicId
 *   send_to_topic          — write a message directly to a topic thread
 *   close_telegram_topic   — fire-and-forget: host closes the topic
 *   delete_telegram_topic  — fire-and-forget: host deletes the topic
 *
 * The bot must be an admin in the target group with "Manage Topics" permission.
 * The group must have Topics (forum mode) enabled.
 */
import { findSystemActionResponse, markCompleted } from '../db/messages-in.js';
import { writeMessageOut } from '../db/messages-out.js';
import { registerTools } from './server.js';
import type { McpToolDefinition } from './types.js';

function log(msg: string): void {
  console.error(`[mcp-tools/telegram] ${msg}`);
}

function generateId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ok(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

function err(text: string) {
  return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Normalize chatId — strip 'telegram:' prefix if present. */
function normalizeChatId(raw: string): string {
  return raw.startsWith('telegram:') ? raw.slice('telegram:'.length) : raw;
}

export const createTelegramTopic: McpToolDefinition = {
  tool: {
    name: 'create_telegram_topic',
    description:
      'Create a new forum topic in a Telegram group where the bot is admin. Returns the topicId needed for send_to_topic, close_telegram_topic, and delete_telegram_topic. The group must have Topics (forum mode) enabled. This is a blocking call — execution pauses until the host confirms creation (up to 30s).',
    inputSchema: {
      type: 'object' as const,
      properties: {
        chatId: {
          type: 'string',
          description:
            'Telegram group chat ID (numeric, e.g. "-1001234567890"). Use the numeric ID of the group, not the username.',
        },
        name: {
          type: 'string',
          description: 'Topic name (1–128 characters).',
        },
      },
      required: ['chatId', 'name'],
    },
  },
  async handler(args) {
    const rawChatId = args.chatId as string;
    const name = args.name as string;
    if (!rawChatId || !name) return err('chatId and name are required');
    if (name.length > 128) return err('Topic name must be 128 characters or less');

    const chatId = normalizeChatId(rawChatId);
    const requestId = generateId();

    writeMessageOut({
      id: requestId,
      kind: 'system',
      content: JSON.stringify({ action: 'create_telegram_topic', requestId, chatId, name }),
    });

    log(`create_telegram_topic: ${requestId} chat=${chatId} name="${name}"`);

    // Poll for host response (host writes telegram_action_result to inbound.db)
    const timeout = 30_000;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const response = findSystemActionResponse(requestId);
      if (response) {
        const parsed = JSON.parse(response.content) as {
          type: string;
          requestId: string;
          topicId?: number;
          chatId?: string;
          name?: string;
          error?: string;
        };
        markCompleted([response.id]);

        if (parsed.error) {
          log(`create_telegram_topic error: ${parsed.error}`);
          return err(parsed.error);
        }

        log(`create_telegram_topic success: topicId=${parsed.topicId} chat=${parsed.chatId}`);
        return ok(
          JSON.stringify({ topicId: parsed.topicId, chatId: parsed.chatId, name: parsed.name }),
        );
      }
      await sleep(1000);
    }

    log(`create_telegram_topic timeout: ${requestId}`);
    return err('Timed out waiting for topic creation (30s)');
  },
};

export const sendToTopic: McpToolDefinition = {
  tool: {
    name: 'send_to_topic',
    description:
      'Send a text message directly to a specific Telegram forum topic thread. Use this to post task updates or conversation to an existing topic.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        chatId: {
          type: 'string',
          description: 'Telegram group chat ID (numeric, e.g. "-1001234567890").',
        },
        topicId: {
          type: 'number',
          description: 'The message_thread_id of the topic (returned by create_telegram_topic).',
        },
        text: {
          type: 'string',
          description: 'Message text to send.',
        },
      },
      required: ['chatId', 'topicId', 'text'],
    },
  },
  async handler(args) {
    const rawChatId = args.chatId as string;
    const topicId = args.topicId as number;
    const text = args.text as string;
    if (!rawChatId || !topicId || !text) return err('chatId, topicId, and text are required');

    const chatId = normalizeChatId(rawChatId);
    const id = generateId();

    // Write a chat message targeting the topic thread explicitly.
    // The Telegram adapter reads thread_id and sets message_thread_id on the API call.
    writeMessageOut({
      id,
      kind: 'chat',
      platform_id: `telegram:${chatId}`,
      channel_type: 'telegram',
      thread_id: `telegram:${chatId}:${topicId}`,
      content: JSON.stringify({ text }),
    });

    log(`send_to_topic: ${id} chat=${chatId} topic=${topicId}`);
    return ok(`Message sent to topic ${topicId}`);
  },
};

export const closeTelegramTopic: McpToolDefinition = {
  tool: {
    name: 'close_telegram_topic',
    description:
      'Close (archive) a Telegram forum topic. Closed topics are read-only. Fire-and-forget — returns immediately.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        chatId: {
          type: 'string',
          description: 'Telegram group chat ID (numeric, e.g. "-1001234567890").',
        },
        topicId: {
          type: 'number',
          description: 'The message_thread_id of the topic to close.',
        },
      },
      required: ['chatId', 'topicId'],
    },
  },
  async handler(args) {
    const rawChatId = args.chatId as string;
    const topicId = args.topicId as number;
    if (!rawChatId || !topicId) return err('chatId and topicId are required');

    const chatId = normalizeChatId(rawChatId);
    const id = generateId();

    writeMessageOut({
      id,
      kind: 'system',
      content: JSON.stringify({ action: 'close_telegram_topic', chatId, topicId }),
    });

    log(`close_telegram_topic: ${id} chat=${chatId} topic=${topicId}`);
    return ok(`Close request sent for topic ${topicId}`);
  },
};

export const deleteTelegramTopic: McpToolDefinition = {
  tool: {
    name: 'delete_telegram_topic',
    description:
      'Delete a Telegram forum topic and all its messages permanently. This cannot be undone. Fire-and-forget — returns immediately.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        chatId: {
          type: 'string',
          description: 'Telegram group chat ID (numeric, e.g. "-1001234567890").',
        },
        topicId: {
          type: 'number',
          description: 'The message_thread_id of the topic to delete.',
        },
      },
      required: ['chatId', 'topicId'],
    },
  },
  async handler(args) {
    const rawChatId = args.chatId as string;
    const topicId = args.topicId as number;
    if (!rawChatId || !topicId) return err('chatId and topicId are required');

    const chatId = normalizeChatId(rawChatId);
    const id = generateId();

    writeMessageOut({
      id,
      kind: 'system',
      content: JSON.stringify({ action: 'delete_telegram_topic', chatId, topicId }),
    });

    log(`delete_telegram_topic: ${id} chat=${chatId} topic=${topicId}`);
    return ok(`Delete request sent for topic ${topicId}`);
  },
};

registerTools([createTelegramTopic, sendToTopic, closeTelegramTopic, deleteTelegramTopic]);
