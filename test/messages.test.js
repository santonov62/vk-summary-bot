import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_MARK, COMMAND_RE, HELP_RE, ASK_RE, CHAT_RE,
  messageText, stripMention, isServiceText,
} from '../src/messages.js';

describe('регулярки команд', () => {
  it('COMMAND_RE: сводка и алиасы, с аргументом и без', () => {
    for (const cmd of ['/сводка', '!выжимка', '/summary', '/итоги', '/СВОДКА']) {
      assert.ok(COMMAND_RE.test(cmd), cmd);
    }
    assert.equal('/сводка вчера'.match(COMMAND_RE)[2], 'вчера');
    assert.equal('/сводка'.match(COMMAND_RE)[2], undefined);
  });

  it('COMMAND_RE: не срабатывает на обычный текст', () => {
    assert.ok(!COMMAND_RE.test('сводка'));
    assert.ok(!COMMAND_RE.test('привет /сводка'));
    assert.ok(!COMMAND_RE.test('/сводки'));
  });

  it('HELP_RE', () => {
    assert.ok(HELP_RE.test('/помощь'));
    assert.ok(HELP_RE.test('!help'));
    assert.ok(!HELP_RE.test('/help me'));
  });

  it('ASK_RE и CHAT_RE: аргумент может быть многострочным', () => {
    assert.equal('/ии привет\nмир'.match(ASK_RE)[2], 'привет\nмир');
    assert.ok(ASK_RE.test('/вопрос'));
    assert.equal('/чат неделя что решили?'.match(CHAT_RE)[2], 'неделя что решили?');
    assert.ok(CHAT_RE.test('!chat'));
  });
});

describe('stripMention', () => {
  it('убирает упоминание группы перед командой', () => {
    assert.equal(stripMention('[club123|@bot] /сводка'), '/сводка');
    assert.equal(stripMention('[public45|Бот], /сводка'), '/сводка');
  });

  it('не трогает упоминание пользователя и обычный текст', () => {
    assert.equal(stripMention('[id1|Вася] привет'), '[id1|Вася] привет');
    assert.equal(stripMention('  привет  '), 'привет');
  });

  it('терпит undefined', () => {
    assert.equal(stripMention(undefined), '');
  });
});

describe('isServiceText', () => {
  it('команды и ответы бота — служебные', () => {
    assert.ok(isServiceText('/сводка'));
    assert.ok(isServiceText('[club1|@bot] /чат что решили?'));
    assert.ok(isServiceText(`${BOT_MARK} Команды:`));
    assert.ok(isServiceText('/help'));
    assert.ok(isServiceText('!ии привет'));
  });

  it('обычные сообщения — нет', () => {
    assert.ok(!isServiceText('всем привет'));
    assert.ok(!isServiceText('напишите /сводка'));
    assert.ok(!isServiceText(''));
  });
});

describe('messageText', () => {
  it('просто текст', () => {
    assert.equal(messageText({ text: 'привет' }), 'привет');
  });

  it('пустое сообщение', () => {
    assert.equal(messageText({}), '');
  });

  it('вложения: известные, неизвестные и без деталей', () => {
    const msg = {
      text: 'смотри',
      attachments: [{ type: 'photo' }, { type: 'sticker' }, { type: 'unknown_type' }],
    };
    assert.equal(messageText(msg), 'смотри [фото] [стикер] [unknown_type]');
  });

  it('голосовое с расшифровкой и без', () => {
    assert.equal(
      messageText({ attachments: [{ type: 'audio_message', audio_message: { transcript: 'алло' } }] }),
      '[голосовое: алло]',
    );
    assert.equal(
      messageText({ attachments: [{ type: 'audio_message', audio_message: {} }] }),
      '[голосовое сообщение]',
    );
  });

  it('ссылка, опрос, документ', () => {
    const msg = {
      attachments: [
        { type: 'link', link: { title: 'Сайт', url: 'https://example.com' } },
        { type: 'poll', poll: { question: 'Когда?' } },
        { type: 'doc', doc: { title: 'план.pdf' } },
      ],
    };
    assert.equal(messageText(msg), '[ссылка: Сайт https://example.com] [опрос: Когда?] [документ: план.pdf]');
  });

  it('ответ и пересланные сообщения обрезаются', () => {
    const msg = {
      text: 'ок',
      reply_message: { text: 'а'.repeat(300) },
      fwd_messages: [{ text: 'б'.repeat(600) }, { text: '' }],
    };
    const out = messageText(msg);
    assert.ok(out.includes(`(в ответ на: «${'а'.repeat(200)}»)`));
    assert.ok(out.includes(`(переслано: «${'б'.repeat(500)}»)`));
    assert.ok(!out.includes('а'.repeat(201)));
    assert.ok(!out.includes('б'.repeat(501)));
  });

  it('служебное действие', () => {
    assert.equal(messageText({ action: { type: 'chat_invite_user' } }), '[служебное: chat_invite_user]');
  });
});
