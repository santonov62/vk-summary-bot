import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  startStatus, streamSummary, FLOOD_RETRY_DELAYS_MS, PROGRESS_INTERVAL_MS,
} from '../src/status.js';
import { FLOOD_CONTROL } from '../src/vk.js';
import { VK_MAX_LEN } from '../src/messages.js';

const vkError = (code) => Object.assign(new Error(`VK [${code}]`), { code });

// Поддельные ВК и часы: sleep не ждёт, а сдвигает время
function setup({ onEdit = () => {}, onStart = () => {} } = {}) {
  const calls = { start: 0, edits: [], sent: [], sleeps: [] };
  let time = 0;
  const vk = {
    async sendEditable() { calls.start++; onStart(); return 7; },
    async editMessage(peerId, cmid, text) { calls.edits.push(text); onEdit(text, calls.edits.length); },
    async sendMessage(peerId, text) { calls.sent.push(text); },
  };
  const deps = { now: () => time, sleep: async (ms) => { calls.sleeps.push(ms); time += ms; } };
  return { calls, tick: (ms) => { time += ms; }, start: () => startStatus(vk, 1, 'Думаю…', deps) };
}

describe('startStatus', () => {
  it('при постоянном флуд-контроле прекращает повторы и отдаёт ошибку', async () => {
    const { calls, start } = setup({ onStart: () => { throw vkError(FLOOD_CONTROL); } });
    await assert.rejects(start(), { code: FLOOD_CONTROL });
    assert.equal(calls.start, FLOOD_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(calls.sleeps, FLOOD_RETRY_DELAYS_MS);
  });

  it('итог доходит, если флуд-контроль снят до конца повторов', async () => {
    const { calls, start } = setup({ onEdit: (t, n) => { if (n === 1) throw vkError(FLOOD_CONTROL); } });
    await (await start()).finish('ответ');
    assert.equal(calls.edits.length, 2);
    assert.equal(calls.sent.length, 0);
  });

  it('если редактировать нельзя, отправляет итог новым сообщением', async () => {
    const { calls, start } = setup({ onEdit: () => { throw vkError(15); } });
    await (await start()).finish('ответ');
    assert.equal(calls.sent.length, 1);
  });

  it('progress обновляет сообщение не чаще интервала и обрезает длинный текст', async () => {
    const { calls, start, tick } = setup();
    const status = await start();
    await status.progress('1');
    await status.progress('2');
    tick(PROGRESS_INTERVAL_MS);
    await status.progress('а'.repeat(VK_MAX_LEN * 2));
    assert.equal(calls.edits.length, 2);
    assert.ok(calls.edits[1].length < VK_MAX_LEN + 10);
  });

  it('progress после флуд-контроля не повторяется, а итог приходит', async () => {
    const { calls, start, tick } = setup({ onEdit: (t, n) => { if (n === 1) throw vkError(FLOOD_CONTROL); } });
    const status = await start();
    await status.progress('1');
    tick(PROGRESS_INTERVAL_MS);
    await status.progress('2');
    assert.equal(calls.edits.length, 1);
    assert.deepEqual(calls.sleeps, []);
    await status.finish('итог');
    assert.match(calls.edits.at(-1), /итог$/);
  });
});

describe('streamSummary', () => {
  it('после смены провайдера обрывок первого ответа не попадает в итог', async () => {
    const { calls, start } = setup();
    assert.equal(await streamSummary(await start(), '', ['обрывок', '', 'новый ответ']), 'новый ответ');
    assert.doesNotMatch(calls.edits.at(-1), /обрывок/);
  });

  it('много кусков подряд — одно промежуточное обновление и полный итог', async () => {
    const { calls, start } = setup();
    const summary = await streamSummary(await start(), 'Сводка: ', Array.from({ length: 200 }, (_, i) => 'а'.repeat(i + 1)));
    assert.equal(summary, 'а'.repeat(200));
    assert.equal(calls.edits.length, 2);
    assert.ok(calls.edits[1].endsWith(`Сводка: ${summary}`));
  });

  for (const [name, chunks] of [['нет кусков', []], ['только пробелы', [' ', '\n']]]) {
    it(`пустой ответ (${name}) — сообщает об этом и возвращает пустую строку`, async () => {
      const { calls, start } = setup();
      assert.equal(await streamSummary(await start(), '', chunks), '');
      assert.match(calls.edits.at(-1), /Модель вернула пустой ответ/);
    });
  }
});
