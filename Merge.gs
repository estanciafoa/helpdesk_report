/**
 * Merging tickets: several residents reporting the same problem.
 * Each resident keeps their own ticket row; its merged_into column holds the main ticket's number.
 * Status buttons exist only on the main card, and a tap there updates every merged ticket too.
 *   /merge 1001 1002 1003   merges #1002 and #1003 into #1001 (the first number is the main one)
 *   /merge 1001             as a reply to another ticket's card: merges that ticket into #1001
 *   /unmerge 1002           separates #1002 again (or reply /unmerge to its card)
 */

const STATUS_RANK = { NEW: 0, ACKNOWLEDGED: 1, IN_PROGRESS: 2, RESOLVED: 3 };
const STATUS_MSG_KIND = { ACKNOWLEDGED: 'ack', IN_PROGRESS: 'progress', RESOLVED: 'resolved' };

/** Tickets merged into this one. `all` (from allTickets_) avoids reading the sheet again. */
function mergedTickets_(id, all) {
  return (all || allTickets_()).filter((t) => Number(t.merged_into) === Number(id));
}

/**
 * Brings merged tickets that are behind `main` up to its status; never moves one back.
 * Returns the tickets changed. Call while holding the script lock.
 */
function syncMerged_(main, children) {
  return children.filter((c) => {
    if (STATUS_RANK[c.status] >= STATUS_RANK[main.status]) return false;
    const f = { status: main.status };
    ['ack', 'progress', 'resolved'].forEach((step) => {
      if (main[step + '_by'] && !c[step + '_by']) {
        f[step + '_by'] = main[step + '_by'];
        f[step + '_at'] = main[step + '_at'];
      }
    });
    updateTicket_(c, f);
    return true;
  });
}

/** One ticket per phone number, so nobody gets the same update twice. */
function onePerPhone_(tickets, skipPhone) {
  const seen = {};
  if (skipPhone) seen[skipPhone] = true;
  return tickets.filter((t) => {
    if (seen[t.resident_phone]) return false;
    return (seen[t.resident_phone] = true);
  });
}

/** Sends each resident the update. One failure does not stop the others; returns the failed tickets. */
function notifyResidents_(tickets, kind, by, all) {
  return tickets.filter((t) => {
    try {
      return !sendResidentUpdate_(t, kind, by, all);
    } catch (e) {
      log_('ERROR', 'notifyResidents_ #' + t.ticket_id, safeErr_(e));
      return true;
    }
  });
}

function notSentText_(failed) {
  return 'WhatsApp update <b>not sent</b> to ' +
    failed.map((t) => `${esc_(t.resident_name || 'Resident')} (#${t.ticket_id})`).join(', ') +
    '. See the Log sheet.';
}

/** Runs /merge or /unmerge. `reply` posts an answer to the command. */
function handleMergeCommand_(cmd, msg, reply) {
  const who = committeeName_(msg.from);
  if (!who) return reply('You are not on the committee list.');

  const usage = cmd === '/merge'
    ? 'Use <code>/merge 1001 1002 1003</code>. The first number is the main ticket.\n' +
      'Or reply to a ticket card with <code>/merge 1001</code>.'
    : 'Use <code>/unmerge 1002</code>, or reply <code>/unmerge</code> to a merged ticket\'s card.';
  const words = msg.text.trim().split(/[\s,]+/).slice(1).filter(Boolean);
  if (words.some((w) => !/^#?\d+$/.test(w))) return reply(usage);
  const ids = words.map((w) => Number(w.replace('#', ''))).filter((n, i, a) => a.indexOf(n) === i);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let result;
  try {
    ensureMergeColumn_();
    const all = allTickets_();
    const repliedTo = msg.reply_to_message && msg.reply_to_message.message_id;
    if (repliedTo && ids.length === (cmd === '/merge' ? 1 : 0)) {
      const card = all.find((t) => Number(t.tg_message_id) === Number(repliedTo));
      if (!card) return reply('That message is not a ticket card.\n' + usage);
      ids.push(Number(card.ticket_id));
    }
    result = cmd === '/merge' ? merge_(ids, all) : unmerge_(ids, all);
    SpreadsheetApp.flush(); // others must see the change once the lock is free
  } finally {
    lock.releaseLock();
  }
  if (result.usage) return reply(usage);
  if (result.error) return reply(result.error + '\nNothing was changed.');

  reply(result.text);
  result.refresh.forEach((t) => refreshCard_(t, result.all));
  const failed = notifyResidents_(result.notify, result.kind, who, result.all);
  if (failed.length) reply(notSentText_(failed));
}

/** Checks everything before changing anything. Call while holding the script lock. */
function merge_(ids, all) {
  if (ids.length < 2) return { usage: true };
  const byId = (id) => all.find((t) => Number(t.ticket_id) === id);
  const missing = ids.filter((id) => !byId(id));
  if (missing.length) return { error: `Ticket not found: ${missing.map((id) => '#' + id).join(', ')}.` };

  const main = byId(ids[0]);
  const dups = ids.slice(1).map(byId);
  if (main.merged_into) {
    return { error: `#${main.ticket_id} is itself merged into #${main.merged_into}. Use #${main.merged_into} as the main ticket.` };
  }
  if (main.status === STATUS.RESOLVED) return { error: `#${main.ticket_id} is already resolved.` };
  for (const d of dups) {
    if (d.merged_into) return { error: `#${d.ticket_id} is already merged into #${d.merged_into}.` };
    if (d.status === STATUS.RESOLVED) return { error: `#${d.ticket_id} is already resolved.` };
  }

  // Tickets already merged into a duplicate move to the new main ticket with it.
  const moved = [];
  dups.forEach((d) => moved.push(d, ...mergedTickets_(d.ticket_id, all)));
  moved.forEach((t) => updateTicket_(t, { merged_into: main.ticket_id }));
  const changed = syncMerged_(main, moved);
  return {
    all: all,
    text: `Merged ${moved.map((t) => '#' + t.ticket_id).join(', ')} into <b>#${main.ticket_id}</b>. ` +
      'Use the buttons on that card to update everyone.',
    refresh: [main, ...moved],
    notify: onePerPhone_(changed, main.resident_phone),
    kind: STATUS_MSG_KIND[main.status],
  };
}

/** Call while holding the script lock. */
function unmerge_(ids, all) {
  if (!ids.length) return { usage: true };
  const tickets = [];
  for (const id of ids) {
    const t = all.find((x) => Number(x.ticket_id) === id);
    if (!t) return { error: `Ticket not found: #${id}.` };
    if (!t.merged_into) return { error: `#${id} is not merged into another ticket.` };
    tickets.push(t);
  }
  const mains = all.filter((m) => tickets.some((t) => Number(t.merged_into) === Number(m.ticket_id)));
  const lines = tickets.map((t) => {
    const f = { merged_into: '' };
    // It can only have been resolved through the main ticket, so its own problem is still open.
    const reopen = t.status === STATUS.RESOLVED;
    if (reopen) {
      Object.assign(f, { status: STATUS.NEW, ack_by: '', ack_at: '', progress_by: '', progress_at: '',
        resolved_by: '', resolved_at: '' });
    }
    updateTicket_(t, f);
    return `<b>#${t.ticket_id}</b> is separate again (${STATUS_LABEL[t.status]}).` + (reopen
      ? ' It was reopened. The resident may have been told it was resolved, so please let them know.' : '');
  });
  return { all: all, text: lines.join('\n'), refresh: [...mains, ...tickets], notify: [] };
}

/** Sheets created before merging existed lack this column's header. */
function ensureMergeColumn_() {
  const cell = ticketsSheet_().getRange(1, TICKET_COLS.indexOf('merged_into') + 1);
  const v = cell.getValue();
  if (v === 'merged_into') return;
  if (v !== '') throw new Error(`Tickets sheet: the column after last_reminder_at must be free for merged_into, but it holds "${v}"`);
  cell.setValue('merged_into');
  cell.setFontWeight('bold');
}
