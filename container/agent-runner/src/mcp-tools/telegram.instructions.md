# Telegram Forum Topics

You can create and manage Telegram forum topics in groups where the bot is an admin.

## Prerequisites

- The bot must be an **admin** in the Telegram group.
- The group must have **Topics** (forum mode) enabled.
- You need the group's **numeric chat ID** (a negative number like `-1001234567890`).
  - If the user hasn't told you the group chat ID, ask them for it.
  - Group chat IDs always start with `-100` for supergroups.

## Workflow: Starting a new task

1. Call `create_telegram_topic` with the group's `chatId` and a descriptive `name` (the task title).
   - It returns `{ topicId, chatId, name }`.
2. Call `send_to_topic` to post the task description into the new topic thread.
3. For subsequent messages about that task, use `send_to_topic` with the same `chatId` and `topicId`.

## Workflow: Closing a completed task

When the user says the task is done:
1. Call `close_telegram_topic` to archive the topic (read-only). Or:
2. Call `delete_telegram_topic` to permanently delete the topic and all its messages.
   - Prefer `close` unless the user explicitly asks to delete.

## Tool reference

| Tool | When to use |
|------|-------------|
| `create_telegram_topic` | Start of a new task — creates the thread |
| `send_to_topic` | Post updates or messages into an existing topic |
| `close_telegram_topic` | Task done — archive the topic |
| `delete_telegram_topic` | Task done AND user wants to clean up permanently |

## Notes

- `create_telegram_topic` is blocking — it waits for confirmation from the host (up to 30s).
- `send_to_topic` and `close/delete` are fire-and-forget — they return immediately.
- Store `topicId` and `chatId` in your working memory for the duration of a task so you can route follow-up messages correctly.
- If `create_telegram_topic` returns an error like "Bad Request: the forum is closed", the group does not have Topics enabled.
