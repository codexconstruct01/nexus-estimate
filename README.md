# Nexus Estimate

An open-source contractor app that runs on your own computer: find work, takeoff, estimate, supplier quotes, bid leveling, proposal, contracts, submittals, purchasing, field reports, changes, billing and closeout. With a client CRM, email campaigns, self-filling data tables and team chat.

It does not create schedules.

## Quick start

You need [Node.js](https://nodejs.org) 24 or newer.

```bash
npm install
npm run dev
```

Open the web address shown in the terminal, usually http://localhost:5173 (or 5180 if that is taken). A fictional sample project is created on first run. Your data stays in `data/`, which git ignores.

## First steps

1. Open the sample project, or create your own.
2. **Takeoff**: upload a PDF, set the scale, then measure and count.
3. **Estimate**: price the quantities, using your pricing library.
4. **Company details**: add your name and postal address.
5. **Mailboxes**: add a test mailbox first. It sends nothing.
6. **Supplier quotes**: group materials, choose suppliers, launch the request.

## Optional parts

- **Schedule reader** (Python): [reader/README.md](reader/README.md)
- **AI takeoff through Claude** (Python): [mcp/README.md](mcp/README.md)
- **AI reading of contracts and mail**: off until you turn it on under Connections, with your own account. Text is then sent to the provider.

## Folders

| Folder | What it is |
|---|---|
| `src/` | Web app (React) |
| `server/` | Projects, takeoff and estimates (port 5174) |
| `desk/` | Quotes, contracts, billing, CRM, chat (port 5176); see [desk/README.md](desk/README.md) |
| `growth/` | Campaigns, tables and enrichment, run by the desk |
| `reader/`, `mcp/` | Optional Python parts |
| `website/` | Static product website; `node website/build.mjs` rebuilds it |

## Checks

```bash
npm run test:desk
npm run build
```

## Security

The app has no login and answers only this computer. Do not put ports 5173 to 5176 on the internet. Only port 5177, the pages for other companies, is made for that.

## License

[MIT](LICENSE). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Check every quantity and price yourself before you bid.
