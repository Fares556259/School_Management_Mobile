import type { ChatMessage } from './components/HniaMessageBubble';

// Suggestions, retries and card actions have their own prompt. Only the
// composer send button should submit an unsent attachment or consume a draft.
export function selectHniaDraft<Image, Audio>(
  prompt: string | undefined, input: string, image: Image | null, audio: Audio | null
) {
  const fromComposer = prompt === undefined;
  return {
    fromComposer,
    text: (prompt ?? input).trim(),
    image: fromComposer ? image : null,
    audio: fromComposer ? audio : null,
  };
}

export function startHniaReply(messages: ChatMessage[], id: string, content: string): ChatMessage[] {
  if (messages.some(m => m.id === id)) {
    return messages.map(m => m.id === id ? { ...m, content, isStreaming: true } : m);
  }
  return [...messages, { id, role: 'assistant', content, isStreaming: true, createdAt: new Date().toISOString() }];
}
