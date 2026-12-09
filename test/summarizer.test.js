import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Summarizer, stripMarkdown, splitChunks, isOutage } from '../src/summarizer.js';

describe('stripMarkdown', () => {
  it('убирает заголовки и жирный текст', () => {
    assert.equal(stripMarkdown('## Темы\n**важно** и __тоже__'), 'Темы\nважно и тоже');
  });

  it('заменяет маркеры списка на «-»', () => {
    assert.equal(stripMarkdown('* один\n+ два\n- три'), '- один\n- два\n- три');
  });

  it('убирает блоки кода, инлайн-код и разделители', () => {
    assert.equal(stripMarkdown('```js\nconst a = 1;\n```\n`x`\n---\nконец'), 'const a = 1;\nx\n\nконец');
  });

  it('ссылки в markdown превращает в «текст (url)»', () => {
    assert.equal(stripMarkdown('[сайт](https://example.com)'), 'сайт (https://example.com)');
  });

  it('схлопывает пустые строки', () => {
    assert.equal(stripMarkdown('а\n\n\n\nб'), 'а\n\nб');
  });

  it('не трогает обычный текст и подчёркивания внутри слов', () => {
    assert.equal(stripMarkdown('snake_case_name 2*3'), 'snake_case_name 2*3');
  });
});

describe('splitChunks', () => {
  it('пустой ввод — нет частей', () => {
    assert.deepEqual(splitChunks([]), []);
  });

  it('небольшая переписка — одна часть', () => {
    assert.deepEqual(splitChunks(['a', 'b']), [['a', 'b']]);
  });

  it('длинная переписка делится, порядок сохраняется', () => {
    const lines = Array.from({ length: 5 }, (_, i) => `${i}`.padEnd(25_000, 'x'));
    const chunks = splitChunks(lines);
    assert.ok(chunks.length > 1);
    assert.deepEqual(chunks.flat(), lines);
  });

  it('одна огромная строка не теряется', () => {
    const huge = 'x'.repeat(100_000);
    assert.deepEqual(splitChunks([huge]), [[huge]]);
  });
});

describe('isOutage', () => {
  it('ошибка без статуса (сеть, таймаут) — сбой провайдера', () => {
    assert.ok(isOutage(new Error('fetch failed')));
  });

  it('401/402/403/408/429 и 5xx — сбой', () => {
    for (const status of [401, 402, 403, 408, 429, 500, 503]) {
      assert.ok(isOutage({ status }), String(status));
    }
  });

  it('400/404 — не сбой, если в теле нет признаков недоступности', () => {
    assert.ok(!isOutage({ status: 400, body: 'bad request' }));
    assert.ok(!isOutage({ status: 404 }));
  });

  it('400 с «quota»/«upstream» в теле — сбой', () => {
    assert.ok(isOutage({ status: 400, body: 'Quota exceeded' }));
    assert.ok(isOutage({ status: 400, body: 'upstream unavailable' }));
  });

  it('404 с отсутствующей или недоступной моделью — сбой', () => {
    for (const body of [
      '{"error":{"type":"model_not_found","message":"Model is not available. Use a model id from /v1/models."}}',
      'model_not_found',
      'Model is not available',
      'Model not available',
    ]) {
      assert.ok(isOutage({ status: 404, body }), body);
    }
    assert.ok(!isOutage({ status: 404, body: 'Endpoint not found' }));
  });
});

const provider = (title) => ({ title, baseUrl: 'http://x/', apiKey: 'k', model: 'm' });
const okResponse = (content, finish = 'stop') => ({
  choices: [{ message: { content }, finish_reason: finish }],
});

describe('Summarizer.parse', () => {
  const s = new Summarizer(provider('A'));

  it('убирает <think> и markdown', () => {
    const r = s.parse(okResponse('<think>рассуждаю\nдолго</think>**Итог**'));
    assert.deepEqual(r, { text: 'Итог', truncated: false });
  });

  it('отмечает обрыв по max_tokens', () => {
    assert.equal(s.parse(okResponse('текст', 'length')).truncated, true);
  });

  it('пустой ответ — пустая строка', () => {
    assert.deepEqual(s.parse({}), { text: '', truncated: false });
  });
});

describe('Summarizer.complete — переключение провайдеров', () => {
  const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status, body: '' });

  it('при сбое основного использует запасной и запоминает сбой', async () => {
    const s = new Summarizer(provider('A'), { fallback: provider('B'), retryMin: 10 });
    const calls = [];
    mock.method(s, 'request', async (p) => {
      calls.push(p.title);
      if (p.title === 'A') throw httpError(503);
      return { text: 'ok', truncated: false };
    });
    mock.method(console, 'error', () => {});

    assert.equal((await s.complete('q', 100, 'sys')).text, 'ok');
    assert.deepEqual(calls, ['A', 'B']);

    calls.length = 0;
    await s.complete('q', 100, 'sys');
    assert.deepEqual(calls, ['B'], 'основной пропускается, пока не прошло retryMin');
    mock.restoreAll();
  });

  it('при 404 model_not_found переключается на запасной и запоминает сбой', async () => {
    const s = new Summarizer(provider('A'), { fallback: provider('B'), retryMin: 10 });
    const calls = [];
    mock.method(s, 'fetch', async (p) => {
      calls.push(p.title);
      return p.title === 'A'
        ? new Response('{"error":{"type":"model_not_found","message":"Model is not available. Use a model id from /v1/models."}}', { status: 404 })
        : new Response(JSON.stringify(okResponse('резервный ответ')));
    });
    mock.method(console, 'error', () => {});
    try {
      assert.equal((await s.complete('q', 100, 'sys')).text, 'резервный ответ');
      assert.deepEqual(calls, ['A', 'B']);
      assert.ok(s.providers[0].downUntil > Date.now());

      calls.length = 0;
      await s.complete('q', 100, 'sys');
      assert.deepEqual(calls, ['B']);
    } finally {
      mock.restoreAll();
    }
  });

  it('ошибка не из-за доступности (400) пробрасывается без переключения', async () => {
    const s = new Summarizer(provider('A'), { fallback: provider('B') });
    const calls = [];
    mock.method(s, 'request', async (p) => {
      calls.push(p.title);
      throw httpError(400);
    });
    await assert.rejects(s.complete('q', 100, 'sys'), /HTTP 400/);
    assert.deepEqual(calls, ['A']);
    mock.restoreAll();
  });

  it('если сбоили все провайдеры — бросает последнюю ошибку', async () => {
    const s = new Summarizer(provider('A'), { fallback: provider('B') });
    mock.method(s, 'request', async (p) => {
      throw httpError(p.title === 'A' ? 500 : 502);
    });
    mock.method(console, 'error', () => {});
    await assert.rejects(s.complete('q', 100, 'sys'), /HTTP 502/);
    mock.restoreAll();
  });
});

describe('Summarizer — разбиение длинной переписки', () => {
  it('summarize: короткая переписка — один запрос', async () => {
    const s = new Summarizer(provider('A'));
    const chat = mock.method(s, 'chat', async () => 'итог');
    assert.equal(await s.summarize(['[10:00] Вася: привет'], 'сегодня'), 'итог');
    assert.equal(chat.mock.callCount(), 1);
    assert.match(chat.mock.calls[0].arguments[0], /Вася: привет/);
  });

  it('summarize: длинная переписка — по запросу на часть и один итоговый', async () => {
    const s = new Summarizer(provider('A'));
    const chat = mock.method(s, 'chat', async () => 'часть');
    const lines = Array.from({ length: 3 }, () => 'x'.repeat(40_000));
    await s.summarize(lines, 'неделя');
    const chunks = splitChunks(lines).length;
    assert.ok(chunks > 1);
    assert.equal(chat.mock.callCount(), chunks + 1);
  });

  it('askChat: части без ответа («НИЧЕГО») отбрасываются', async () => {
    const s = new Summarizer(provider('A'));
    const answers = ['НИЧЕГО', 'Вася обещал проектор'];
    mock.method(s, 'chat', async () => answers.shift());
    const lines = Array.from({ length: 2 }, () => 'x'.repeat(40_000));
    assert.equal(await s.askChat(lines, 'кто?', 'неделя'), 'Вася обещал проектор');
  });

  it('askChat: если нигде нет ответа — пустая строка', async () => {
    const s = new Summarizer(provider('A'));
    mock.method(s, 'chat', async () => 'Ничего не найдено');
    const lines = Array.from({ length: 2 }, () => 'x'.repeat(40_000));
    assert.equal(await s.askChat(lines, 'кто?', 'неделя'), '');
  });
});

describe('Summarizer.ask', () => {
  it('добавляет контекст и картинки в запрос', async () => {
    const s = new Summarizer(provider('A'));
    const complete = mock.method(s, 'complete', async () => ({ text: 'ok', truncated: false }));
    await s.ask('что это?', ['старое сообщение'], ['data:image/png;base64,AAA']);
    const [content] = complete.mock.calls[0].arguments;
    assert.equal(content[0].type, 'text');
    assert.match(content[0].text, /«старое сообщение»/);
    assert.match(content[0].text, /Вопрос: что это\?/);
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
  });

  it('без вопроса и с картинкой просит описать изображение', async () => {
    const s = new Summarizer(provider('A'));
    const complete = mock.method(s, 'complete', async () => ({ text: '', truncated: false }));
    await s.ask('', [], ['data:image/png;base64,AAA']);
    assert.match(complete.mock.calls[0].arguments[0][0].text, /Опиши, что на изображении/);
  });
});
