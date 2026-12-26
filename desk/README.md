# The desk

Supplier quotes, contracts, everything after the schedule, the client CRM, and the pages other companies see. A local Node service (port 5176) next to the
Nexus API, because the Rust API cannot be rebuilt without its toolchain. It reads and writes projects and estimates only
through that API and keeps its own data.

| | |
|---|---|
| Start | With the app (`npm run dev`), or alone with `npm run dev:desk` |
| Tests | `npm run test:desk`. Throwaway data, a fake API, fake mail, and a stand-in for Claude |
| Data | `data/desk.db`, attachments in `data/desk-files/`, the password key in `data/desk-secret.key`; Growth in `data/growth/` with its own keys |
| Ports | 5176 for the app. 5177 (`PUBLIC_PORT`) for other companies' pages, see below. Also `DESK_PORT`, `API_PORT`, `WEB_PORT`, and `NEXUS_DATA_DIR` for the data folder |

Keep `desk-secret.key` and `data/growth/` with your backups: without it, mailbox passwords must be typed again.

## Where the code comes from

| File | Source |
|---|---|
| `lib/template.js`, `lib/mailer.js`, `lib/security.js`, `engine/scheduler.js`, `engine/inbound.js`, `engine/imap.js`, campaign tables | Loam (`SIOS Team/Loam`), `server/outreach` and migration 005 |
| `lib/classify.js` | Loam's fallback reply sorting, rewritten for quotes. Fixed rules, no AI |
| `engine/tracking.js`, `lib/web.js` | Loam: open and click tracking, reading company websites |
| `lib/chat.js`, `routes/chat.js` | NexusChat: channels, private talks, threads, reactions, pins, search. Rewritten for this database |
| `lib/sign.js` | NexusERP Sign: signers in order, a record that shows any later change, the signed PDF with its certificate |
| `routes/manage.js` | Idea of the five contract phases: a public video |
| `routes/crm.js` | Ideas for boards, typed fields, trigger tags and quiet quotes: a public video |

Changed from Loam: an email is marked "sending" before it leaves, so a crash cannot send it twice; a failing address is
tried three times; filled-in values are never treated as template text; replies are sorted without the quoted email.

## Growth: campaigns, tables, finding companies

Growth (the user's own Clay and Smartlead alternative) is part of this code: its server in `growth/server`, its screens in
`src/growth`. It runs inside this service, not next to it, with its data in `data/growth/`. `growth.js` starts it and joins the two:

- **Mailboxes** are connected on one page, `/mailboxes`. `growth.js` copies them, encrypted, to the desk's own table, with the same ids. Quote requests, orders and notices use them.
- **Daily limit and gap** count what both sides sent.
- **Do not contact** is one list. Unsubscribing from a campaign also stops quote requests, and the other way round.
- **Campaigns** (`/campaigns`) lists quote requests and customer campaigns. Quote requests keep their own engine here: material lists, bid date, workflow canvas. Tables, workflows and agents use the same campaigns; Loam's older sequencer is not used.
- **Tables**: suppliers and clients go to a table and back (`routes/growth.js`). Only gaps are filled in Nexus; nothing is overwritten.
- `growth/server/nexus.js` holds every hook between the two.

Changed from the original: no sign-in (this computer only), no credits to buy, no invented data (demo people, simulated opens and
replies, simulated phone calls), an email is claimed before it leaves, no tracking or unsubscribe links until Nexus has a public
address, the postal address in every campaign email, and a campaign with unfinished [notes] cannot start.

## Pages for other companies

`public.js` listens on its own port and is the only part a tunnel may point to. It serves project pages (`/p/key`), signing
(`/sign/key`), the enquiry page (`/ask/key`) and tracked links. Each address holds a long random key; there is no list and no
route into the app. Team members without Nexus get the chat on their phone at `/team/key`. Of Growth it serves opens, clicks and unsubscribing
(`/outreach`) and data sent into a table (`/hooks/key`), nothing else.

## Claude

`lib/ai.js` reads contracts, client letters and enquiries, through Claude Code on this computer (`claude auth login` once) or the
Claude API with a key. Off by default. It has no tools, gets the text as material and not as instructions, and returns a form.
Every quote it gives is searched for in the document; a quote that is not there is marked, and a change whose words are not in
the letter is dropped. It never sends anything. The one exception is the enquiry page, where answering can be switched on.

## Rules that must stay true

- A contract review, a change, a notice, an order, a signature request and a pay application each wait for a person.
- A pay application can only be submitted when its lines add up to the contract, and no line goes over 100%.
- A tag moves a deal forward only. Claude cannot set the tags that are kept for the team.
- `public.js` shows a company its own records, never a draft, and checks every file and record against its page.

- No quote request is sent until a person launches a campaign and confirms the number of suppliers.
- A test mailbox never opens a network connection. Test and real emails cannot mix in one campaign.
- Anyone who asks to be removed is never emailed again, from any project.
- Nothing goes out after the bid date, outside the sending hours, or while the project cannot be read.
- A missing price is shown as missing, never counted as zero.
- Only the app on this computer can call the service (`server.js` checks the origin and host).
- Only these mails are copied out of a mailbox: answers to what was sent, mail from client addresses written on a contract, and mail from customers in the CRM.

## Not included

- Making the schedule.
- Automatic lien notice deadlines: they depend on the state, so the date is entered by hand.
- Bid sites behind a login. SAM.gov needs a free key; other sites can be added when they offer an RSS feed.
- Text recognition for scanned contracts.
