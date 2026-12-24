const { selectHniaDraft, startHniaReply } = require('../hniaSend');

it('keeps unsent files and text out of card and suggestion requests', () => {
  expect(selectHniaDraft('Next page', 'private', 'image', 'voice')).toEqual({
    fromComposer: false, text: 'Next page', image: null, audio: null,
  });
  expect(selectHniaDraft(undefined, ' private ', 'image', null)).toEqual({
    fromComposer: true, text: 'private', image: 'image', audio: null,
  });
});

it('streams a refresh into its existing row without duplicating keys or discarding the widget', () => {
  const row = { id: 'report', widget: { type: 'report' }, content: 'old' };
  const next = startHniaReply([row], 'report', 'new');
  expect(next).toEqual([{ ...row, content: 'new', isStreaming: true }]);
  expect(startHniaReply(next, 'fresh', 'answer')).toHaveLength(2);
});

it('keeps typed text when adding a transcription and identifies the uploaded format', () => {
  const { appendVoiceTranscript, audioUploadType } = require('../hniaSend');
  expect(appendVoiceTranscript('Chrina pc', 'b 15 DT')).toBe('Chrina pc\nb 15 DT');
  expect(appendVoiceTranscript('', 'test')).toBe('test');
  expect(audioUploadType('voice.WAV')).toBe('audio/wav');
  expect(audioUploadType('memo', 'audio/ogg')).toBe('audio/ogg');
});
