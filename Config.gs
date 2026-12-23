/**
 * Settings you may change.
 * Secrets (API keys, tokens) do NOT go here: put them in
 * Project Settings → Script Properties (see README.md).
 */
const CFG = {
  TIMEZONE: 'Asia/Kolkata',

  // Further messages from the same resident within this many minutes join their
  // open ticket instead of opening a new one (e.g. "Lift not working" + a photo).
  APPEND_WINDOW_MIN: 15,

  // Remind the Telegram group about tickets nobody has acknowledged.
  ESCALATE_AFTER_MIN: 30,
  ESCALATE_REPEAT_MIN: 60,

  // WhatsApp lets you reply free-form for 24h after the resident's last message.
  // After that a pre-approved template is required. Small safety margin here.
  SERVICE_WINDOW_HOURS: 23.5,

  // Send the resident an instant "we received it" reply with the ticket number.
  SEND_AUTO_RECEIPT: false,

  // Add a "Reply on WhatsApp" link to every Telegram card. It opens WhatsApp
  // with MSG.manualReply pre-typed, to be sent from the helpdesk reply number
  // (WhatsApp Business app, free, no 24h limit). Not recorded in the sheet:
  // also tap the matching status button.
  WA_REPLY_LINK: true,

  // Free-form WhatsApp texts (used inside the 24h window).
  MSG: {
    manualReply: (t) =>
      `Hi ${firstName_(t)}, this is the community helpdesk regarding your request #${t.ticket_id}: `,
    receipt: (t) =>
      `Hi ${firstName_(t)}, thanks for writing to us! We've received your message, and your request number is #${t.ticket_id}.`,
    ack: (t) =>
      `Hi ${firstName_(t)}, thanks for letting us know. The committee has seen your request #${t.ticket_id}, and we'll keep you posted.`,
    progress: (t) =>
      `Hi ${firstName_(t)}, good news! Work on your request #${t.ticket_id} is now under way. We'll let you know once it's done.`,
    resolved: (t) =>
      `Hi ${firstName_(t)}, your request #${t.ticket_id} is now marked as resolved. If anything still isn't right, just message us here and we'll be happy to help.`,
  },

  // Third parameter of the template used outside the 24h window.
  // Template text (create in Gupshup, category UTILITY):
  //   "Hello {{1}}, update on your request {{2}}: {{3}}."
  TEMPLATE_STATUS: {
    receipt: 'Received',
    ack: 'Seen by the committee',
    progress: 'Work in progress',
    resolved: 'Resolved',
  },
};

const STATUS = {
  NEW: 'NEW',
  ACK: 'ACKNOWLEDGED',
  PROGRESS: 'IN_PROGRESS',
  RESOLVED: 'RESOLVED',
};

const STATUS_LABEL = {
  NEW: 'New',
  ACKNOWLEDGED: 'Acknowledged',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Resolved',
};

function prop_(key, optional) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v && !optional) throw new Error('Missing Script Property: ' + key);
  return v || '';
}

function firstName_(t) {
  return String(t.resident_name || 'Resident').trim().split(/\s+/)[0];
}
