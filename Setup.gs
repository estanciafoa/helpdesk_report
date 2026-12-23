/**
 * Functions you run by hand from the Apps Script editor (select → ▶ Run),
 * plus the reminder trigger.
 */

/** 1. Run once: creates the sheets, the webhook secret and the reminder trigger. */
function setup() {
  const tickets = ticketsSheet_();
  ensureMergeColumn_();
  sheet_('Committee', COMMITTEE_COLS);
  sheet_('Log', LOG_COLS);
  const phoneCol = TICKET_COLS.indexOf('resident_phone') + 1;
  tickets.getRange(1, phoneCol, tickets.getMaxRows(), 1).setNumberFormat('@');

  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('WEBHOOK_SECRET')) {
    p.setProperty('WEBHOOK_SECRET', Utilities.getUuid().replace(/-/g, ''));
  }

  ScriptApp.getProjectTriggers()
    .filter((tr) => tr.getHandlerFunction() === 'remindUnacknowledged')
    .forEach((tr) => ScriptApp.deleteTrigger(tr));
  ScriptApp.newTrigger('remindUnacknowledged').timeBased().everyMinutes(15).create();

  Logger.log('Setup done. Next: deploy as a web app and set WEB_APP_URL.');
}

/** 2. After deploying and setting WEB_APP_URL: prints the two webhook URLs. */
function printWebhookUrls() {
  const base = prop_('WEB_APP_URL');
  const key = prop_('WEBHOOK_SECRET');
  Logger.log('Gupshup callback URL:\n%s?src=gs&key=%s', base, key);
  Logger.log('Telegram webhook URL:\n%s?src=tg&key=%s', base, key);
}

/** 3. Points the Telegram bot at this web app. */
function connectTelegram() {
  const url = prop_('WEB_APP_URL') + '?src=tg&key=' + prop_('WEBHOOK_SECRET');
  const j = tg_('setWebhook', {
    url: url,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  Logger.log(JSON.stringify(j));
}

function telegramWebhookInfo() {
  Logger.log(JSON.stringify(tg_('getWebhookInfo', {}), null, 2));
}

function testTelegram() {
  Logger.log(JSON.stringify(tg_('sendMessage', {
    chat_id: prop_('TELEGRAM_CHAT_ID'),
    text: 'Helpdesk bot is connected to this group.',
  })));
}

/** Set TEST_PHONE (e.g. 919876543210) and message the helpdesk from it first (24h window). */
function testGupshup() {
  Logger.log(JSON.stringify(gsSendText_(prop_('TEST_PHONE'), 'Test message from the helpdesk script.')));
}

/** Trigger: nudges the group about tickets nobody has acknowledged. */
function remindUnacknowledged() {
  const now = Date.now();
  allTickets_().filter((t) => t.status === STATUS.NEW && !t.merged_into).forEach((t) => {
    const ageMin = (now - new Date(t.received_at).getTime()) / 60000;
    if (ageMin < CFG.ESCALATE_AFTER_MIN) return;
    if (t.last_reminder_at &&
        (now - new Date(t.last_reminder_at).getTime()) / 60000 < CFG.ESCALATE_REPEAT_MIN) return;
    const age = ageMin < 120 ? Math.round(ageMin) + ' min' : Math.round(ageMin / 60) + ' h';
    tg_('sendMessage', {
      chat_id: prop_('TELEGRAM_CHAT_ID'),
      text: `<b>#${t.ticket_id}</b> from ${esc_(t.resident_name || 'a resident')} has waited ${age} with no acknowledgement.`,
      parse_mode: 'HTML',
      reply_parameters: replyTo_(t.tg_message_id),
    });
    updateTicket_(t, { last_reminder_at: new Date() });
  });
}

/* ---------- fallback: polling instead of the Telegram webhook ----------
 * Only if button taps arrive late or twice because of Apps Script's 302 redirect.
 * Run switchTelegramToPolling() once; taps then take up to ~1 minute.
 */
function switchTelegramToPolling() {
  tg_('deleteWebhook', {});
  ScriptApp.newTrigger('pollTelegram').timeBased().everyMinutes(1).create();
}

function pollTelegram() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;
  let updates;
  const p = PropertiesService.getScriptProperties();
  try {
    const offset = Number(p.getProperty('TG_OFFSET') || 0);
    const j = tg_('getUpdates', { offset: offset, timeout: 0, allowed_updates: ['message', 'callback_query'] });
    if (!j.ok || !j.result.length) return;
    updates = j.result;
    p.setProperty('TG_OFFSET', String(updates[updates.length - 1].update_id + 1));
  } finally {
    lock.releaseLock(); // handlers take the lock themselves
  }
  updates.forEach((u) => {
    try {
      if (!seenBefore_('tg:' + u.update_id)) handleTelegramUpdate_(u);
    } catch (e) {
      log_('ERROR', 'pollTelegram', (e && e.stack) || e);
    }
  });
}
