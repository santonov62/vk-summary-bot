import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { formatTime, parsePeriod } from './periods.js';

const validCursor = (cursor) => cursor && Number.isSafeInteger(cursor.cmid) && cursor.cmid > 0
  && Number.isSafeInteger(cursor.date) && cursor.date > 0;

export function summaryPeriod(periodArg, now, timezone, cursor) {
  if (periodArg?.trim() || !cursor) return parsePeriod(periodArg ?? '', now, timezone);
  return { from: cursor.date, to: now, title: `время после сводки ${formatTime(cursor.date, timezone)}` };
}

// Одна точка отсчёта на беседу. Записи в разных беседах сериализуются, чтобы не потерять обновления.
export class SummaryCursors {
  constructor(file) {
    this.file = file;
    this.chats = {};
    this.pending = Promise.resolve();
  }

  async load() {
    let text;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    const data = JSON.parse(text);
    if (data?.version !== 1 || !data.chats || Array.isArray(data.chats)
      || typeof data.chats !== 'object'
      || Object.values(data.chats).some((cursor) => !validCursor(cursor))) {
      throw new Error('Неверный формат файла точек отсчёта сводок');
    }
    this.chats = data.chats;
  }

  get(peerId) {
    return this.chats[peerId] ?? null;
  }

  save(peerId, cursor) {
    if (!validCursor(cursor)) throw new Error('Неверная точка отсчёта сводки');
    const write = async () => {
      const chats = { ...this.chats, [peerId]: cursor };
      const temp = `${this.file}.tmp`;
      await mkdir(dirname(this.file), { recursive: true });
      try {
        await writeFile(temp, JSON.stringify({ version: 1, chats }), { mode: 0o600 });
        await rename(temp, this.file);
      } catch (err) {
        await rm(temp, { force: true }).catch(() => {});
        throw err;
      }
      this.chats = chats;
    };
    const result = this.pending.then(write);
    this.pending = result.catch(() => {});
    return result;
  }
}
