import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { makeHarness, fixtureReport } from './bot-harness.js';

test('full group path has buttons and slash commands, scoped TS, poll, last and 30-match report', async (t) => {
  const bot = await makeHarness(t, { renderCard: () => Uint8Array.from([137, 80, 78, 71]) });
  await bot.send('/menu', { topicId: 7 });
  const menu = bot.sent()[0];
  assert.equal(menu.chat_id, -10);
  assert.equal(menu.message_thread_id, 7);
  assert.ok(menu.reply_markup.inline_keyboard.flat().some((button) => button.callback_data === 'poll'));
  const commands = bot.sent('setMyCommands')[0].commands.map((item) => item.command);
  for (const command of ['last', 'stats', 'poll', 'ts', 'setts', 'menu']) assert.ok(commands.includes(command));
  await bot.send('/setts 203.0.113.10:9987 fixture password  spaces', { topicId: 7 });
  assert.ok(!bot.sent().at(-1).text.includes('fixture password'));
  assert.equal(bot.sent('deleteMessage').length, 1);
  await bot.send('/ts', { userId: 2, topicId: 7 });
  assert.match(bot.sent().at(-1).text, /fixture password  spaces/);
  await bot.send('/ts', { chatId: -20 });
  assert.match(bot.sent().at(-1).text, /В этом чате TeamSpeak ещё не настроен/);
  await bot.click('poll', { userId: 2, topicId: 7 });
  assert.equal(bot.sent('sendPoll').length, 1);
  assert.equal(bot.sent('sendPoll')[0].message_thread_id, 7);
  await bot.send('/last@FixtureBot PublicNickname', { userId: 2, topicId: 7 });
  assert.equal(bot.renderedReports.at(-1).kind, 'last');
  assert.equal(bot.renderedReports.at(-1).nickname, 'PublicNickname');
  const textCount = bot.sent().length;
  await bot.send('/stats AnotherNickname', { userId: 2, topicId: 7 });
  assert.equal(bot.sent('sendPhoto').length, 2);
  assert.equal(bot.renderedReports.at(-1).nickname, 'AnotherNickname');
  assert.equal(bot.sent().length, textCount);
  assert.ok(bot.sent('sendPhoto').every(photo => !Object.hasOwn(photo, 'caption')));
  assert.deepEqual(bot.starts, [
    { nickname: 'PublicNickname', kind: 'last' }, { nickname: 'AnotherNickname', kind: 'stats' },
  ]);
  const stored = JSON.stringify(await bot.db.all('SELECT * FROM chat_settings'));
  assert.ok(!stored.includes('fixture password') && !stored.includes('203.0.113.10'));
});

test('previously unknown supergroups and ordinary groups work immediately without a chat allowlist', async (t) => {
  const bot = await makeHarness(t, { settings: { allowedChatIds: [-10] } });
  for (const [chatId, chatType] of [[-1004418477887, 'supergroup'], [-4418477887, 'group']]) {
    const configuration = { chatId, chatType };
    await bot.send('/menu', configuration);
    assert.equal(bot.sent().at(-1).chat_id, chatId);
    assert.ok(bot.sent().at(-1).reply_markup.inline_keyboard.length);
    await bot.send('/setup', configuration);
    assert.match(bot.sent().at(-1).text, /Доступ к боту: включён/);
    await bot.send('/ts', configuration);
    assert.match(bot.sent().at(-1).text, /TeamSpeak ещё не настроен/);
    await bot.send(`/setts ts.example.org:9987 fixture-${-chatId}`, configuration);
    await bot.click('ts', { ...configuration, userId: 2 });
    assert.match(bot.sent().at(-1).text, new RegExp(`fixture-${-chatId}`));
    await bot.send('/poll', { ...configuration, userId: 2 });
    assert.equal(bot.sent('sendPoll').at(-1).chat_id, chatId);
    await bot.send('/last ExplicitNick', { ...configuration, userId: 2 });
    assert.equal(bot.renderedReports.at(-1).kind, 'last');
    assert.equal(bot.sent('sendPhoto').at(-1).chat_id, chatId);
    await bot.send('/setfaceit MyNick', { ...configuration, userId: 2 });
    await bot.send('/stats', { ...configuration, userId: 2 });
    assert.equal(bot.renderedReports.at(-1).kind, 'stats');
    assert.equal(bot.renderedReports.at(-1).nickname, 'MyNick');
    assert.equal((await bot.store.getPlayerLink(chatId, 2)).nickname, 'MyNick');
    assert.equal(bot.sent('sendPhoto').at(-1).chat_id, chatId);
  }
  assert.equal(await bot.store.getSettings(-10), null);
  assert.equal(await bot.store.getPlayerLink(-10, 2), null);
  assert.notEqual((await bot.store.getSettings(-1004418477887)).ciphertext,
    (await bot.store.getSettings(-4418477887)).ciphertext);
  assert.ok(bot.sent().every(({ text }) => !/разрешён|конфигураци/.test(text)));
});

test('private chats and channels never invoke group actions, member lookup, FACEIT or chat storage', async (t) => {
  const bot = await makeHarness(t);
  for (const [chatId, chatType] of [[42, 'private'], [-1004418477887, 'channel']]) {
    const configuration = { chatId, chatType };
    for (const text of ['/setts ts.example.org:9987 fixture', '/ts', '/poll', '/last Nick', '/stats Nick', '/setfaceit Nick']) {
      await bot.send(text, configuration);
    }
    for (const data of ['poll', 'ts', 'stats', 'myfaceit', 'continue:foreign']) await bot.click(data, configuration);
  }
  assert.equal(bot.calls.filter(({ method }) => method === 'getChatMember').length, 0);
  assert.equal(bot.sent('sendPoll').length, 0);
  assert.equal(bot.starts.length, 0);
  assert.equal(bot.advances.length, 0);
  assert.equal((await bot.db.all('SELECT * FROM chat_settings')).length, 0);
  assert.equal((await bot.db.all('SELECT * FROM player_links')).length, 0);
  assert.equal((await bot.db.all('SELECT * FROM report_jobs')).length, 0);
});

test('removed and kicked users cannot use commands or buttons in newly added groups', async (t) => {
  const bot = await makeHarness(t, { apiOverrides: {
    getChatMember: ({ user_id }) => ({ status: user_id === 3 ? 'left' : 'kicked' }),
  } });
  for (const userId of [3, 4]) {
    const configuration = { userId, chatId: -1004418477887 };
    for (const text of ['/poll', '/ts', '/setts ts.test:9987 fixture', '/setfaceit Nick', '/last Nick', '/stats Nick']) {
      await bot.send(text, configuration);
    }
    for (const data of ['poll', 'ts', 'last', 'stats', 'myfaceit', 'continue:foreign']) await bot.click(data, configuration);
  }
  assert.equal(bot.starts.length, 0);
  assert.equal(bot.advances.length, 0);
  assert.equal(bot.sent('sendPoll').length, 0);
  assert.equal((await bot.db.all('SELECT * FROM chat_settings')).length, 0);
  assert.equal((await bot.db.all('SELECT * FROM player_links')).length, 0);
  assert.equal(bot.renderedReports.length, 0);
  assert.equal(bot.sent('sendPhoto').length, 0);
  assert.ok(bot.sent().every(({ text }) => /Не могу подтвердить членство/.test(text)));
});

test('only Telegram group migration service fields move settings, retire old ids and preserve chat isolation', async (t) => {
  const bot = await makeHarness(t);
  const oldId = -4418477887;
  const newId = -1004418477887;
  await bot.send('/setts ts.example.org:9987 fixture-secret', { chatId: oldId, chatType: 'group' });
  await bot.send('/setfaceit OldNick', { chatId: oldId, chatType: 'group', userId: 2 });
  await bot.send(`/migrate ${oldId} ${newId}`, { chatId: oldId, chatType: 'group' });
  assert.equal(await bot.store.getSettings(newId), null, 'user commands cannot migrate chats');
  await bot.send('', { chatId: oldId, chatType: 'private', messageFields: { migrate_to_chat_id: newId } });
  await bot.send('', { chatId: oldId, chatType: 'supergroup', messageFields: { migrate_to_chat_id: newId } });
  await bot.send('', { chatId: newId, chatType: 'channel', messageFields: { migrate_from_chat_id: oldId } });
  await bot.send('', { chatId: oldId, chatType: 'group',
    messageFields: { migrate_to_chat_id: newId, migrate_from_chat_id: oldId } });
  assert.equal(await bot.store.getSettings(newId), null, 'wrong chat types and ambiguous fields cannot migrate');
  const migrationId = await bot.send('', { chatId: oldId, chatType: 'group', messageFields: { migrate_to_chat_id: newId } });
  const migrated = await bot.store.getSettings(newId);
  assert.equal(migrated.origin_chat_id, oldId);
  assert.equal(await bot.store.allowed(oldId), false);
  assert.equal(await bot.store.allowed(newId), true);
  await bot.send('', { chatId: oldId, chatType: 'group', messageFields: { migrate_to_chat_id: newId } }, migrationId);
  await bot.send('', { chatId: newId, messageFields: { migrate_from_chat_id: oldId } });
  assert.deepEqual(await bot.store.getSettings(newId), migrated, 'the paired service messages never remigrate or overwrite');
  await bot.send('/ts', { chatId: newId, userId: 2 });
  assert.match(bot.sent().at(-1).text, /fixture-secret/);
  assert.equal(await bot.store.getPlayerLink(newId, 2), null, 'personal links never fall back to another chat id');
  const messageCount = bot.sent().length;
  await bot.send('/setts other.test:9987 changed', { chatId: oldId, chatType: 'group' });
  await bot.send('/setfaceit Changed', { chatId: oldId, chatType: 'group', userId: 2 });
  await bot.send('/menu', { chatId: oldId, chatType: 'group' });
  await bot.click('ts', { chatId: oldId, chatType: 'group' });
  assert.equal(bot.sent().length, messageCount);
  assert.equal(await bot.store.getSettings(oldId), null);
  assert.equal((await bot.store.getPlayerLink(oldId, 2)).nickname, 'OldNick');
  assert.deepEqual(await bot.store.getSettings(newId), migrated);
  // The new-chat service message also works when the old-chat service was never delivered.
  await bot.send('', { chatId: -10055555, messageFields: { migrate_from_chat_id: -55555 } });
  assert.equal(await bot.store.allowed(-55555), false);
  assert.equal((await bot.store.getSettings(-10055555)).ciphertext, null);
});

test('TS mutation is admin-only, rejects forwarding/anonymous admins/edits/private chats', async (t) => {
  const bot = await makeHarness(t);
  await bot.send('/setts one.test:9987 original');
  const original = await bot.store.getSettings(-10);
  for (const configuration of [
    { userId: 2 },
    { messageFields: { sender_chat: { id: -10 } } },
    { messageFields: { forward_origin: { type: 'user' } } },
    { messageFields: { forward_from: { id: 42 } } },
    { messageFields: { forward_date: 123 } },
    { messageFields: { is_automatic_forward: true } },
    { messageFields: { edit_date: 123 } },
    { updateFields: { edited_message: {} } },
  ]) {
    await bot.send('/setts changed.test:9987 changed', configuration);
    assert.deepEqual(await bot.store.getSettings(-10), original);
  }
  await bot.send('/setts changed.test:9987 changed', { chatType: 'private' });
  assert.deepEqual(await bot.store.getSettings(-10), original);
  assert.equal(bot.sent('deleteMessage').length, 1);
  const editedHandler = new URL('../tgcloud/handlers/edited_message.js', import.meta.url);
  await assert.rejects(readFile(editedHandler), { code: 'ENOENT' });
});

test('invalid TS changes preserve old credentials and deletion failure does not roll back save', async (t) => {
  const bot = await makeHarness(t, { apiOverrides: { deleteMessage: () => { throw new Error('permission'); } } });
  await bot.send('/setts first.test:9987 old-password');
  assert.match(bot.sent().at(-1).text, /удалите её вручную/);
  assert.ok(!bot.sent().at(-1).text.includes('old-password'));
  const original = await bot.store.getSettings(-10);
  for (const value of ['first.test:9987', 'first.test:0 bad', '--no-password first.test:9987 extra']) {
    await bot.send(`/setts ${value}`);
    assert.deepEqual(await bot.store.getSettings(-10), original);
  }
  await bot.send('/setts --no-password first.test:9987');
  await bot.send('/ts');
  assert.match(bot.sent().at(-1).text, /без пароля/);
});

test('access fails closed for nonmembers, bot senders, invalid chat ids and member API failures', async (t) => {
  const bot = await makeHarness(t);
  await bot.send('/poll', { userId: 3 });
  await bot.send('/stats Player', { messageFields: { from: { id: 2, is_bot: true } } });
  await bot.send('/poll', { chatId: 999 });
  await bot.click('poll', { userId: 3 });
  assert.equal(bot.sent('sendPoll').length, 0);
  assert.equal(bot.starts.length, 0);
  const failing = await makeHarness(t, { apiOverrides: { getChatMember: () => { throw new Error('no access'); } } });
  await failing.send('/ts');
  assert.match(failing.sent().at(-1).text, /Не могу подтвердить членство/);
  assert.equal((await failing.db.all('SELECT * FROM deliveries')).length, 0);
});

test('unbound FACEIT commands request a nickname and wrong bot mentions are ignored', async (t) => {
  const bot = await makeHarness(t);
  await bot.send('/last PlayerOne');
  await bot.send('/last');
  await bot.send('/stats');
  await bot.send('/stats Nick WithSpaces');
  await bot.send('/stats@AnotherBot OtherNick');
  await bot.send('/players');
  await bot.send('/addplayer Someone');
  await bot.send('/teamstats');
  assert.deepEqual(bot.starts, [{ nickname: 'PlayerOne', kind: 'last' }]);
  await bot.click('hint:stats');
  assert.equal(bot.renderedReports.length, 1);
  assert.match(bot.sent().at(-1).text, /Сначала сохраните свой ник: \/setfaceit/);
  assert.equal(bot.sent().at(-1).reply_markup, undefined);
  assert.ok(!(await bot.db.all("SELECT name FROM sqlite_master WHERE type='table'"))
    .some((row) => /roster|players|identities/.test(row.name)));
});

test('legacy continuation is persisted across bot invocations and bound to its chat and forum topic', async (t) => {
  const bot = await makeHarness(t, { settings: { autoAdvanceBatches: 1 }, faceitOverrides: {
    start: (nickname, kind) => ({ nickname, kind, phase: 'history', step: 0 }),
    advance: (state) => state.step === 0
      ? { done: false, state: { ...state, step: 1 }, progress: { message: '1 из 30' } }
      : { done: true, state: { ...state, phase: 'done' }, report: fixtureReport(state.kind, state.nickname) },
  } });
  await bot.send('/stats ExplicitNick', { topicId: 7 });
  assert.equal(bot.sent('sendPhoto').length, 0);
  assert.equal(bot.sent().length, 1);
  assert.equal(bot.sent()[0].reply_markup, undefined);
  const pending = await bot.db.get('SELECT * FROM report_jobs');
  const continuation = `continue:${pending.job_id}`;
  assert.equal((await bot.store.getJob(continuation.slice(9))).state.step, 1);
  await bot.click(continuation, { chatId: -1004418477887, topicId: 7 });
  await bot.click(continuation, { chatId: -10, topicId: 8 });
  assert.equal(bot.advances.length, 1);
  bot.restart();
  await bot.click(continuation, { chatId: -10, topicId: 7, userId: 2 });
  assert.equal(bot.starts.length, 1);
  assert.equal(bot.advances.length, 2);
  assert.equal((await bot.store.getJob(continuation.slice(9))).status, 'ready');
  assert.equal(bot.renderedReports.at(-1).nickname, 'ExplicitNick');
  const photoCount = bot.sent('sendPhoto').length;
  await bot.click(continuation, { chatId: -10, topicId: 7 });
  assert.equal(bot.sent('sendPhoto').length, photoCount);
  assert.equal(bot.sent().length, 3);
  assert.ok(bot.sent().every(message => !message.reply_markup));
});

for (const [label, chatType, commandFields, callbackFields] of [
  ['ordinary group', 'group', {}, { message_thread_id: 405 }],
  ['supergroup without topics', 'supergroup', {}, { message_thread_id: 405 }],
  ['reply outside a forum topic', 'supergroup', { message_thread_id: 123 }, { message_thread_id: 405 }],
  ['General topic', 'supergroup', { message_thread_id: 1 }, { message_thread_id: 405 }],
  ['explicit non-topic message', 'supergroup', { message_thread_id: 123, is_topic_message: false }, { message_thread_id: 405, is_topic_message: false }],
]) test(`legacy stats continuation resumes after Retry-After in ${label} despite unrelated thread IDs`, async t => {
  let clock = 1800000000;
  const bot = await makeHarness(t, {
    now: () => clock,
    faceitOverrides: {
      start: (nickname, kind) => ({ nickname, kind, phase: 'details', matches: [], selected: Array(30).fill({}) }),
      advance: state => state.matches.length === 0
        ? { done: false, state: { ...state, matches: Array(10).fill({}), retryAt: clock + 3 }, progress: { retryAt: clock + 3 } }
        : { done: true, state: { ...state, phase: 'done' }, report: fixtureReport(state.kind, state.nickname) },
    },
  });
  const originalMessageId = await bot.send('/stats ExplicitNick', { chatType, messageFields: commandFields });
  const job = await bot.db.get('SELECT * FROM report_jobs');
  assert.equal(job.topic_id, null);
  assert.equal(JSON.parse(job.state).matches.length, 10);
  assert.equal(job.status, 'pending');
  assert.equal(bot.sent('sendPhoto').length, 0);
  assert.match(bot.sent().at(-1).text, /FACEIT не ответил за отведённое время/);
  assert.equal(bot.sent().at(-1).reply_markup, undefined);
  const continuation = `continue:${job.job_id}`;
  clock += 4;
  bot.restart();
  await bot.click(continuation, { chatType, messageFields: callbackFields });
  assert.equal(bot.starts.length, 1, 'resume the saved job without starting another profile request');
  assert.equal(bot.advances.length, 2);
  assert.equal((await bot.store.getJob(job.job_id)).status, 'ready');
  assert.equal(bot.renderedReports.at(-1).kind, 'stats');
  const [photo] = bot.sent('sendPhoto');
  assert.equal(bot.sent('sendPhoto').length, 1);
  assert.equal(Object.hasOwn(photo, 'message_thread_id'), false);
  assert.deepEqual(photo.reply_parameters, { message_id: originalMessageId, allow_sending_without_reply: true });
});

test('ready checkpoint resumes an interrupted delivery without retrying a claimed photo', async (t) => {
  const bot = await makeHarness(t, { renderCard: () => new Uint8Array([1, 2, 3]) });
  await bot.store.createJob('ready-fixture', -10, 7, { kind: 'stats', nickname: 'RecoveredNick', phase: 'done' });
  await bot.store.saveJob('ready-fixture', 0, { kind: 'stats', nickname: 'RecoveredNick', phase: 'done' }, 'ready');
  await bot.store.claimDelivery('photo:ready-fixture', -10, 7, 'photo');
  bot.restart();
  await bot.click('continue:ready-fixture', { topicId: 7 });
  assert.equal(bot.sent('sendPhoto').length, 0);
  assert.equal(bot.sent().length, 0);
  assert.equal(bot.renderedReports.length, 0);
  assert.equal(bot.starts.length, 0);
});

test('unresolvable dense history stops honestly without an infinite continue button', async (t) => {
  const bot = await makeHarness(t, { faceitOverrides: { advance: (state) => ({
    done: false,
    state: { ...state, phase: 'history', blocked: 'HISTORY_DENSITY_UNRESOLVED' },
    progress: { reason: 'HISTORY_DENSITY_UNRESOLVED' },
  }) } });
  await bot.send('/stats DenseHistory');
  assert.match(bot.sent().at(-1).text, /история слишком плотная/i);
  assert.equal(bot.sent().at(-1).reply_markup, undefined);
  assert.equal(bot.sent('sendPhoto').length, 0);
  assert.equal(bot.renderedReports.length, 0);
  const job = await bot.db.get('SELECT * FROM report_jobs');
  assert.equal(job.status, 'blocked');
  bot.restart();
  await bot.click(`continue:${job.job_id}`);
  assert.equal(bot.advances.length, 1);
  assert.match(bot.sent().at(-1).text, /Неполную выборку не выдаю за полную/);
  assert.equal(bot.sent().length, 2);
  assert.equal(bot.sent().at(-1).reply_markup, undefined);
});

test('safe FACEIT errors are actionable but do not publish raw exception text', async (t) => {
  const cases = [
    ['PLAYER_NOT_FOUND', /Игрок FACEIT не найден/], ['PLAYER_NO_CS2', /нет профиля FACEIT CS2/],
    ['FACEIT_ACCESS_DENIED', /отклонил ключ API/], ['FACEIT_NOT_CONFIGURED', /пока не настроен/],
    ['FACEIT_RATE_LIMITED', /временно недоступен/], ['FACEIT_TEMPORARY', /временно недоступен/],
  ];
  for (const [code, expected] of cases) {
    const bot = await makeHarness(t, { faceitOverrides: { start: () => {
      throw Object.assign(new Error('SECRET_MUST_NOT_BE_PUBLISHED'), { code });
    } } });
    await bot.send('/last Nick');
    assert.match(bot.sent().at(-1).text, expected);
    assert.ok(!bot.sent().at(-1).text.includes('SECRET_MUST_NOT_BE_PUBLISHED'));
    assert.equal(bot.sent().length, 1);
    assert.equal(bot.sent().at(-1).reply_markup, undefined);
    assert.equal(bot.sent('sendPhoto').length, 0);
    assert.equal(bot.renderedReports.length, 0);
  }
});

test('card render failure returns final text; ambiguous photo has no automatic retry or text fallback', async (t) => {
  const fallback = await makeHarness(t, { renderCard: () => { throw new Error('render'); } });
  await fallback.send('/stats Nick');
  assert.equal(fallback.sent('sendPhoto').length, 0);
  assert.equal(fallback.sent().length, 1);
  assert.equal(fallback.sent()[0].reply_markup, undefined);
  assert.deepEqual(fallback.renderedReports.map(report => report.kind), ['stats']);
  assert.equal((await fallback.db.get("SELECT * FROM deliveries WHERE kind='photo'")).status, 'rejected');
  const uncertain = await makeHarness(t, {
    renderCard: () => new Uint8Array([1, 2, 3]),
    apiOverrides: { sendPhoto: () => { throw new Error('timeout'); } },
  });
  const updateId = await uncertain.send('/stats Nick');
  await uncertain.send('/stats Nick', {}, updateId);
  assert.equal(uncertain.sent('sendPhoto').length, 1);
  assert.equal(uncertain.sent().length, 0);
  const photo = await uncertain.db.get("SELECT * FROM deliveries WHERE kind='photo'");
  assert.equal(photo.status, 'outcome_unknown');
});
