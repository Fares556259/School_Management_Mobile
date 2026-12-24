const { getAccountChatCache, chatStorageKeys } = require('../chatCache');
it('isolates cached messages and conversation IDs when administrators switch accounts', () => {
  const first = getAccountChatCache('admin-a');
  first.messages = [{ id: 'private', content: 'school-a data' }]; first.conversationId = 'conversation-a';
  expect(getAccountChatCache('admin-a')).toBe(first);
  const second = getAccountChatCache('admin-b');
  expect(second.messages).toEqual([]); expect(second.conversationId).toBeUndefined();
  expect(chatStorageKeys('admin-a').messages).not.toEqual(chatStorageKeys('admin-b').messages);
  expect(chatStorageKeys('admin-a').conversation).not.toEqual(chatStorageKeys('admin-b').conversation);
  expect(getAccountChatCache('admin-a').messages).toEqual([]);
});

const { chatSnapshot, matchesSelectedThread } = require('../chatCache');
it('writes empty history and its new ID together, replacing previous messages', () => {
  const cache = getAccountChatCache('empty-test');
  const keys = chatStorageKeys(cache.owner);
  chatSnapshot(cache, [{id: 'old-message'}], 'old');
  const saved = Object.fromEntries(chatSnapshot(cache, [], 'new'));
  expect(saved).toEqual({ [keys.messages]: '[]', [keys.conversation]: 'new' });
  expect(cache.messages).toEqual([]);
  expect(cache.conversationId).toBe('new');
});
it('rejects a fallback thread or incomplete response when switching explicitly', () => {
  const history = {success: true, conversationId: 'latest', messages: []};
  expect(matchesSelectedThread(history, 'archived')).toBe(false);
  expect(matchesSelectedThread({...history, messages: undefined}, 'latest')).toBe(false);
  expect(matchesSelectedThread(history, 'latest')).toBe(true);
});
