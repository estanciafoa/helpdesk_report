# Community Helpdesk: WhatsApp (Gupshup) → Google Sheets → Telegram

```
Resident ──WhatsApp──▶ Gupshup ──callback──▶ Apps Script web app ──▶ Google Sheet (Tickets)
                                                     │
                                                     ▼
                         Telegram committee group: card for ticket #1001
                         [Acknowledge] [In progress] [Resolved]
                                                     │ a member taps
                                                     ▼
                  Sheet updated · card edited ("Seen by Ravi 10:42") ·
                  WhatsApp reply to the resident through Gupshup
```

- Tickets are numbered from #1001. Messages from the same resident within 15 minutes go into their open ticket (text, photo, location).
- The first person to tap a button wins. Later taps get "Already acknowledged by …".
- Every status change sends the resident a WhatsApp message: free-form within 24 h of their last message, otherwise the utility template.
- Every 15 minutes a trigger reminds the group about tickets nobody has acknowledged for 30 minutes or more.
- If several residents report the same problem, merge their tickets (see below). One tap then updates all of them.
- Group commands: `/open` lists open tickets, `/merge` and `/unmerge` join and separate tickets, `/myid` shows your Telegram ID, `/chatid` shows the group's ID.
- Every card has a **Reply on WhatsApp** link for custom replies (see below).

## Several residents, one problem
Send these in the committee group. Only people allowed to tap the buttons can use them.

| Command | What it does |
|---|---|
| `/merge 1001 1002 1003` | Merges #1002 and #1003 into #1001. The first number is the main ticket. |
| `/merge 1001` as a reply to a ticket card | Merges that ticket into #1001 |
| `/unmerge 1002`, or `/unmerge` as a reply to its card | Separates #1002 again |

- The main card lists everyone who reported the problem. Its buttons update every merged ticket, and each resident gets a WhatsApp message with their own request number. Someone with two merged tickets gets one message.
- Merged tickets lose their status buttons, leave `/open` and get no reminders. They stay in the sheet; `merged_into` holds the main ticket's number.
- If the main ticket is already acknowledged or in progress, newly merged residents are told so straight away.
- Follow-ups within `APPEND_WINDOW_MIN` appear under the main card. Later messages open a new ticket, as usual.
- Unmerging a ticket that was resolved through the main one reopens it as New. Tell the resident, who may have been told it was resolved.
- Resolved tickets cannot be merged.

## Custom replies from the helpdesk reply number
The **Reply on WhatsApp** link on each card opens `wa.me/<resident>` with "Hi Asha, this is the community helpdesk regarding your request #1001: " already typed. Finish the message and press Send. Replies sent this way are free and have no 24 h limit.

- The link sends from **whichever WhatsApp is on the device that opens it**. Open it on the helpdesk reply phone, or on a device linked to that number. The WhatsApp Business app allows up to 4 linked devices (WhatsApp Web or Desktop, or another phone). If a member opens it on their own phone, the message goes from their personal number.
- These messages are **not recorded** in the sheet. Also tap the matching status button.
- If the resident replies to the reply number, that reply does not reach this system.
- Residents will hear from two numbers. Consider saying so in `MSG.ack`, for example: "We may also contact you from +91 …".
- To turn the link off, set `WA_REPLY_LINK: false` in `Config.gs`. To change the pre-typed text, edit `MSG.manualReply`.

Cost: Apps Script, Sheets and the Telegram Bot API are free. You only pay Gupshup/Meta charges, which cover template messages sent outside the 24 h window.

## Files

| File | What it does |
|---|---|
| `Config.gs` | Settings and the WhatsApp message wording |
| `Main.gs` | Webhook entry point (`doPost`) and handling of incoming resident messages |
| `Gupshup.gs` | Reads Gupshup callbacks (v2 and Meta formats); sends text and template messages |
| `Telegram.gs` | Ticket cards, buttons and commands |
| `Tickets.gs` | Google Sheet storage |
| `Merge.gs` | `/merge` and `/unmerge` |
| `Setup.gs` | Functions you run once, the reminder trigger, and a polling fallback |
| `test/harness.js` | Local test with simulated Google services: `node test/harness.js .` (do not paste it into Apps Script) |

## Setup (about 20 minutes)

### 1. Sheet and script
1. Create a Google Sheet, for example *Helpdesk*. Use a community Google account, not a personal one.
2. In the sheet, open **Extensions → Apps Script**. Create one script file per `.gs` file here, using the same names, and paste in the contents. Under **Project Settings**, tick *Show "appsscript.json"* and replace that file with the one here.
   (Alternatively, run `clasp push` from this folder.)

### 2. Script Properties (Project Settings → Script Properties)

| Property | Value |
|---|---|
| `GUPSHUP_API_KEY` | Gupshup dashboard → your profile/API key |
| `GUPSHUP_APP_NAME` | Your Gupshup app name (`src.name`) |
| `GUPSHUP_SOURCE_NUMBER` | Helpdesk number with country code, digits only, e.g. `919876543210` |
| `GUPSHUP_UPDATE_TEMPLATE_ID` | *(optional, recommended)* ID of the approved template described below |
| `TELEGRAM_BOT_TOKEN` | From @BotFather |
| `TELEGRAM_CHAT_ID` | Fill in at step 5 |
| `WEB_APP_URL` | Fill in at step 4 |
| `TEST_PHONE` | *(optional)* your own WhatsApp number, for `testGupshup` |

`WEBHOOK_SECRET` and `LAST_TICKET_ID` are created automatically.

### 3. Run `setup`
Choose `setup` in the editor and click ▶ Run, then grant access when asked. This creates the **Tickets**, **Committee** and **Log** sheets and the reminder trigger.

### 4. Deploy as a web app
**Deploy → New deployment → Web app**. Set *Execute as*: **Me** and *Who has access*: **Anyone**. Copy the `/exec` URL into the `WEB_APP_URL` property, then run `printWebhookUrls` and keep the two URLs from the log.

> ⚠️ After any code change: **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. Without this, the URL keeps running the old code.

### 5. Telegram
1. In @BotFather, send `/newbot` and copy the token into `TELEGRAM_BOT_TOKEN`.
2. Run `connectTelegram`.
3. Create the committee group, add the bot, and send `/chatid` in the group. Copy the number (it starts with `-`) into `TELEGRAM_CHAT_ID`.
4. Run `testTelegram`. You should see a message in the group.
5. *(Optional, recommended)* To choose who may tap buttons: each member sends `/myid` and you add a row to the **Committee** sheet (`telegram_user_id`, `name`, `active`). The name you enter is shown on the ticket card in Telegram; residents do not see it. If the sheet is empty, any group member can act and their Telegram name is used.

### 6. Gupshup
1. In the Gupshup dashboard, open your app's **Webhook / Callback URL** setting and paste the *Gupshup callback URL* from step 4. Both the Gupshup v2 and the Meta payload formats are supported.
2. Create a **Utility** template, for example: `Hello {{1}}, update on your request {{2}}: {{3}}.` Once approved, put its ID in `GUPSHUP_UPDATE_TEMPLATE_ID`. It is used only when a committee member acts more than 24 h after the resident's last message. If you rename the parameters, change `sendResidentUpdate_` in `Gupshup.gs` to match.
3. From your phone, send the helpdesk number a message. A ticket row should appear and a card should arrive in Telegram. Tap **Acknowledge**; you should receive the WhatsApp reply.

## Settings in `Config.gs`
- `SEND_AUTO_RECEIPT: true` replies immediately with "Your request number is #1001".
- `APPEND_WINDOW_MIN`, `ESCALATE_AFTER_MIN` and `ESCALATE_REPEAT_MIN` set the timings.
- `MSG` holds the wording of every WhatsApp reply.

## Known limits and troubleshooting
- **302 redirect:** Apps Script answers webhooks with a redirect. The code still runs, but some senders log it as an error and send the message again. Repeated deliveries are ignored (keyed by message ID or update ID). If Telegram taps arrive late, run `telegramWebhookInfo`. If it shows a growing `pending_update_count`, run `switchTelegramToPolling`; taps then take up to about 1 minute. If Gupshup marks the callback as failing, check its delivery logs. If it keeps retrying or disables the callback, put a small relay in front (for example a free Cloudflare Worker that forwards to the script and returns 200).
- **Gupshup API version:** this code uses the self-serve API (`api.gupshup.io/wa/api/v1`). If your account is on Gupshup's Partner/V3 API, change `gsPost_`, `gsSendText_` and `gsSendTemplate_`.
- **Media:** with the v2 format, Gupshup sends a media URL, and the card links to it. Photos are also shown inline, as a reply to the card. Some media URLs expire after a while; the inline photos stay. Videos, voice notes and documents are links only.
- **Quotas:** consumer accounts get about 20,000 `UrlFetch` calls a day, which is plenty for a community. Google Sheets works well up to a few thousand tickets a year. Archive older rows to another sheet once a year.
- **Errors** go to the **Log** sheet.
- **Privacy:** the sheet holds residents' phone numbers and complaints. Share it only with committee members.
