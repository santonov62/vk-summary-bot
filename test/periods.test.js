import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsePeriod, formatTime } from '../src/periods.js';

const TZ = 'Europe/Moscow'; // UTC+3
const TZ_NY = 'America/New_York'; // UTC-5 зимой

// Фиксированный момент: 2024-11-27 15:30:00 по Москве = 12:30:00 UTC
// Unix: 1732710600
const NOW = 1732710600;

// Начало суток 2024-11-27 00:00 MSK = 2024-11-26 21:00 UTC = 1732654800
const TODAY_START = 1732654800;

describe('parsePeriod — ключевые слова', () => {
  it('пустая строка → сегодня', () => {
    const p = parsePeriod('', NOW, TZ);
    assert.equal(p.from, TODAY_START);
    assert.equal(p.to, NOW);
    assert.equal(p.title, 'сегодня');
  });

  it('сегодня', () => {
    const p = parsePeriod('сегодня', NOW, TZ);
    assert.equal(p.from, TODAY_START);
    assert.equal(p.to, NOW);
  });

  it('вчера — от начала вчера до начала сегодня', () => {
    const p = parsePeriod('вчера', NOW, TZ);
    assert.equal(p.to, TODAY_START);
    assert.equal(p.from, TODAY_START - 86400);
    assert.equal(p.title, 'вчера');
  });

  it('позавчера', () => {
    const p = parsePeriod('позавчера', NOW, TZ);
    assert.equal(p.to, TODAY_START - 86400);
    assert.equal(p.from, TODAY_START - 2 * 86400);
    assert.equal(p.title, 'позавчера');
  });

  it('неделя — 7 дней назад', () => {
    const p = parsePeriod('неделя', NOW, TZ);
    assert.equal(p.from, NOW - 7 * 86400);
    assert.equal(p.to, NOW);
    assert.equal(p.title, 'последние 7 дней');
  });

  it('week — алиас неделя', () => {
    const p = parsePeriod('week', NOW, TZ);
    assert.equal(p.from, NOW - 7 * 86400);
  });

  it('месяц — 30 дней назад', () => {
    const p = parsePeriod('месяц', NOW, TZ);
    assert.equal(p.from, NOW - 30 * 86400);
    assert.equal(p.to, NOW);
  });

  it('month — алиас месяц', () => {
    const p = parsePeriod('month', NOW, TZ);
    assert.equal(p.from, NOW - 30 * 86400);
  });
});

describe('parsePeriod — часы', () => {
  it('6ч', () => {
    const p = parsePeriod('6ч', NOW, TZ);
    assert.equal(p.from, NOW - 6 * 3600);
    assert.equal(p.to, NOW);
    assert.equal(p.title, 'последние 6 ч.');
  });

  it('1 час', () => {
    const p = parsePeriod('1 час', NOW, TZ);
    assert.equal(p.from, NOW - 3600);
  });

  it('24h — с латинским h', () => {
    const p = parsePeriod('24h', NOW, TZ);
    assert.equal(p.from, NOW - 24 * 3600);
  });
});

describe('parsePeriod — дни', () => {
  it('3д — включает сегодня', () => {
    const p = parsePeriod('3д', NOW, TZ);
    // dayStartAgo(2): начало 3 дней назад (включая сегодня)
    assert.equal(p.to, NOW);
    assert.ok(p.from < TODAY_START);
    assert.equal(p.title, 'последние 3 дн. (включая сегодня)');
  });

  it('1д → минимум 1 день', () => {
    const p = parsePeriod('1д', NOW, TZ);
    assert.equal(p.from, TODAY_START);
    assert.equal(p.to, NOW);
  });

  it('0д → минимум 1 день (Math.max(1,…))', () => {
    const p = parsePeriod('0д', NOW, TZ);
    assert.equal(p.from, TODAY_START);
  });
});

describe('parsePeriod — конкретные даты', () => {
  it('25.11 — один день', () => {
    // 2024-11-25 00:00 MSK = 2024-11-24 21:00 UTC = 1732482000
    const start25 = 1732482000;
    const p = parsePeriod('25.11', NOW, TZ);
    assert.equal(p.from, start25);
    assert.equal(p.to, start25 + 86400);
    assert.equal(p.title, '25.11');
  });

  it('27.11 — today, to ограничен NOW', () => {
    const p = parsePeriod('27.11', NOW, TZ);
    assert.equal(p.from, TODAY_START);
    assert.equal(p.to, NOW);
  });

  it('20.11-25.11 — диапазон', () => {
    const p = parsePeriod('20.11-25.11', NOW, TZ);
    // 20.11 00:00 MSK = 2024-11-19 21:00 UTC = 1732050000
    assert.equal(p.from, 1732050000);
    // to = начало 26.11 00:00 MSK = 2024-11-25 21:00 UTC = 1732568400
    assert.equal(p.to, 1732568400);
    assert.equal(p.title, '20.11 – 25.11');
  });

  it('разделитель — тире en dash', () => {
    const p = parsePeriod('20.11–25.11', NOW, TZ);
    assert.ok(p !== null);
    assert.equal(p.from, 1732050000);
  });

  it('с явным годом 25.11.2024', () => {
    const p = parsePeriod('25.11.2024', NOW, TZ);
    assert.ok(p !== null);
    assert.equal(p.from, 1732482000);
  });

  it('с двузначным годом 25.11.24', () => {
    const p = parsePeriod('25.11.24', NOW, TZ);
    assert.ok(p !== null);
    assert.equal(p.from, 1732482000);
  });
});

describe('parsePeriod — невалидный ввод', () => {
  it('несуществующая дата 31.11', () => {
    assert.equal(parsePeriod('31.11', NOW, TZ), null);
  });

  it('29.02 в не-високосный год (2023)', () => {
    // NOW в 2024 — высокосный, поэтому берём год вручную
    assert.equal(parsePeriod('29.02.2023', NOW, TZ), null);
  });

  it('произвольный текст', () => {
    assert.equal(parsePeriod('abc', NOW, TZ), null);
    assert.equal(parsePeriod('завтра', NOW, TZ), null);
    assert.equal(parsePeriod('вчерашний', NOW, TZ), null);
  });

  it('пустой диапазон дат без второй части', () => {
    assert.equal(parsePeriod('20.11-', NOW, TZ), null);
  });
});

describe('parsePeriod — часовые пояса', () => {
  it('граница суток учитывает смещение TZ_NY', () => {
    // 2024-11-27 00:30 EST = 2024-11-27 05:30 UTC = 1732685400
    const nowNY = 1732685400;
    const p = parsePeriod('сегодня', nowNY, TZ_NY);
    // начало 27.11 по NY: 2024-11-27 05:00 UTC = 1732683600
    assert.equal(p.from, 1732683600);
    assert.equal(p.to, nowNY);

    // за час до этого в NY ещё 26.11
    const before = parsePeriod('сегодня', nowNY - 3600, TZ_NY);
    assert.equal(before.from, 1732683600 - 86400);
  });

  it('today.start всегда < now', () => {
    const p = parsePeriod('сегодня', NOW, TZ);
    assert.ok(p.from <= NOW);
  });
});

describe('formatTime', () => {
  it('форматирует timestamp в дату и время по TZ', () => {
    // 2024-11-27 15:30 MSK
    const str = formatTime(NOW, TZ);
    assert.match(str, /27\.11/);
    assert.match(str, /15:30/);
  });

  it('учитывает смещение TZ', () => {
    // 12:30 UTC → 15:30 MSK (UTC+3), но 07:30 EST (UTC-5)
    const msk = formatTime(NOW, TZ);
    const ny = formatTime(NOW, TZ_NY);
    assert.notEqual(msk, ny);
    assert.match(ny, /07:30/);
  });
});
