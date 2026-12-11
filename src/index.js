import { config } from './config.js';
import { VkApi, FLOOD_CONTROL, FLOOD_HINT, NO_CHAT_ACCESS, downloadImage } from './vk.js';
import { Summarizer } from './summarizer.js';
import { SummaryCursors, summaryPeriod } from './summary-cursors.js';
import { parsePeriod, formatTime, PERIODS_HELP } from './periods.js';
import {
  BOT_MARK, VK_MAX_LEN, COMMAND_RE, HELP_RE, ASK_RE, CHAT_RE,
  messageText, stripMention, isServiceText, splitMessage, limitContext, parseChatQuestion,
} from './messages.js';

const vk = new VkApi(config.vkToken);
const summarizer = new Summarizer(config.llm, { fallback: config.llmFallback, retryMin: config.llmRetryMin });
const summaryCursors = new SummaryCursors(config.summaryStateFile);

// Сколько фото из сообщения отправлять модели за один вопрос
const MAX_IMAGES = 4;
// Пауза между частями длинной сводки, чтобы не попасть под флуд-контроль
const SEND_DELAY_MS = 1500;
// После флуд-контроля команды игнорируются это время: любые запросы продлевают ограничение
const FLOOD_PAUSE_MS = 30 * 60_000;
const busyChats = new Set();
let floodPausedUntil = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function handleFlood(err) {
  if (err?.code !== FLOOD_CONTROL) return false;
  floodPausedUntil = Date.now() + FLOOD_PAUSE_MS;
  console.error(`${FLOOD_HINT}\nКоманды не обрабатываются ${FLOOD_PAUSE_MS / 60_000} мин.`);
  return true;
}

const HELP_TEXT = `${BOT_MARK} Команды:

/сводка [период] — без периода: с последней успешной сводки (первый раз — за сегодня)
Периоды: ${PERIODS_HELP}
Примеры: /сводка, /сводка вчера, /сводка 3д, /сводка 20.11-25.11

/ии вопрос — задать любой вопрос ИИ
Пример: /ии как сварить борщ
Если отправить /ии ответом на сообщение или переслать сообщения вместе с /ии, вопрос будет про них (например, «/ии переведи»).
ИИ понимает картинки: прикрепите фото к /ии или ответьте /ии на сообщение с фото.

/чат [период] вопрос — вопрос по переписке этого чата (по умолчанию за последние 14 дней)
Примеры: /чат кто обещал взять проектор?, /чат найди ссылку на магазин, /чат месяц что решили по поездке?`;

function authorName(id, profiles, groups) {
  if (id > 0) return profiles.get(id) ?? `id${id}`;
  return groups.get(-id) ?? `club${-id}`;
}

const reply = (peerId, text) => vk.sendMessage(peerId, `${BOT_MARK} ${text}`);

/**
 * Сообщение «Думаю…», которое потом заменяется ответом. Если отправить или отредактировать его
 * не удалось (кроме флуд-контроля), ответ просто приходит новым сообщением.
 */
async function startStatus(peerId, text = 'Думаю…') {
  let cmid = null;
  try {
    cmid = await vk.sendEditable(peerId, `${BOT_MARK} ${text}`);
  } catch (err) {
    if (err.code === FLOOD_CONTROL) throw err;
    console.error('Не удалось отправить сообщение «Думаю…»:', err.message);
  }

  const edit = async (newText) => {
    if (cmid) {
      try {
        await vk.editMessage(peerId, cmid, `${BOT_MARK} ${newText}`);
        return;
      } catch (err) {
        if (err.code === FLOOD_CONTROL) throw err;
        console.error('Не удалось отредактировать сообщение бота:', err.message);
        cmid = null;
      }
    }
    await reply(peerId, newText);
  };

  return {
    update: edit,
    // Первая часть ответа заменяет «Думаю…», остальные приходят отдельными сообщениями
    async finish(fullText) {
      const parts = splitMessage(fullText);
      await edit(parts[0]);
      for (const part of parts.slice(1)) {
        await sleep(SEND_DELAY_MS);
        await reply(peerId, part);
      }
    },
  };
}

const NO_ACCESS_TEXT = 'Нет доступа к переписке. Сделайте сообщество администратором беседы и повторите команду.';

// Переписка за период в виде строк «[время] Автор: текст», без команд и ответов бота
async function loadLines(peerId, commandCmid, period, afterCmid = 0) {
  const { items, profiles, groups, truncated } = await vk.getHistorySince(
    peerId, commandCmid, period.from, period.to, config.maxMessages, afterCmid,
  );
  const lines = items
    .filter((msg) => !isServiceText(msg.text))
    .map((msg) => ({ msg, text: messageText(msg) }))
    .filter(({ text }) => text)
    .map(({ msg, text }) =>
      `[${formatTime(msg.date, config.timezone)}] ${authorName(msg.from_id, profiles, groups)}: ${text}`);
  return { lines, truncated };
}

async function handleSummary(peerId, periodArg, commandDate, commandCmid) {
  const automatic = !periodArg?.trim();
  const cursor = automatic ? summaryCursors.get(peerId) : null;
  const period = summaryPeriod(periodArg, commandDate, config.timezone, cursor);
  if (!period) {
    await reply(peerId, `Не понял период «${periodArg}». Доступно: ${PERIODS_HELP}`);
    return;
  }
  if (busyChats.has(peerId)) {
    await reply(peerId, 'Уже готовлю сводку, подождите немного.');
    return;
  }

  busyChats.add(peerId);
  let status;
  try {
    status = await startStatus(peerId, `Читаю переписку за ${period.title}…`);
    const { lines, truncated } = await loadLines(peerId, commandCmid, period, cursor?.cmid ?? 0);
    if (!lines.length) {
      await status.update(`За период «${period.title}» сообщений не найдено.`);
      return;
    }

    await status.update(`Готовлю сводку за ${period.title} (${lines.length} сообщ.)…`);
    const note = truncated
      ? `\n(учтены только последние ${config.maxMessages} сообщений; точка отсчёта не изменена — уточните период или увеличьте MAX_MESSAGES)` : '';
    const header = `Сводка за ${period.title} (${lines.length} сообщ.)${note}:\n\n`;
    let summary = '';
    let firstChunk = true;
    for await (const chunk of summarizer.summarizeStream(lines, period.title, (c) => {})) {
      summary += chunk;
      // Первая часть заменяет «Думаю…», остальные дозаписываются через editMessage
      if (firstChunk) {
        await status.update(header + summary);
        firstChunk = false;
      } else {
        await status.update(header + summary);
      }
    }
    if (!summary) summary = 'Модель вернула пустой ответ.';
    await status.finish(header + summary);
    // Не сдвигаем точку, если история обрезана или модель не дала сводку.
    if (automatic && !truncated && summary) {
      try {
        await summaryCursors.save(peerId, { cmid: commandCmid, date: commandDate });
      } catch (err) {
        console.error('Не удалось сохранить точку отсчёта сводки:', err);
        await reply(peerId, 'Не удалось сохранить точку отсчёта: следующая /сводка может повторить уже учтённые сообщения.');
      }
    }
  } catch (err) {
    // При флуд-контроле отправить сообщение об ошибке всё равно не получится
    if (handleFlood(err)) return;
    console.error('Ошибка при создании сводки:', err);
    const text = err.code === NO_CHAT_ACCESS ? NO_ACCESS_TEXT : 'Не удалось сделать сводку, подробности в логе бота.';
    await (status ? status.update(text) : reply(peerId, text)).catch(handleFlood);
  } finally {
    busyChats.delete(peerId);
  }
}

async function handleChatQuestion(peerId, arg, commandDate, commandCmid) {
  if (!arg) {
    await reply(peerId, 'Напишите вопрос по переписке, например: /чат кто обещал взять проектор?');
    return;
  }
  if (busyChats.has(peerId)) {
    await reply(peerId, 'Уже работаю с перепиской этого чата, подождите немного.');
    return;
  }
  const { period, question } = parseChatQuestion(arg, commandDate, config.timezone);

  busyChats.add(peerId);
  let status;
  try {
    status = await startStatus(peerId, `Ищу в переписке за ${period.title}…`);
    const { lines, truncated } = await loadLines(peerId, commandCmid, period);
    if (!lines.length) {
      await status.update(`За период «${period.title}» сообщений не найдено.`);
      return;
    }
    const answer = await summarizer.askChat(lines, question, period.title);
    const note = truncated ? ` (учтены только последние ${config.maxMessages} сообщений)` : '';
    const text = answer || `В переписке за ${period.title} ничего не нашлось.`;
    await status.finish(`${text}\n\n(искал за ${period.title}, ${lines.length} сообщ.${note})`);
  } catch (err) {
    if (handleFlood(err)) return;
    console.error('Ошибка при ответе по переписке:', err);
    const text = err.code === NO_CHAT_ACCESS ? NO_ACCESS_TEXT : 'Не удалось получить ответ, подробности в логе бота.';
    await (status ? status.update(text) : reply(peerId, text)).catch(handleFlood);
  } finally {
    busyChats.delete(peerId);
  }
}

async function handleAsk(peerId, question, contextTexts, photos) {
  if (!question && !photos.length && !contextTexts.length) {
    await reply(peerId, 'Напишите вопрос после команды или прикрепите фото, например: /ии как сварить борщ');
    return;
  }
  let status;
  try {
    status = await startStatus(peerId, photos.length ? 'Смотрю на картинку и думаю…' : 'Думаю…');
    const images = await Promise.all(photos.slice(0, MAX_IMAGES).map(downloadImage));
    const { text, truncated } = await summarizer.ask(
      question, limitContext(contextTexts), images, config.askMaxTokens,
    );
    if (truncated) console.log('  ответ модели обрезан на пределе ASK_MAX_TOKENS');
    let answer = text || 'Модель вернула пустой ответ.';
    if (truncated) {
      // Модель может потратить весь предел на скрытые рассуждения и не успеть написать ответ
      answer = text
        ? `${text}\n\n(ответ обрезан — слишком длинный. Уточните или сузьте вопрос)`
        : 'Ответ получился слишком длинным и не уместился. Уточните или сузьте вопрос.';
    }
    await status.finish(answer);
  } catch (err) {
    if (handleFlood(err)) return;
    console.error('Ошибка при ответе на вопрос:', err);
    const text = 'Не удалось получить ответ, подробности в логе бота.';
    await (status ? status.update(text) : reply(peerId, text)).catch(handleFlood);
  }
}

// Ограничение частоты команд в одном чате, чтобы не тратить лимиты ИИ и не словить флуд-контроль ВК.
// Для сводок и вопросов паузы отдельные.
const lastCommandAt = { summary: new Map(), ask: new Map() };

function cooldownLeft(kind, peerId, fromId, now) {
  const seconds = kind === 'ask' ? config.askCooldownSec : config.cooldownSec;
  if (config.adminIds.includes(fromId) || !seconds) return 0;
  const last = lastCommandAt[kind].get(peerId) ?? 0;
  if (now - last < seconds) return seconds - (now - last);
  lastCommandAt[kind].set(peerId, now);
  return 0;
}

async function onMessage({ peerId, cmid, date, text, fromId, contextTexts, photos }) {
  const command = stripMention(text);
  if (command.startsWith(BOT_MARK)) return;

  const isHelp = HELP_RE.test(command);
  const ask = command.match(ASK_RE);
  const chat = command.match(CHAT_RE);
  const match = command.match(COMMAND_RE);
  if (!isHelp && !ask && !chat && !match) return;

  console.log(`Команда в чате ${peerId} от id${fromId}: ${command}`);
  if (Date.now() < floodPausedUntil) {
    const minutes = Math.ceil((floodPausedUntil - Date.now()) / 60_000);
    console.log(`  пропущена: пауза после флуд-контроля ВК, осталось ~${minutes} мин.`);
    return;
  }
  // Справка дешёвая, пауза действует только на сводки и вопросы.
  // Вопрос по переписке читает историю так же, как сводка, поэтому у них общая пауза.
  const left = isHelp ? 0 : cooldownLeft(ask ? 'ask' : 'summary', peerId, fromId, date);
  if (left) {
    console.log(`  пропущена: слишком частые команды, повтор возможен через ${left} c`);
    return;
  }

  try {
    if (isHelp) await vk.sendMessage(peerId, HELP_TEXT);
    else if (ask) await handleAsk(peerId, (ask[2] ?? '').trim(), contextTexts, photos);
    else if (chat) await handleChatQuestion(peerId, (chat[2] ?? '').trim(), date, cmid);
    else await handleSummary(peerId, match[2], date, cmid);
  } catch (err) {
    if (!handleFlood(err)) throw err;
  }
}

let group;
try {
  await summaryCursors.load();
  group = await vk.getGroup();
} catch (err) {
  console.error(`Не удалось запустить бота: ${err.message}`);
  process.exit(1);
}
console.log(`Бот запущен от имени сообщества «${group.name}» (club${group.id}). ИИ: ${config.llm.title}, ${config.llm.model}`
  + (config.llmFallback ? `; запасной: ${config.llmFallback.title}, ${config.llmFallback.model}` : ''));
await vk.listenMessages(group.id, onMessage);
