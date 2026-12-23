/**
 * Gupshup WhatsApp API (self-serve, api.gupshup.io/wa/api/v1).
 * Handles both callback formats Gupshup can send: its own "v2" format
 * and the "Meta" (Cloud API) format.
 */

/** Returns [{id, phone, name, text, media, at}] for each resident message in the callback. */
function parseGupshupInbound_(body) {
  const out = [];

  // Gupshup v2 format
  if (body.type === 'message' && body.payload) {
    const p = body.payload;
    const inner = p.payload || {};
    const sender = p.sender || {};
    out.push(normalise_({
      id: p.id,
      phone: sender.phone || p.source,
      name: sender.name,
      type: p.type,
      text: inner.text,
      caption: inner.caption,
      url: inner.url,
      lat: inner.latitude,
      lng: inner.longitude,
      title: inner.title,
      at: body.timestamp ? new Date(Number(body.timestamp)) : new Date(),
    }));
  }

  // Meta (Cloud API) format
  (body.entry || []).forEach((entry) => {
    (entry.changes || []).forEach((change) => {
      const v = change.value || {};
      const names = {};
      (v.contacts || []).forEach((c) => (names[c.wa_id] = c.profile && c.profile.name));
      (v.messages || []).forEach((m) => {
        const part = m[m.type] || {};
        out.push(normalise_({
          id: m.id,
          phone: m.from,
          name: names[m.from],
          type: m.type,
          text: m.text && m.text.body,
          caption: part.caption,
          url: part.link || part.url,
          lat: part.latitude,
          lng: part.longitude,
          title: (m.interactive && (m.interactive.button_reply || m.interactive.list_reply || {}).title) ||
            (m.button && m.button.text),
          at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
        }));
      });
    });
  });

  return out.filter((m) => m.id && m.phone);
}

function normalise_(r) {
  let text = r.text || '';
  let media = '';
  switch (r.type) {
    case 'text':
      break;
    case 'image':
    case 'video':
    case 'audio':
    case 'voice':
    case 'file':
    case 'document':
    case 'sticker':
      text = r.caption || `[${r.type}]`;
      media = r.url ? `${r.type} ${r.url}` : '';
      break;
    case 'location':
      text = `Location: ${r.lat}, ${r.lng}`;
      media = `location https://maps.google.com/?q=${r.lat},${r.lng}`;
      break;
    case 'contact':
    case 'contacts':
      text = '[contact card]';
      break;
    default:
      text = r.text || r.title || `[${r.type || 'message'}]`;
  }
  return {
    id: String(r.id || ''),
    phone: String(r.phone || '').replace(/\D/g, ''),
    name: r.name || '',
    text: text,
    media: media,
    at: r.at,
  };
}

/* ---------- sending ---------- */

function gsPost_(path, payload) {
  const res = UrlFetchApp.fetch('https://api.gupshup.io/wa/api/v1/' + path, {
    method: 'post',
    headers: { apikey: prop_('GUPSHUP_API_KEY') },
    payload: Object.assign({
      channel: 'whatsapp',
      source: prop_('GUPSHUP_SOURCE_NUMBER'),
      'src.name': prop_('GUPSHUP_APP_NAME'),
    }, payload),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code >= 300) {
    log_('ERROR', 'gupshup ' + path, code + ' ' + text);
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return { raw: text };
  }
}

function gsSendText_(phone, text) {
  return gsPost_('msg', {
    destination: phone,
    message: JSON.stringify({ type: 'text', text: text }),
  });
}

function gsSendTemplate_(phone, templateId, params) {
  return gsPost_('template/msg', {
    destination: phone,
    template: JSON.stringify({ id: templateId, params: params }),
  });
}

/**
 * Tell the resident about a ticket change. Free-form text inside the 24h window,
 * otherwise the utility template (if configured). Returns null if nothing was sent.
 * `all` (from allTickets_) avoids reading the sheet again.
 */
function sendResidentUpdate_(t, kind, by, all) {
  const last = lastInboundForPhone_(t.resident_phone, all);
  const ageH = last ? (Date.now() - new Date(last).getTime()) / 3600000 : Infinity;

  if (ageH < CFG.SERVICE_WINDOW_HOURS) {
    return gsSendText_(t.resident_phone, CFG.MSG[kind](t, by));
  }
  const tpl = prop_('GUPSHUP_UPDATE_TEMPLATE_ID', true);
  if (tpl) {
    return gsSendTemplate_(t.resident_phone, tpl,
      [firstName_(t), '#' + t.ticket_id, CFG.TEMPLATE_STATUS[kind]]);
  }
  log_('WARN', 'sendResidentUpdate_',
    `#${t.ticket_id}: outside the 24h window and GUPSHUP_UPDATE_TEMPLATE_ID is not set; resident not notified`);
  return null;
}
