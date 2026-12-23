/**
 * Telegram bot: posts each ticket as a card in the committee group, with buttons.
 * Buttons: Acknowledge → In progress → Resolved.
 * Each tap updates the sheet, edits the card and sends the resident a WhatsApp message.
 * Commands: /chatid, /myid, /open, /merge, /unmerge (see Merge.gs)
 */

function tg_(method, payload) {
  const res = UrlFetchApp.fetch(
    'https://api.telegram.org/bot' + prop_('TELEGRAM_BOT_TOKEN') + '/' + method, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload || {}),
      muteHttpExceptions: true,
    });
  let j;
  try {
    j = JSON.parse(res.getContentText());
  } catch (e) {
    j = { ok: false, description: res.getContentText() };
  }
  if (!j.ok && !/message is not modified/.test(j.description || '')) {
    log_('ERROR', 'telegram ' + method, j.description);
  }
  return j;
}

function handleTelegramUpdate_(u) {
  if (u.callback_query) return handleCallback_(u.callback_query);

  const msg = u.message;
  if (!msg || !msg.text) return;
  const cmd = msg.text.trim().split(/[\s@]/)[0].toLowerCase();
  const reply = (text) => tg_('sendMessage', {
    chat_id: msg.chat.id, text: text, parse_mode: 'HTML',
    reply_parameters: replyTo_(msg.message_id),
  });

  if (cmd === '/chatid') return reply(`This chat's ID: <code>${msg.chat.id}</code>`);
  if (cmd === '/myid') {
    return reply(`Your Telegram user ID: <code>${msg.from.id}</code>`);
  }
  if (String(msg.chat.id) !== prop_('TELEGRAM_CHAT_ID', true)) return;
  if (cmd === '/merge' || cmd === '/unmerge') return handleMergeCommand_(cmd, msg, reply);
  if (cmd === '/open') {
    const all = allTickets_();
    const open = all.filter((t) => t.status !== STATUS.RESOLVED && !t.merged_into);
    if (!open.length) return reply('No open tickets.');
    return reply(open.slice(-30).map((t) => {
      const more = mergedTickets_(t.ticket_id, all).length;
      return `<b>#${t.ticket_id}</b> ${STATUS_LABEL[t.status] || t.status} · ${esc_(t.resident_name || '')}` +
        (more ? ` +${more} more` : '') + ' · ' +
        esc_(truncate_(displayText_(t.message).split('\n')[0], 60));
    }).join('\n'));
  }
}

function handleCallback_(cq) {
  const answer = (text) => tg_('answerCallbackQuery', { callback_query_id: cq.id, text: text });
  const parts = String(cq.data || '').split(':');
  const act = parts[0];
  const id = Number(parts[1]);

  const who = committeeName_(cq.from);
  if (!who) return answer('You are not on the committee list.');

  let t;
  let kind;
  let all;
  let notify;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    all = allTickets_();
    t = all.find((x) => Number(x.ticket_id) === id);
    if (!t) return answer('Ticket not found.');
    if (t.merged_into) return answer(`Merged into #${t.merged_into}. Use the buttons on that card.`);
    const now = new Date();
    const f = {};
    if (act === 'ack') {
      if (t.status !== STATUS.NEW) return answer(`Already acknowledged by ${t.ack_by}.`);
      Object.assign(f, { status: STATUS.ACK, ack_by: who, ack_at: now });
      kind = 'ack';
    } else if (act === 'prog') {
      if (t.status === STATUS.PROGRESS || t.status === STATUS.RESOLVED) {
        return answer(`Already ${STATUS_LABEL[t.status]}.`);
      }
      Object.assign(f, { status: STATUS.PROGRESS, progress_by: who, progress_at: now });
      kind = 'progress';
    } else if (act === 'done') {
      if (t.status === STATUS.RESOLVED) return answer(`Already resolved by ${t.resolved_by}.`);
      Object.assign(f, { status: STATUS.RESOLVED, resolved_by: who, resolved_at: now });
      kind = 'resolved';
    } else {
      return answer('Unknown action.');
    }
    if (!t.ack_by) Object.assign(f, { ack_by: who, ack_at: now });
    updateTicket_(t, f);
    notify = onePerPhone_([t, ...syncMerged_(t, mergedTickets_(id, all))]);
    SpreadsheetApp.flush(); // others must see the change once the lock is free
  } finally {
    lock.releaseLock();
  }

  // Answer first: Telegram's button keeps spinning until this call. The rest is slower,
  // and a Telegram problem must not stop the residents from being told.
  const quietly = (fn) => {
    try {
      fn();
    } catch (e) {
      log_('ERROR', 'handleCallback_', safeErr_(e));
    }
  };
  quietly(() => answer(notify.length === 1
    ? 'Saved. The resident is being notified on WhatsApp.'
    : `Saved. ${notify.length} residents are being notified on WhatsApp.`));
  quietly(() => refreshCard_(t, all));
  const failed = notifyResidents_(notify, kind, who, all);
  if (failed.length) {
    tg_('sendMessage', {
      chat_id: prop_('TELEGRAM_CHAT_ID'),
      text: notSentText_(failed),
      parse_mode: 'HTML',
      reply_parameters: replyTo_(t.tg_message_id),
    });
  }
}

/** Display name of a committee member, or null if not allowed to act. */
function committeeName_(from) {
  const fallback = [from.first_name, from.last_name].filter(Boolean).join(' ') ||
    from.username || String(from.id);
  const sh = sheet_('Committee', COMMITTEE_COLS);
  const n = sh.getLastRow();
  if (n < 2) return fallback; // empty list: everyone in the group may act
  const rows = sh.getRange(2, 1, n - 1, COMMITTEE_COLS.length).getValues();
  const r = rows.find((row) => String(row[0]).trim() === String(from.id));
  if (!r) return null;
  if (r[2] === false || String(r[2]).trim().toUpperCase() === 'FALSE') return null;
  return String(r[1] || '').trim() || fallback;
}

/* ---------- ticket card ---------- */

/** `merged`: the tickets merged into this one. */
function cardText_(t, merged) {
  const title = t.merged_into ? `Merged into #${t.merged_into}` : STATUS_LABEL[t.status] || t.status;
  const lines = [
    `<b>${title}  ·  #${t.ticket_id}</b>`,
    '',
    `Name: <b>${esc_(t.resident_name || 'Resident')}</b>`,
    `Phone: +${esc_(t.resident_phone)}`,
    `Received: ${fmt_(t.received_at)}`,
    '',
    '<b>Message</b>',
    quote_(t.message, 2500), // leaves room for the rest within Telegram's 4096 characters
  ];
  const media = mediaLinks_(t.media);
  if (media) lines.push('', '<b>Attachments</b>', media);
  // The main ticket's card shows the progress; this one would go out of date.
  if (t.merged_into) return lines.concat('', `See #${t.merged_into} for progress.`).join('\n');
  if (merged.length) {
    const shown = merged.slice(0, 20)
      .map((x) => `${esc_(truncate_(x.resident_name || 'Resident', 40))} (#${x.ticket_id})`);
    if (merged.length > 20) shown.push(`and ${merged.length - 20} more`);
    lines.push('', '<b>Also reported by</b>', shown.join(', '));
  }
  const trail = [];
  if (t.ack_by) trail.push(`Seen by ${esc_(t.ack_by)} · ${fmt_(t.ack_at)}`);
  if (t.progress_by) trail.push(`In progress: ${esc_(t.progress_by)} · ${fmt_(t.progress_at)}`);
  if (t.resolved_by) trail.push(`Resolved by ${esc_(t.resolved_by)} · ${fmt_(t.resolved_at)}`);
  if (trail.length) lines.push('', '<b>History</b>', ...trail);
  return lines.join('\n');
}

function keyboard_(t) {
  const b = (text, act) => ({ text: text, callback_data: act + ':' + t.ticket_id });
  let rows;
  switch (t.merged_into ? '' : t.status) { // a merged ticket has no status buttons
    case STATUS.NEW:
      rows = [[b('Acknowledge', 'ack')], [b('In progress', 'prog'), b('Resolved', 'done')]];
      break;
    case STATUS.ACK:
      rows = [[b('In progress', 'prog'), b('Resolved', 'done')]];
      break;
    case STATUS.PROGRESS:
      rows = [[b('Resolved', 'done')]];
      break;
    default:
      rows = [];
  }
  if (CFG.WA_REPLY_LINK) rows.push([{ text: 'Reply on WhatsApp', url: waReplyLink_(t) }]);
  return { inline_keyboard: rows };
}

/**
 * Click-to-chat link: opens WhatsApp on the tapping device with the reply pre-typed.
 * It sends from whichever WhatsApp that device has, so open it on the helpdesk
 * reply phone or a device linked to that number.
 */
function waReplyLink_(t) {
  return 'https://wa.me/' + String(t.resident_phone).replace(/\D/g, '') +
    '?text=' + encodeURIComponent(CFG.MSG.manualReply(t));
}

function postCard_(t) {
  return tg_('sendMessage', {
    chat_id: prop_('TELEGRAM_CHAT_ID'),
    text: cardText_(t, []),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: keyboard_(t),
  });
}

/**
 * Shows each image in `media` inline, as a reply to the ticket card.
 * The file is uploaded to Telegram, so it stays visible after Gupshup's link expires.
 * `caption` is Telegram HTML, at most 1024 visible characters.
 * Never throws. Returns true only if there was an image and every image was sent.
 */
function sendPhotos_(t, media, caption) {
  let sentCount = 0;
  let failed = false;
  String(media || '').split('\n').forEach((line) => {
    const m = line.match(/^image (https?:\/\/\S+)$/);
    if (!m) return;
    try {
      const res = UrlFetchApp.fetch(m[1], { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) throw new Error('image download: HTTP ' + res.getResponseCode());
      const payload = {
        chat_id: prop_('TELEGRAM_CHAT_ID'),
        photo: res.getBlob().setName('photo.jpg'),
        caption: caption,
        parse_mode: 'HTML',
      };
      const reply = replyTo_(t.tg_message_id);
      if (reply) payload.reply_parameters = JSON.stringify(reply);
      // A Blob in the payload makes UrlFetchApp send multipart/form-data.
      const sent = UrlFetchApp.fetch(
        'https://api.telegram.org/bot' + prop_('TELEGRAM_BOT_TOKEN') + '/sendPhoto',
        { method: 'post', payload: payload, muteHttpExceptions: true });
      if (sent.getResponseCode() !== 200) throw new Error('sendPhoto: ' + sent.getContentText());
      sentCount++;
    } catch (e) {
      failed = true;
      log_('ERROR', 'sendPhotos_', safeErr_(e));
    }
  });
  return sentCount > 0 && !failed;
}

/** `all` (from allTickets_) avoids reading the sheet again. */
function refreshCard_(t, all) {
  if (!t.tg_message_id) return null;
  return tg_('editMessageText', {
    chat_id: prop_('TELEGRAM_CHAT_ID'),
    message_id: Number(t.tg_message_id),
    text: cardText_(t, t.merged_into ? [] : mergedTickets_(t.ticket_id, all)),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: keyboard_(t),
  });
}

/* ---------- formatting helpers ---------- */

function esc_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmt_(d) {
  return d ? Utilities.formatDate(new Date(d), CFG.TIMEZONE, 'dd MMM, HH:mm') : '';
}

const MEDIA_LABEL = {
  image: 'Photo', video: 'Video', audio: 'Audio', voice: 'Voice note',
  file: 'Document', document: 'Document', sticker: 'Sticker', location: 'Map',
};

/** Message text for display: "[image]" placeholders become "Photo". */
function displayText_(message) {
  return String(message == null ? '' : message).replace(/^(— )?\[(\w+)\]$/gm,
    (all, dash, kind) => (MEDIA_LABEL[kind] ? (dash || '') + MEDIA_LABEL[kind] : all));
}

/** The resident's words as a Telegram quote block, set apart from our own labels. */
function quote_(message, max) {
  return `<blockquote>${esc_(truncate_(displayText_(message), max))}</blockquote>`;
}

/**
 * media column holds lines like "image https://...".
 * Returns one line of links: "Photo 1  ·  Photo 2  ·  Document".
 */
function mediaLinks_(media) {
  const items = String(media || '').split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf(' ');
    const kind = i > 0 ? line.slice(0, i) : '';
    return { label: MEDIA_LABEL[kind] || 'Attachment', url: i > 0 ? line.slice(i + 1) : line };
  });
  const seen = {};
  return items.map((x) => {
    seen[x.label] = (seen[x.label] || 0) + 1;
    const many = items.filter((y) => y.label === x.label).length > 1;
    return `<a href="${esc_(x.url)}">${x.label}${many ? ' ' + seen[x.label] : ''}</a>`;
  }).join('  ·  ');
}

/** Error text for the log. Fetch errors can quote the URL, which contains the bot token. */
function safeErr_(e) {
  return String((e && e.stack) || e).replace(/bot\d+:[\w-]+/g, 'bot<token>');
}

function replyTo_(messageId) {
  return messageId ? { message_id: Number(messageId), allow_sending_without_reply: true } : undefined;
}
