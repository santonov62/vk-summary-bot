import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VK_MAX_LEN, MAX_CONTEXT_CHARS, splitMessage, limitContext, parseChatQuestion } from '../src/messages.js';

const TZ = 'Europe/Moscow';
const NOW = 1732710600; // 2024-11-27 15:30 MSK

describe('splitMessage', () => {
  it('короткий текст — одна часть', () => {
    assert.deepEqual(splitMessage('привет'), ['привет']);
  });

  it('пустой текст — ни одной части', () => {
    assert.deepEqual(splitMessage(''), []);
  });

  it('режет по переводу строки, если он во второй половине лимита', () => {
    const line = 'а'.repeat(1000);
    const text = Array(6).fill(line).join('\n'); // 6005 символов
    const parts = splitMessage(text);
    assert.equal(parts.length, 2);
    assert.ok(parts.every((p) => p.length <= VK_MAX_LEN));
    assert.equal(parts.join('\n'), text);
  });

  it('без переводов строки режет жёстко по лимиту', () => {
    const parts = splitMessage('x'.repeat(VK_MAX_LEN * 2 + 10));
    assert.deepEqual(parts.map((p) => p.length), [VK_MAX_LEN, VK_MAX_LEN, 10]);
  });
});

describe('limitContext', () => {
  it('короткие тексты не меняются', () => {
    assert.deepEqual(limitContext(['а', 'б']), ['а', 'б']);
  });

  it('обрезает превышающий лимит текст и отбрасывает остальные', () => {
    const big = 'я'.repeat(MAX_CONTEXT_CHARS + 100);
    const out = limitContext([big, 'лишнее']);
    assert.equal(out.length, 1);
    assert.equal(out[0], `${'я'.repeat(MAX_CONTEXT_CHARS)}…`);
  });

  it('суммарный лимит делится между текстами', () => {
    const half = 'я'.repeat(MAX_CONTEXT_CHARS / 2);
    const out = limitContext([half, half, 'не влезет']);
    assert.deepEqual(out, [half, half]);
  });
});

describe('parseChatQuestion', () => {
  it('период в начале и вопрос', () => {
    const { period, question } = parseChatQuestion('вчера что решили?', NOW, TZ);
    assert.equal(period.title, 'вчера');
    assert.equal(question, 'что решили?');
  });

  it('без периода — последние 14 дней, вопрос целиком', () => {
    const { period, question } = parseChatQuestion('кто обещал взять проектор?', NOW, TZ);
    assert.equal(period.title, 'последние 14 дн. (включая сегодня)');
    assert.equal(question, 'кто обещал взять проектор?');
  });

  it('одно слово не считается периодом, даже если это «вчера»', () => {
    const { period, question } = parseChatQuestion('вчера', NOW, TZ);
    assert.equal(period.title, 'последние 14 дн. (включая сегодня)');
    assert.equal(question, 'вчера');
  });

  it('период в формате «3д»', () => {
    const { period, question } = parseChatQuestion('3д ссылка на магазин', NOW, TZ);
    assert.equal(period.title, 'последние 3 дн. (включая сегодня)');
    assert.equal(question, 'ссылка на магазин');
  });
});
