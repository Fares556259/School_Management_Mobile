import type { ChatMessage } from './components/HniaMessageBubble';
let current: { owner: string; messages: ChatMessage[]; conversationId?: string } | undefined;

/** Discard the previous administrator's in-memory history when accounts change. */
export function getAccountChatCache(owner: string) {
  if (!current || current.owner !== owner) current = { owner, messages: [] };
  return current;
}
export const chatStorageKeys = (owner: string) => ({
  messages: `@hnia_chat_messages_v4:${owner}`,
  conversation: `@hnia_chat_conv_id_v4:${owner}`,
});

export function chatSnapshot(cache: ReturnType<typeof getAccountChatCache>, messages: ChatMessage[], conversationId?: string): [string, string][] {
  const keys = chatStorageKeys(cache.owner);
  cache.messages = messages.slice(-50);
  cache.conversationId = conversationId;
  return [
    [keys.messages, JSON.stringify(messages.slice(-80))],
    [keys.conversation, conversationId || ''],
  ];
}

// History can fall back to the latest conversation when a thread was archived.
export function matchesSelectedThread(response: any, selectedId: string): boolean {
  return response?.success === true && response.conversationId === selectedId && Array.isArray(response.messages);
}
