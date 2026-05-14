/**
 * In-memory buffer for Jarvis replies to host-channel messages.
 *
 * When `delivery.ts` processes an outbound message with `channel_type=host`,
 * it calls `bufferHostReply` instead of routing through a messaging group.
 * The host process reads and clears replies via `popHostReplies` using the
 * `sessions-get-host-replies` ncl command.
 *
 * Ephemeral by design — no DB row, resets on process restart. This is
 * correct for the host-channel use case: the host process writes the
 * message and reads the reply in the same process lifetime.
 */

const buffer = new Map<string, string[]>();

export function bufferHostReply(sessionId: string, text: string): void {
  if (!buffer.has(sessionId)) buffer.set(sessionId, []);
  buffer.get(sessionId)!.push(text);
}

export function popHostReplies(sessionId: string): string[] {
  const replies = buffer.get(sessionId) ?? [];
  buffer.delete(sessionId);
  return replies;
}

export function clearHostReplies(sessionId: string): void {
  buffer.delete(sessionId);
}
