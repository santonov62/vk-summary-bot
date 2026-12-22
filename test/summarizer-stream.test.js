import { describe, it, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Summarizer, cleanPartial } from '../src/summarizer.js';

const provider = (title) => ({ title, baseUrl: 'https://example.com', apiKey: 'k', model: 'm' });

// Ответ в формате SSE; breakAfter — оборвать соединение после всех кусков
function sse(deltas, breakAfter = false) {
  const encoder = new TextEncoder();
  const events = deltas.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  if (!breakAfter) events.push('data: [DONE]\n\n');
  return new Response(new ReadableStream({
    pull(controller) {
      if (events.length) controller.enqueue(encoder.encode(events.shift()));
      else if (breakAfter) controller.error(new Error('соединение разорвано'));
      else controller.close();
    },
  }));
}

async function collect(responses) {
  const s = new Summarizer(provider('A'), { fallback: provider('B') });
  mock.method(s, 'fetch', async (p) => responses[p.title]());
  mock.method(console, 'error', () => {});
  const result = [];
  for await (const text of s.summarizeStream(['строка'], 'сегодня')) result.push(text);
  return result;
}

describe('summarizeStream', () => {
  afterEach(() => mock.restoreAll());

  it('убирает разметку и рассуждения, разбитые между кусками', async () => {
    const texts = await collect({ A: () => sse(['<think>ду', 'маю</th', 'ink>## Те', 'мы\n**ва', 'жно**']) });
    assert.equal(texts.at(-1), 'Темы\nважно');
    assert.ok(texts.every((t) => !/думаю|ink>/.test(t)));
  });

  it('только рассуждения — пустой итог, даже если они не закончены', async () => {
    assert.equal((await collect({ A: () => sse(['<think>ду', 'маю']) })).at(-1), '');
    assert.equal((await collect({ A: () => sse(['<think>думаю</think>']) })).at(-1), '');
  });

  it('при обрыве посреди ответа запасной провайдер начинает текст заново', async () => {
    const texts = await collect({ A: () => sse(['обрывок'], true), B: () => sse(['новый ', 'ответ']) });
    assert.deepEqual(texts, ['обрывок', '', 'новый', 'новый ответ']);
  });

  it('обрыв и пустой ответ запасного — пустой итог', async () => {
    assert.equal((await collect({ A: () => sse(['обрывок'], true), B: () => sse([]) })).at(-1), '');
  });
});

describe('cleanPartial', () => {
  it('обычный текст не меняет', () => assert.equal(cleanPartial('просто текст'), 'просто текст'));
});
