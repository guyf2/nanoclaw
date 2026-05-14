/**
 * Ack module — immediate AI-generated acknowledgment.
 *
 * Fires a quick Anthropic Haiku call as soon as a user message is received,
 * before the container processes it. The generated 1-sentence rephrasing is
 * delivered immediately via the delivery adapter so users get instant feedback
 * that their message was understood.
 *
 * Gated on ACK_ENABLED and ANTHROPIC_API_KEY in the .env file. When either
 * is absent the module is a complete no-op — existing routing is unchanged.
 */
import { getDeliveryAdapter } from '../../delivery.js';
import { readEnvFile } from '../../env.js';
import { log } from '../../log.js';

const ACK_MODEL = 'claude-haiku-4-5-20251001';
const ACK_SYSTEM_PROMPT =
  'You are an assistant. The user sent you a message. Reply with exactly one short sentence ' +
  '(max 15 words) acknowledging what they asked for. No emojis. Respond in the same language ' +
  "as the user's message.";
const MAX_MESSAGE_CHARS = 500;
const MAX_TOKENS = 60;
const TIMEOUT_MS = 8000;

let enabled = false;
let apiKey: string | undefined;

/**
 * Read ACK_ENABLED and ANTHROPIC_API_KEY from .env and arm the module.
 * Must be called before sendAck — router.ts calls this via modules/index.ts
 * at startup. Safe to call multiple times (idempotent re-arm).
 */
export function initAck(): void {
  const env = readEnvFile(['ACK_ENABLED', 'ANTHROPIC_API_KEY']);
  const ackEnabled = env['ACK_ENABLED'];
  apiKey = env['ANTHROPIC_API_KEY'];
  enabled = Boolean(ackEnabled && ackEnabled.toLowerCase() !== 'false' && apiKey);
}

/**
 * Generate and deliver a one-sentence acknowledgment for the given message.
 * Fire-and-forget safe — never throws. All errors are logged and swallowed.
 *
 * @param channelType  Channel type (telegram, discord, whatsapp, …)
 * @param platformId   Platform-level identity (e.g. Telegram chat id)
 * @param threadId     Thread id within the platform, or null
 * @param messageText  Raw text of the user's message
 */
export async function sendAck(
  channelType: string,
  platformId: string,
  threadId: string | null,
  messageText: string,
): Promise<void> {
  if (!enabled || !apiKey) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const truncated = messageText.slice(0, MAX_MESSAGE_CHARS);

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: ACK_MODEL,
        max_tokens: MAX_TOKENS,
        system: ACK_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: truncated }],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      log.error('Ack API request failed', { status: response.status, body: errBody });
      return;
    }

    const data = (await response.json()) as {
      content: Array<{ type: string; text: string }>;
    };

    const textBlock = data.content?.find((b) => b.type === 'text');
    const ackText = textBlock?.text?.trim();
    if (!ackText) {
      log.error('Ack API returned no text content', { data });
      return;
    }

    const adapter = getDeliveryAdapter();
    if (!adapter) {
      log.error('Ack: delivery adapter not ready');
      return;
    }

    await adapter.deliver(channelType, platformId, threadId, 'chat', JSON.stringify({ text: ackText }));
  } catch (err) {
    log.error('Ack failed', { err });
  } finally {
    clearTimeout(timer);
  }
}

// Self-init at module load — modules/index.ts imports this file for side effects.
initAck();
