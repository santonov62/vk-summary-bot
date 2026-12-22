import { parsePeriod } from './periods.js';

// Чистые функции для форматирования и разбора сообщений ВКонтакте.
// Вынесены из index.js, чтобы их можно было тестировать независимо.

export const BOT_MARK = '🤖';
export const VK_MAX_LEN = 4000;

export const COMMAND_RE = /^[/!](сводка|выжимка|summary|итоги)(?:\s+(.*))?$/is;
export const HELP_RE = /^[/!](помощь|help)$/i;
export const ASK_RE = /^[/!](ии|ai|вопрос|спроси)(?:\s+(.*))?$/is;
export const CHAT_RE = /^[/!](чат|chat)(?:\s+(.*))?$/is;
// Упоминание бота перед командой: «[club123|@bot] /сводка»
export const MENTION_RE = /^\[(?:club|public)\d+\|[^\]]*\][,\s]*/i;

export const ATTACH_NAMES = {
  photo: 'фото', video: 'видео', audio: 'аудио', doc: 'документ', link: 'ссылка',
  sticker: 'стикер', audio_message: 'голосовое сообщение', wall: 'запись со стены',
  poll: 'опрос', graffiti: 'граффити', gift: 'подарок', market: 'товар',
};

// Текст сообщения + пометки о вложениях, ответах и пересланных сообщениях
export function messageText(msg) {
  const parts = [];
  if (msg.text) parts.push(msg.text);
  for (const att of msg.attachments ?? []) {
    if (att.type === 'audio_message' && att.audio_message?.transcript) {
      parts.push(`[голосовое: ${att.audio_message.transcript}]`);
    } else if (att.type === 'link' && att.link?.url) {
      parts.push(`[ссылка: ${att.link.title ?? ''} ${att.link.url}]`);
    } else if (att.type === 'poll' && att.poll?.question) {
      parts.push(`[опрос: ${att.poll.question}]`);
    } else if (att.type === 'doc' && att.doc?.title) {
      parts.push(`[документ: ${att.doc.title}]`);
    } else {
      parts.push(`[${ATTACH_NAMES[att.type] ?? att.type}]`);
    }
  }
  if (msg.reply_message?.text) parts.push(`(в ответ на: «${msg.reply_message.text.slice(0, 200)}»)`);
  for (const fwd of msg.fwd_messages ?? []) {
    if (fwd.text) parts.push(`(переслано: «${fwd.text.slice(0, 500)}»)`);
  }
  if (msg.action) parts.push(`[служебное: ${msg.action.type}]`);
  return parts.join(' ');
}

export const stripMention = (text) => (text ?? '').trim().replace(MENTION_RE, '');

export function isServiceText(text) {
  const t = stripMention(text);
  return t.startsWith(BOT_MARK) || [COMMAND_RE, HELP_RE, ASK_RE, CHAT_RE].some((re) => re.test(t));
}

export function splitMessage(text) {
  const result = [];
  let rest = text;
  while (rest.length > VK_MAX_LEN) {
    let cut = rest.lastIndexOf('\n', VK_MAX_LEN);
    if (cut < VK_MAX_LEN / 2) cut = VK_MAX_LEN;
    result.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) result.push(rest);
  return result;
}

// Сколько символов из контекстных сообщений передавать модели
export const MAX_CONTEXT_CHARS = 30_000;

export function limitContext(texts) {
  const result = [];
  let left = MAX_CONTEXT_CHARS;
  for (const text of texts) {
    if (left <= 0) break;
    result.push(text.length > left ? `${text.slice(0, left)}…` : text);
    left -= text.length;
  }
  return result;
}

// «/чат неделя что решили?» — период в начале необязателен, по умолчанию последние N дней
export function parseChatQuestion(arg, now, tz, defaultDays = 14) {
  const [first, ...rest] = arg.split(/\s+/);
  const period = rest.length ? parsePeriod(first, now, tz) : null;
  if (period) return { period, question: rest.join(' ') };
  return { period: parsePeriod(`${defaultDays}д`, now, tz), question: arg };
}
