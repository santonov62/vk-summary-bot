import { FLOOD_CONTROL } from './vk.js';
import { BOT_MARK, VK_MAX_LEN, splitMessage } from './messages.js';

// Пауза между частями длинного ответа, чтобы не попасть под флуд-контроль
export const SEND_DELAY_MS = 1500;
// Пока ответ пишется, сообщение обновляется не чаще этого интервала
export const PROGRESS_INTERVAL_MS = 3000;
// Паузы перед повторами при флуд-контроле. Повторы продлевают ограничение, поэтому их мало
export const FLOOD_RETRY_DELAYS_MS = [2000, 5000, 15_000];

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Сообщение «Думаю…», которое потом заменяется ответом. Если отредактировать его не удалось,
 * ответ приходит новым сообщением. При флуд-контроле отправка повторяется несколько раз,
 * затем ошибка пробрасывается.
 */
export async function startStatus(vk, peerId, text = 'Думаю…', { sleep = defaultSleep, now = Date.now } = {}) {
  const mark = (newText) => `${BOT_MARK} ${newText}`;

  const retryOnFlood = async (send) => {
    for (const delay of FLOOD_RETRY_DELAYS_MS) {
      try {
        return await send();
      } catch (err) {
        if (err.code !== FLOOD_CONTROL) throw err;
        await sleep(delay);
      }
    }
    return send();
  };

  let cmid = null;
  try {
    cmid = await retryOnFlood(() => vk.sendEditable(peerId, mark(text)));
  } catch (err) {
    if (err.code === FLOOD_CONTROL) throw err;
    console.error('Не удалось отправить сообщение «Думаю…»:', err.message);
  }

  const send = (newText) => retryOnFlood(() => vk.sendMessage(peerId, mark(newText)));

  const update = async (newText) => {
    if (cmid) {
      try {
        await retryOnFlood(() => vk.editMessage(peerId, cmid, mark(newText)));
        return;
      } catch (err) {
        if (err.code === FLOOD_CONTROL) throw err;
        console.error('Не удалось отредактировать сообщение бота:', err.message);
        cmid = null;
      }
    }
    await send(newText);
  };

  let progressEnabled = true;
  let lastProgressAt = -Infinity;

  return {
    update,
    // Промежуточный текст: его можно пропустить, поэтому без повторов и без новых сообщений.
    // После первой ошибки промежуточные обновления прекращаются, итог всё равно отправит finish.
    async progress(newText) {
      if (!cmid || !progressEnabled || now() - lastProgressAt < PROGRESS_INTERVAL_MS) return;
      const shown = newText.length > VK_MAX_LEN ? `${newText.slice(0, VK_MAX_LEN - 1)}…` : newText;
      try {
        await vk.editMessage(peerId, cmid, mark(shown));
      } catch (err) {
        progressEnabled = false;
        console.error('Промежуточные обновления сообщения остановлены:', err.message);
      }
      lastProgressAt = now();
    },
    // Первая часть ответа заменяет «Думаю…», остальные приходят отдельными сообщениями
    async finish(fullText) {
      const parts = splitMessage(fullText);
      await update(parts[0]);
      for (const part of parts.slice(1)) {
        await sleep(SEND_DELAY_MS);
        await send(part);
      }
    },
  };
}

/**
 * Показывает сводку по мере получения и отправляет итог.
 * snapshots — весь текст сводки на текущий момент, последнее значение — итог.
 * Возвращает текст сводки; пустая строка — модель ничего не ответила.
 */
export async function streamSummary(status, header, snapshots) {
  let summary = '';
  for await (const text of snapshots) {
    summary = text.trim();
    if (summary) await status.progress(header + summary);
  }
  await status.finish(header + (summary || 'Модель вернула пустой ответ.'));
  return summary;
}
