/**
 * Web app entry point. One deployment serves both webhooks:
 *   Gupshup  → <WEB_APP_URL>?src=gs&key=<WEBHOOK_SECRET>
 *   Telegram → <WEB_APP_URL>?src=tg&key=<WEBHOOK_SECRET>
 * Apps Script cannot read request headers, so the secret travels in the URL.
 */
function doGet() {
  return out_('ok');
}

function doPost(e) {
  try {
    const params = (e && e.parameter) || {};
    if (!params.key || params.key !== prop_('WEBHOOK_SECRET')) return out_('forbidden');

    const raw = (e.postData && e.postData.contents) || '{}';
    let body;
    try {
      body = JSON.parse(raw);
    } catch (err) {
      log_('WARN', 'doPost', 'Body is not JSON: ' + raw.slice(0, 500));
      return out_('ok');
    }

    if (params.src === 'tg') {
      // Telegram may deliver an update twice (Apps Script answers with a 302 redirect).
      if (body.update_id != null && seenBefore_('tg:' + body.update_id)) return out_('dup');
      handleTelegramUpdate_(body);
    } else if (params.src === 'gs') {
      handleGupshup_(body);
    }
  } catch (err) {
    log_('ERROR', 'doPost', (err && err.stack) || err);
  }
  return out_('ok');
}

function handleGupshup_(body) {
  if (body.type === 'message-event' && body.payload && body.payload.type === 'failed') {
    log_('WARN', 'gupshup delivery failed', JSON.stringify(body.payload));
    return;
  }
  parseGupshupInbound_(body).forEach((m) => {
    if (seenBefore_('wa:' + m.id)) return;
    handleResidentMessage_(m);
  });
}

/** A resident wrote to the helpdesk number: open a ticket or add to their open one. */
function handleResidentMessage_(m) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let t;
  let appended = false;
  try {
    if (ticketHasWaId_(m.id)) return; // already stored (retry after cache expiry)
    t = findRecentOpenTicket_(m.phone, CFG.APPEND_WINDOW_MIN);
    if (t) {
      updateTicket_(t, {
        message: truncate_(t.message + '\n— ' + m.text, 45000),
        media: joinLines_(t.media, m.media),
        wa_message_ids: joinLines_(t.wa_message_ids, m.id),
        last_inbound_at: m.at,
      });
      appended = true;
    } else {
      t = createTicket_(m);
    }
    SpreadsheetApp.flush(); // others must see the change once the lock is free
  } finally {
    lock.releaseLock();
  }

  if (appended) {
    refreshCard_(t);
    // News on a merged ticket goes under the main ticket's card, where the committee is working.
    const main = (t.merged_into && getTicket_(t.merged_into)) || t;
    const name = esc_(t.resident_name || 'resident') + (main === t ? '' : ` (#${t.ticket_id})`);
    const update = (what) => `<b>${what} on #${main.ticket_id}</b> · ${name}`;
    // A photo is posted once, with its text as the caption. "[image]" means it had no text.
    const caption = update('New photo') + (m.text === '[image]' ? '' : '\n' + quote_(m.text, 800));
    if (sendPhotos_(main, m.media, caption)) return;
    const links = mediaLinks_(m.media);
    tg_('sendMessage', {
      chat_id: prop_('TELEGRAM_CHAT_ID'),
      text: update('New message') + '\n' + quote_(m.text, 3500) + (links ? '\n' + links : ''),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_parameters: replyTo_(main.tg_message_id),
    });
    return;
  }

  const sent = postCard_(t);
  if (sent && sent.ok) updateTicket_(t, { tg_message_id: sent.result.message_id });
  sendPhotos_(t, m.media, `<b>Photo for #${t.ticket_id}</b> · ${esc_(t.resident_name || 'Resident')}`);
  if (CFG.SEND_AUTO_RECEIPT) sendResidentUpdate_(t, 'receipt', '');
}

/* ---------- small helpers ---------- */

function out_(s) {
  return ContentService.createTextOutput(s);
}

/** True if this key was seen in the last 6 hours; records it otherwise. */
function seenBefore_(key) {
  const cache = CacheService.getScriptCache();
  if (cache.get(key)) return true;
  cache.put(key, '1', 21600);
  return false;
}

function joinLines_(a, b) {
  return [a, b].filter((x) => x !== '' && x != null).join('\n');
}

function truncate_(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function log_(level, where, detail) {
  console.log(level, where, detail);
  try {
    sheet_('Log', LOG_COLS).appendRow([new Date(), level, where, truncate_(detail, 45000)]);
  } catch (e) {
    console.error(e);
  }
}
