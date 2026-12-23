/**
 * Google Sheet storage. Sheets: Tickets, Committee, Log.
 * Do not reorder columns. Sorting/filtering rows in the sheet is fine.
 */
const TICKET_COLS = [
  'ticket_id', 'status', 'received_at', 'last_inbound_at', 'resident_phone', 'resident_name',
  'message', 'media', 'wa_message_ids', 'tg_message_id',
  'ack_by', 'ack_at', 'progress_by', 'progress_at', 'resolved_by', 'resolved_at', 'last_reminder_at',
  'merged_into',
];
const COMMITTEE_COLS = ['telegram_user_id', 'name', 'active'];
const LOG_COLS = ['time', 'level', 'where', 'detail'];

function ss_() {
  const id = prop_('SPREADSHEET_ID', true);
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name, cols) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(cols);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols.length).setFontWeight('bold');
  }
  return sh;
}

function ticketsSheet_() {
  return sheet_('Tickets', TICKET_COLS);
}

function rowToTicket_(row, rowIndex) {
  const t = { _row: rowIndex };
  TICKET_COLS.forEach((c, i) => (t[c] = row[i]));
  t.resident_phone = String(t.resident_phone);
  return t;
}

function allTickets_() {
  const sh = ticketsSheet_();
  const n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, TICKET_COLS.length).getValues()
    .map((r, i) => rowToTicket_(r, i + 2))
    .filter((t) => t.ticket_id !== '');
}

function getTicket_(id) {
  const sh = ticketsSheet_();
  if (sh.getLastRow() < 2) return null;
  const cell = sh.getRange(2, 1, sh.getLastRow() - 1, 1)
    .createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!cell) return null;
  const r = cell.getRow();
  return rowToTicket_(sh.getRange(r, 1, 1, TICKET_COLS.length).getValues()[0], r);
}

/** Call while holding the script lock. */
function nextTicketId_() {
  const p = PropertiesService.getScriptProperties();
  const n = Number(p.getProperty('LAST_TICKET_ID') || 1000) + 1;
  p.setProperty('LAST_TICKET_ID', String(n));
  return n;
}

/** Call while holding the script lock. */
function createTicket_(m) {
  const sh = ticketsSheet_();
  const t = {
    ticket_id: nextTicketId_(),
    status: STATUS.NEW,
    received_at: m.at,
    last_inbound_at: m.at,
    resident_phone: m.phone,
    resident_name: m.name,
    message: truncate_(m.text, 45000),
    media: m.media,
    wa_message_ids: m.id,
  };
  sh.appendRow(TICKET_COLS.map((c) => (t[c] == null ? '' : t[c])));
  t._row = sh.getLastRow();
  TICKET_COLS.forEach((c) => { if (t[c] == null) t[c] = ''; });
  return t;
}

/** Writes only the given fields, so concurrent updates to other cells are kept. */
function updateTicket_(t, fields) {
  const sh = ticketsSheet_();
  // Rows may have been sorted by a person since t was read; locate it again.
  const cur = sh.getRange(t._row, 1).getValue();
  if (String(cur) !== String(t.ticket_id)) {
    const fresh = getTicket_(t.ticket_id);
    if (!fresh) throw new Error('Ticket row vanished: #' + t.ticket_id);
    t._row = fresh._row;
  }
  const cols = Object.keys(fields).map((k) => {
    const c = TICKET_COLS.indexOf(k);
    if (c < 0) throw new Error('Unknown ticket field ' + k);
    return c;
  }).sort((x, y) => x - y);
  // Neighbouring columns go in one write, which is faster than cell by cell.
  for (let i = 0; i < cols.length;) {
    let j = i + 1;
    while (j < cols.length && cols[j] === cols[j - 1] + 1) j++;
    const run = cols.slice(i, j);
    sh.getRange(t._row, run[0] + 1, 1, run.length).setValues([run.map((c) => fields[TICKET_COLS[c]])]);
    i = j;
  }
  Object.assign(t, fields);
}

function findRecentOpenTicket_(phone, minutes) {
  const cutoff = Date.now() - minutes * 60000;
  const list = allTickets_();
  for (let i = list.length - 1; i >= 0; i--) {
    const t = list[i];
    if (t.resident_phone === phone && t.status !== STATUS.RESOLVED &&
        t.last_inbound_at && new Date(t.last_inbound_at).getTime() >= cutoff) {
      return t;
    }
  }
  return null;
}

function lastInboundForPhone_(phone, all) {
  let last = 0;
  (all || allTickets_()).forEach((t) => {
    if (t.resident_phone === String(phone) && t.last_inbound_at) {
      last = Math.max(last, new Date(t.last_inbound_at).getTime());
    }
  });
  return last ? new Date(last) : null;
}

function ticketHasWaId_(waId) {
  const sh = ticketsSheet_();
  if (sh.getLastRow() < 2) return false;
  const col = TICKET_COLS.indexOf('wa_message_ids') + 1;
  return !!sh.getRange(2, col, sh.getLastRow() - 1, 1)
    .createTextFinder(String(waId)).findNext();
}
