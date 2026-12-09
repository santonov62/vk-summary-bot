import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SummaryCursors, summaryPeriod } from '../src/summary-cursors.js';
import { VkApi } from '../src/vk.js';

describe('точки отсчёта сводок', () => {
  it('первый вызов за сегодня, следующий — после точки, явный период её не учитывает', () => {
    const now = 1732710600;
    const tz = 'Europe/Moscow';
    const cursor = { cmid: 42, date: now - 1000 };
    assert.equal(summaryPeriod('', now, tz, null).title, 'сегодня');
    assert.equal(summaryPeriod('', now, tz, cursor).from, cursor.date);
    assert.equal(summaryPeriod('', now, tz, cursor).to, now);
    assert.equal(summaryPeriod('вчера', now, tz, cursor).title, 'вчера');
  });

  it('сохраняются отдельно для бесед и переживают перезапуск', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vk-summary-'));
    try {
      const file = join(dir, 'cursors.json');
      const cursors = new SummaryCursors(file);
      await cursors.load();
      assert.equal(cursors.get(1), null);
      await Promise.all([
        cursors.save(1, { cmid: 42, date: 1000 }),
        cursors.save(2, { cmid: 17, date: 2000 }),
      ]);
      const restarted = new SummaryCursors(file);
      await restarted.load();
      assert.deepEqual(restarted.get(1), { cmid: 42, date: 1000 });
      assert.deepEqual(restarted.get(2), { cmid: 17, date: 2000 });
      assert.equal((await readFile(file, 'utf8')).includes('"version":1'), true);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('ошибка чтения повреждённого файла не превращается в «первый вызов»', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vk-summary-'));
    try {
      const file = join(dir, 'cursors.json');
      await writeFile(file, '{broken');
      await assert.rejects(new SummaryCursors(file).load());
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

describe('история после последней сводки', () => {
  it('не запрашивает сообщения старее cmid предыдущей команды', async () => {
    const vk = new VkApi('test');
    const batches = [];
    vk.call = async (_method, params) => {
      const ids = params.conversation_message_ids.split(',').map(Number);
      batches.push(ids);
      return {
        items: ids.map((cmid) => ({ conversation_message_id: cmid, date: 1000 + cmid })),
      };
    };
    const { items, truncated } = await vk.getHistorySince(1, 260, 1000, 1300, 300, 150);
    assert.equal(items.length, 109);
    assert.equal(items[0].conversation_message_id, 151);
    assert.equal(items.at(-1).conversation_message_id, 259);
    assert.equal(Math.min(...batches.flat()), 151);
    assert.equal(truncated, false);
  });

  it('обрезка истории помечается, чтобы точку отсчёта не сдвигать', async () => {
    const vk = new VkApi('test');
    vk.call = async (_method, params) => ({
      items: params.conversation_message_ids.split(',').map(Number)
        .map((cmid) => ({ conversation_message_id: cmid, date: 1000 + cmid })),
    });
    const result = await vk.getHistorySince(1, 260, 1000, 1300, 10, 150);
    assert.equal(result.truncated, true);
    assert.equal(result.items.length, 10);
  });
});
