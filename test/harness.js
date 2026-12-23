// Runs the Apps Script code in Node with in-memory fakes of Google services.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const dir = process.argv[2];

const props = { GUPSHUP_API_KEY: 'k', GUPSHUP_APP_NAME: 'app', GUPSHUP_SOURCE_NUMBER: '910000000000',
  TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '-100', WEB_APP_URL: 'https://x/exec' };
const cache = {};
const calls = [];
let tgMsgId = 500;

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr: nr || 1, nc: nc || 1 }); }
  getValues() { const o = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); o.push(row); } return o; }
  getValue() { return this.sh.get(this.r, this.c); }
  setValue(v) { this.sh.set(this.r, this.c, v); }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); }
  setFontWeight() {} setNumberFormat() {}
  getRow() { return this.r; }
  createTextFinder(s) { const self = this; let exact = false; return {
    matchEntireCell(b) { exact = b; return this; },
    findNext() { for (let i = 0; i < self.nr; i++) for (let j = 0; j < self.nc; j++) { const v = String(self.sh.get(self.r + i, self.c + j)); if (exact ? v === s : v.includes(s)) return new Range(self.sh, self.r + i, self.c + j); } return null; } }; }
}
class Sheet {
  constructor() { this.rows = []; }
  get(r, c) { const row = this.rows[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  set(r, c, v) { while (this.rows.length < r) this.rows.push([]); this.rows[r - 1][c - 1] = v; }
  appendRow(a) { this.rows.push(a.slice()); }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return 1000; }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr, nc); }
  setFrozenRows() {}
}
const sheets = {};
const ctx = {
  console, Date, JSON, Math, Number, String, Object, Array, Infinity,
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
  SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = new Sheet()) }) },
  Utilities: { formatDate: (d) => d.toISOString().slice(5, 16), getUuid: () => 'aaaa-bbbb' },
  ContentService: { createTextOutput: (s) => s },
  ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() {} }) }) }) },
  Logger: { log: (...a) => console.log(...a) },
  UrlFetchApp: { fetch(url, opt) {
    opt = opt || {};
    const body = opt.contentType === 'application/json' ? JSON.parse(opt.payload) : opt.payload;
    calls.push({ url: url.replace(/.*\//, ''), body });
    if (url.includes('//img/')) {
      if (url.includes('broken')) return { getResponseCode: () => 404 };
      return { getResponseCode: () => 200, getBlob: () => ({ setName(n) { this.name = n; return this; } }) };
    }
    if (ctx.failPhone && body.destination === ctx.failPhone) throw new Error('network down');
    if (url.includes('telegram')) return { getContentText: () => JSON.stringify({ ok: true, result: { message_id: ++tgMsgId } }), getResponseCode: () => 200 };
    return { getContentText: () => '{"status":"submitted","messageId":"x"}', getResponseCode: () => 200 };
  } },
};
vm.createContext(ctx);
const src = fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
vm.runInContext(src, ctx);
const run = (code) => vm.runInContext(code, ctx);
const assert = (c, m) => { if (!c) { console.error('FAIL: ' + m); process.exitCode = 1; } else console.log('ok  ' + m); };

run('setup()');
const secret = props.WEBHOOK_SECRET;
const post = (src, body) => run(`doPost(${JSON.stringify({ parameter: { src, key: secret }, postData: { contents: JSON.stringify(body) } })})`);

assert(run(`doPost({parameter:{src:'gs',key:'bad'},postData:{contents:'{}'}})`) === 'forbidden', 'bad secret rejected');

// 1. Resident text (Gupshup v2)
const v2 = (id, payload, type = 'text') => ({ app: 'app', timestamp: Date.now(), version: 2, type: 'message',
  payload: { id, source: '919876543210', type, payload, sender: { phone: '919876543210', name: 'Asha Rao' } } });
calls.length = 0;
post('gs', v2('w1', { text: 'Lift in B block not working <urgent>' }));
let rows = sheets.Tickets.rows;
assert(rows.length === 2 && rows[1][0] === 1001 && rows[1][1] === 'NEW', 'ticket #1001 created');
const card = calls.find((c) => c.url === 'sendMessage');
assert(card && card.body.text.includes('&lt;urgent&gt;') && card.body.reply_markup.inline_keyboard[0][0].callback_data === 'ack:1001', 'card posted with escaped text + ack button');
assert(rows[1][9] === 501, 'tg_message_id stored');

// duplicate delivery ignored
post('gs', v2('w1', { text: 'Lift in B block not working <urgent>' }));
assert(sheets.Tickets.rows.length === 2, 'duplicate Gupshup callback ignored');

// 2. Follow-up photo within window → appended
calls.length = 0;
post('gs', v2('w2', { url: 'https://img/1.jpg', caption: 'see this' }, 'image'));
rows = sheets.Tickets.rows;
assert(rows.length === 2 && rows[1][6].includes('see this') && rows[1][7] === 'image https://img/1.jpg', 'photo appended to #1001');
assert(calls.some((c) => c.url === 'editMessageText') && !calls.some((c) => c.url === 'sendMessage'), 'card edited, photo not announced twice');
const ph = calls.find((c) => c.url === 'sendPhoto');
assert(ph && ph.body.photo.name === 'photo.jpg' && JSON.parse(ph.body.reply_parameters).message_id === 501, 'photo shown inline under the card');
assert(ph.body.caption.includes('New photo on #1001') && ph.body.caption.includes('see this'), 'photo caption carries the ticket and text');
calls.length = 0;
post('gs', v2('w3', { text: 'Any update?' }));
assert(calls.some((c) => c.url === 'sendMessage' && c.body.reply_parameters.message_id === 501 && c.body.text.includes('Any update?')), 'text follow-up posted as a reply');
post('gs', v2('w4', { url: 'https://img/3.jpg' }, 'image'));
const multi = calls.filter((c) => c.url === 'editMessageText').pop().body.text;
assert(multi.includes('Photo 1</a>') && multi.includes('Photo 2</a>') && !multi.includes('[image]'), 'card numbers photos, no raw placeholder');
if (process.env.SHOW) console.log(multi);

// 3. Ack tap
calls.length = 0;
post('tg', { update_id: 1, callback_query: { id: 'cq1', data: 'ack:1001', from: { id: 77, first_name: 'Ravi' } } });
rows = sheets.Tickets.rows;
assert(rows[1][1] === 'ACKNOWLEDGED' && rows[1][10] === 'Ravi', 'ticket acknowledged by Ravi');
const wa = calls.find((c) => c.url === 'msg');
assert(wa && wa.body.destination === '919876543210' && JSON.parse(wa.body.message).text.includes('#1001'), 'WhatsApp ack sent to resident');
assert(calls.find((c) => c.url === 'answerCallbackQuery').body.text.includes('notified'), 'callback answered');
assert(calls[0].url === 'answerCallbackQuery', 'tap answered before the card edit and WhatsApp');

// second tap by someone else
calls.length = 0;
post('tg', { update_id: 2, callback_query: { id: 'cq2', data: 'ack:1001', from: { id: 88, first_name: 'Meena' } } });
assert(calls.find((c) => c.url === 'answerCallbackQuery').body.text.includes('Already acknowledged by Ravi') && !calls.some((c) => c.url === 'msg'), 'second ack rejected, no WhatsApp');

// duplicate telegram update
calls.length = 0;
post('tg', { update_id: 2, callback_query: { id: 'cq2', data: 'ack:1001', from: { id: 88, first_name: 'Meena' } } });
assert(calls.length === 0, 'duplicate Telegram update ignored');

// 4. Resolve
calls.length = 0;
post('tg', { update_id: 3, callback_query: { id: 'cq3', data: 'done:1001', from: { id: 88, first_name: 'Meena' } } });
assert(sheets.Tickets.rows[1][1] === 'RESOLVED' && sheets.Tickets.rows[1][14] === 'Meena', 'resolved');
const ed = calls.find((c) => c.url === 'editMessageText');
const kb = ed.body.reply_markup.inline_keyboard;
assert(kb.length === 1 && !kb[0][0].callback_data && ed.body.text.includes('Resolved by Meena'), 'card shows resolved, only the reply link left');
assert(kb[0][0].url === 'https://wa.me/919876543210?text=' + encodeURIComponent('Hi Asha, this is the community helpdesk regarding your request #1001: '), 'reply link opens chat with resident, text pre-typed');
assert(card.body.reply_markup.inline_keyboard.slice(-1)[0][0].text === 'Reply on WhatsApp', 'new card has reply link');

// 5. Committee list enforcement
sheets.Committee.appendRow([77, 'Ravi (Secretary)', true]);
post('gs', { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { contacts: [{ wa_id: '919111111111', profile: { name: 'Kiran' } }], messages: [{ from: '919111111111', id: 'm9', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Water leak' } }] } }] }] });
assert(sheets.Tickets.rows.length === 3 && sheets.Tickets.rows[2][0] === 1002 && sheets.Tickets.rows[2][5] === 'Kiran', 'Meta-format message → #1002');
calls.length = 0;
post('tg', { update_id: 4, callback_query: { id: 'cq4', data: 'ack:1002', from: { id: 88, first_name: 'Meena' } } });
assert(calls.find((c) => c.url === 'answerCallbackQuery').body.text.includes('not on the committee'), 'non-member blocked');
post('tg', { update_id: 5, callback_query: { id: 'cq5', data: 'prog:1002', from: { id: 77, first_name: 'Ravi' } } });
assert(sheets.Tickets.rows[2][1] === 'IN_PROGRESS' && sheets.Tickets.rows[2][10] === 'Ravi (Secretary)', 'in-progress also sets ack, uses committee name');

// 6. Outside 24h window → template
props.GUPSHUP_UPDATE_TEMPLATE_ID = 'tpl-1';
sheets.Tickets.rows[2][3] = new Date(Date.now() - 30 * 3600e3);
calls.length = 0;
post('tg', { update_id: 6, callback_query: { id: 'cq6', data: 'done:1002', from: { id: 77 } } });
const tpl = calls.find((c) => c.url === 'msg');
assert(tpl && JSON.parse(tpl.body.template).params[2] === 'Resolved', 'template used outside 24h window');

// 7. Reminder
post('gs', v2('w10', { text: 'Gate light off' }));
sheets.Tickets.rows[3][2] = new Date(Date.now() - 45 * 60000);
calls.length = 0;
run('remindUnacknowledged()');
assert(calls.length === 1 && calls[0].body.text.includes('#1003'), 'reminder sent');
calls.length = 0;
run('remindUnacknowledged()');
assert(calls.length === 0, 'reminder not repeated within an hour');

// 8. /open
calls.length = 0;
post('tg', { update_id: 7, message: { message_id: 9, chat: { id: -100 }, from: { id: 77 }, text: '/open' } });
assert(calls[0].body.text.includes('#1003') && !calls[0].body.text.includes('#1001'), '/open lists only open tickets');

// 9. New ticket that starts with a photo; then one whose image cannot be downloaded
calls.length = 0;
const v2b = (id, url) => { const b = v2(id, { url }, 'image'); b.payload.source = b.payload.sender.phone = '919222222222'; return b; };
post('gs', v2b('w20', 'https://img/2.jpg'));
const cardId = sheets.Tickets.rows[4][9];
assert(calls.some((c) => c.url === 'sendPhoto' && JSON.parse(c.body.reply_parameters).message_id === cardId), 'photo on a new ticket replies to its card');
calls.length = 0;
post('gs', v2b('w21', 'https://img/broken.jpg'));
assert(!calls.some((c) => c.url === 'sendPhoto') && calls.some((c) => c.url === 'sendMessage' && c.body.text.includes('broken.jpg')), 'failed image keeps the link');

// 10. Merge and unmerge
let uid = 100;
const T = (id) => { const r = sheets.Tickets.rows.find((x) => x[0] === id); return { status: r[1], card: r[9], ackBy: r[10], resolvedBy: r[14], into: r[17] || '' }; };
const say = (text, replyId, from = 77) => { calls.length = 0; post('tg', { update_id: ++uid, message: { message_id: 9, chat: { id: -100 }, from: { id: from }, text, reply_to_message: replyId && { message_id: replyId } } }); return calls.filter((c) => c.url === 'sendMessage').map((c) => c.body.text).join('\n'); };
const tap = (data) => { calls.length = 0; post('tg', { update_id: ++uid, callback_query: { id: 'c', data, from: { id: 77 } } }); };
const told = () => calls.filter((c) => c.url === 'msg').map((c) => c.body.destination).sort().join();
const edit = (id) => calls.filter((c) => c.url === 'editMessageText' && c.body.message_id === T(id).card).pop().body;
const report = (id, phone, name, text) => { const b = v2(id, { text }); b.payload.source = b.payload.sender.phone = phone; b.payload.sender.name = name; post('gs', b); return props.LAST_TICKET_ID * 1; };
const [A, B, C, D, E] = [['a', '911', 'Anu'], ['b', '912', 'Bala'], ['c', '913', 'Chitra'], ['d', '914', 'Devi'], ['e', '915', 'Esha']].map(([i, p, n]) => report('mm-' + i, p, n, 'Lift stuck'));
assert(sheets.Tickets.rows[0][17] === 'merged_into', 'merged_into header present');
assert(say(`/merge ${A} ${B}`, null, 88).includes('not on the committee') && !T(B).into, 'non-member cannot merge');
assert(say('/merge abc').includes('Use <code>') && say(`/merge ${A}`).includes('Use <code>') && say(`/merge ${A} ${A}`).includes('Use <code>'), 'bad input shows usage');
assert(say(`/merge ${A} ${B} 9999`).includes('not found') && !T(B).into, 'unknown ticket: nothing changed');
assert(say(`/merge ${A} 1001`).includes('already resolved'), 'resolved ticket cannot be merged');
say(`/merge@helpdesk2_bot ${A} #${B}`);
assert(T(B).into === A && told() === '', 'merged; nobody messaged while main is New');
assert(edit(A).text.includes(`Bala (#${B})`) && edit(B).text.includes(`Merged into #${A}`) && !edit(B).reply_markup.inline_keyboard.flat().some((b) => b.callback_data), 'cards updated, duplicate loses status buttons');
if (process.env.SHOW) console.log(edit(A).text + '\n-----\n' + edit(B).text);
tap(`ack:${B}`);
assert(T(B).status === 'NEW' && calls[0].body.text.includes(`#${A}`), 'old button on a merged card points to the main ticket');
tap(`ack:${A}`);
assert(T(A).status === 'ACKNOWLEDGED' && T(B).status === 'ACKNOWLEDGED' && T(B).ackBy === 'Ravi (Secretary)' && told() === '911,912', 'one tap updates and notifies both');
say(`/merge ${A}`, T(C).card);
assert(T(C).into === A && T(C).status === 'ACKNOWLEDGED' && told() === '913', 'merge by reply; only the late joiner is told');
say(`/merge ${D} ${E}`); tap(`prog:${D}`);
say(`/merge ${A} ${D}`);
assert(T(D).into === A && T(E).into === A && T(D).status === 'IN_PROGRESS' && told() === '', 'merging a main moves its tickets, never moves status back');
assert(say(`/merge ${B} ${A}`).includes('itself merged'), 'merged ticket cannot be a main');
let list = say('/open');
assert(list.includes(`#${A}`) && list.includes('+4 more') && !list.includes(`#${B}`), '/open shows only the main ticket');
sheets.Tickets.rows.forEach((r) => { if ([A, B].includes(r[0])) r[2] = new Date(Date.now() - 45 * 60000); });
calls.length = 0; report('mm-b2', '912', 'Bala', 'Still stuck');
const fu = calls.find((c) => c.url === 'sendMessage').body;
assert(fu.reply_parameters.message_id === T(A).card && fu.text.includes(`#${A}`) && fu.text.includes(`#${B}`), 'follow-up appears under the main card');
ctx.failPhone = '912'; tap(`done:${A}`); ctx.failPhone = null;
assert([A, B, C, D, E].every((i) => T(i).status === 'RESOLVED') && told() === '911,912,913,914,915', 'one failed WhatsApp does not stop the others');
assert(calls.some((c) => c.url === 'sendMessage' && c.body.text.includes(`Bala (#${B})`) && !c.body.text.includes('Anu')), 'group told who was not notified');
assert(say(`/unmerge ${B}`).includes('reopened') && T(B).status === 'NEW' && !T(B).into && !T(B).resolvedBy && T(C).status === 'RESOLVED', 'unmerge reopens a ticket resolved through the main one');
assert(!edit(A).text.includes('Bala') && edit(B).reply_markup.inline_keyboard[0][0].callback_data === `ack:${B}`, 'cards restored after unmerge');
assert(say('/unmerge', T(B).card).includes('not merged'), 'unmerge by reply; not merged is reported');
const F1 = report('mm-f', '916', 'Fay', 'Gate'), sameRow = sheets.Tickets.rows.find((r) => r[0] === F1).slice();
sameRow[0] = 5000; sameRow[8] = 'mm-x'; sheets.Tickets.appendRow(sameRow);
say(`/merge ${F1} 5000`); tap(`ack:${F1}`);
assert(T(5000).status === 'ACKNOWLEDGED' && told() === '916', 'same resident with two tickets gets one message');
calls.length = 0; post('tg', { update_id: ++uid, message: { message_id: 1, chat: { id: 5 }, from: { id: 77 }, text: `/unmerge 5000` } });
assert(calls.length === 0 && T(5000).into === F1, 'merge commands ignored outside the group');

console.log('Log sheet:', JSON.stringify(sheets.Log.rows.slice(1)));
