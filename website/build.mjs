// Builds the SIOS website into website/sios-site: plain HTML, CSS and JS that any web host can serve.
// Edit the text here, run `node website/build.mjs`, then upload the contents of sios-site.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'sios-site');
const SRC = path.join(HERE, 'src');
// Empties the folder instead of deleting it, so a server or an open window inside it does not stop the build.
if (fs.existsSync(OUT)) for (const f of fs.readdirSync(OUT)) fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f === 'config.js' || (f.endsWith('.txt') && f !== 'INTER-LICENSE.txt') || f === 'favicon.svg' || f === '.htaccess' ? f : `assets/${f}`));
const fonts = path.join(HERE, '..', 'node_modules', '@fontsource-variable', 'inter', 'files');
for (const f of ['inter-latin-wght-normal.woff2', 'inter-latin-ext-wght-normal.woff2']) fs.copyFileSync(path.join(fonts, f), path.join(OUT, 'assets', f));

const NAV = [['schedule.html', 'Schedule Integrity'], ['estimate.html', 'Estimate'], ['suite.html', 'Business suite'], ['trust.html', 'How AI is governed'], ['pricing.html', 'Pricing']];
const icon = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  gantt: icon('<path d="M4 6h9M7 12h11M5 18h7"/>'), check: icon('<path d="M5 12l4 4L19 6"/>'), shield: icon('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>'),
  ruler: icon('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>'), mail: icon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'), chat: icon('<path d="M4 5h16v11H9l-5 4z"/>'),
  book: icon('<path d="M4 4h7a3 3 0 013 3v13a2 2 0 00-2-2H4z"/><path d="M20 4h-6v16"/>'), coin: icon('<circle cx="12" cy="12" r="8"/><path d="M12 7v10M9.5 9.5h4a1.5 1.5 0 010 3h-3a1.5 1.5 0 000 3h4"/>'), bot: icon('<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>'),
  chart: icon('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'), flag: icon('<path d="M5 21V4h11l-2 4 2 4H5"/>'), doc: icon('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/>'), link: icon('<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>'),
};
const card = (ic, h, p) => `<article class="card">${I[ic]}<h3>${h}</h3><p>${p}</p></article>`;
const cta = (h = 'See it on your own schedule', p = 'Send us one XER file or one set of drawings. We walk through what SIOS finds, on a call, with your people.') =>
  `<section class="cta"><div class="wrap"><h2>${h}</h2><p>${p}</p><div class="btns"><a class="btn primary" href="contact.html">Request a demo</a><a class="btn ghost-light" href="pricing.html">See pricing</a></div></div></section>`;

function page(file, title, desc, body) {
  const nav = NAV.map(([h, l]) => `<a href="${h}"${h === file ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  fs.writeFileSync(path.join(OUT, file), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title === 'SIOS' ? 'SIOS: Schedule Integrity OS for construction' : `${title} | SIOS`}</title>
<meta name="description" content="${desc}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta name="theme-color" content="#0d5a50">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="assets/site.css">
<script>try{var t=localStorage.getItem('sios.theme');if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap bar">
  <a class="logo" href="index.html" aria-label="SIOS home"><span class="mark">S</span>SIOS</a>
  <nav class="nav" id="nav" aria-label="Main">${nav}</nav>
  <div class="actions"><button class="icon-btn" id="theme" type="button" aria-label="Switch light and dark"><span aria-hidden="true">◐</span></button><a class="btn primary sm" href="contact.html">Request a demo</a>
  <button class="icon-btn menu" id="menu" type="button" aria-expanded="false" aria-controls="nav" aria-label="Open menu"><span aria-hidden="true">☰</span></button></div>
</div></header>
<main id="main">
${body}
</main>
<footer class="foot"><div class="wrap cols">
  <div><a class="logo" href="index.html"><span class="mark">S</span>SIOS</a><p class="muted">Schedule Integrity OS, and the tools around it, for contractors and project controls teams. By Upscale Construct.</p></div>
  <div><h4>Product</h4><a href="schedule.html">Schedule Integrity</a><a href="estimate.html">Estimate</a><a href="suite.html">Business suite</a><a href="pricing.html">Pricing</a></div>
  <div><h4>Company</h4><a href="about.html">About</a><a href="trust.html">How AI is governed</a><a href="contact.html">Contact</a><a href="privacy.html">Privacy</a></div>
  <div><h4>Talk to us</h4><a href="contact.html">Request a demo</a><a class="js-email" href="contact.html">Email us</a></div>
</div><div class="wrap fine">© <span id="year">2026</span> Upscale Construct. Released under the MIT License.</div></footer>
<script src="config.js"></script>
<script src="assets/site.js"></script>
</body>
</html>
`);
}

// ---------- Home ----------
page('index.html', 'SIOS', 'SIOS checks construction schedules, explains what is wrong, and helps you recover them, with AI that proposes and people who decide.', `
<section class="hero"><div class="wrap hero-grid">
  <div>
    <p class="eyebrow">Schedule Integrity OS</p>
    <h1>Know what is wrong with a schedule before it costs you.</h1>
    <p class="lead">SIOS reads your Primavera P6 schedule, checks it the way an experienced scheduler would, shows every problem with the activity it sits on, and helps you work out a recovery. The AI suggests. The calculations come from the engine. A person decides.</p>
    <div class="btns"><a class="btn primary" href="contact.html">Request a demo</a><a class="btn" href="schedule.html">How it works</a></div>
    <ul class="ticks"><li>Reads and writes P6 XER files</li><li>DCMA 14-point and logic checks</li><li>Runs on your own computer or server</li></ul>
  </div>
  <figure class="mock" aria-label="Illustration of the SIOS schedule view">
    <div class="mock-top"><i></i><i></i><i></i><span>Level 3 fit-out · update 14</span></div>
    <div class="mock-body">
      <div class="gantt">${[['Mobilize', 2, 14, ''], ['Foundations', 10, 30, ''], ['Structure L1–L3', 26, 34, 'crit'], ['MEP rough-in', 44, 26, 'crit'], ['Drywall', 58, 22, 'warn'], ['Finishes', 70, 24, ''], ['Commissioning', 86, 12, 'crit']].map(([n, x, w, c]) => `<div class="g-row"><span>${n}</span><div class="g-track"><b class="${c}" style="left:${x}%;width:${w}%"></b></div></div>`).join('')}</div>
      <div class="findings"><p class="f red"><b>Open end</b> MEP rough-in has no successor</p><p class="f amber"><b>Hard constraint</b> Drywall start-on date</p><p class="f green"><b>Logic</b> 96% of activities linked</p></div>
    </div>
    <figcaption>Illustration</figcaption>
  </figure>
</div></section>

<section class="band"><div class="wrap"><div class="section-head"><h2>From a file to a decision</h2><p>Five steps, in the order a project controls team already works.</p></div>
<ol class="steps">
  <li><b>Understand</b><span>Import the XER. See the critical path, float, calendars and progress in one place.</span></li>
  <li><b>Investigate</b><span>Every check result points at the activity it is about, red, amber or green.</span></li>
  <li><b>Decide</b><span>Try recovery options. The engine calculates the dates; the AI explains the trade-offs.</span></li>
  <li><b>Act</b><span>Owners, due dates and commitments, kept in a record that is only added to, never rewritten.</span></li>
  <li><b>Report</b><span>The same numbers, told for owners, executives, schedulers or a claims review.</span></li>
</ol></div></section>

<section><div class="wrap"><div class="section-head"><h2>One platform for the whole job</h2><p>SIOS started with schedules. The same team builds the tools around them.</p></div>
<div class="grid3">
  ${card('gantt', 'Schedule Integrity', 'Check, edit and recover P6 schedules. Baselines, forecasting, scenarios and reports. <a href="schedule.html">More</a>')}
  ${card('ruler', 'Nexus Estimate', 'From finding work to closeout: takeoff, estimate, supplier quotes, contracts, billing. <a href="estimate.html">More</a>')}
  ${card('coin', 'Business suite', 'Campaigns and data tables, CRM and invoices, team chat, notes, and AI agents that ask before they act. <a href="suite.html">More</a>')}
</div></div></section>

<section class="band"><div class="wrap split">
  <div><h2>AI that shows its work</h2><p>Construction decisions end up in front of owners, lawyers and lenders. So in SIOS the AI may propose and explain, but it never calculates a date, a cost or a float value, and it never approves anything. Every number comes from a deterministic engine you can check, and anything that reaches a customer or money waits for a person.</p><a class="btn" href="trust.html">How AI is governed</a></div>
  <div class="chain" aria-label="The decision chain"><span>AI proposes</span><span>Engine calculates</span><span>Options compared</span><span>A person approves</span><span>Action recorded</span><span>Report</span></div>
</div></section>

<section><div class="wrap"><div class="section-head"><h2>Questions people ask first</h2></div>
<div class="faq">
  <details><summary>Does SIOS replace Primavera P6?</summary><p>No. SIOS reads the XER files P6 exports, checks and edits them, and writes them back so they can be imported into P6 again. Your schedulers keep the tool they know.</p></details>
  <details><summary>Where does our data go?</summary><p>SIOS runs on your own computer or server. Nothing is sent anywhere unless you switch on an AI provider, and then only the text needed for that question. See <a href="trust.html">How AI is governed</a>.</p></details>
  <details><summary>Do we have to use the AI?</summary><p>No. Every check, calculation and report works with AI switched off.</p></details>
  <details><summary>How long does a first look take?</summary><p>Send one schedule. We go through what SIOS finds with you on a call, usually within a week.</p></details>
</div></div></section>
${cta()}`);

// ---------- Schedule ----------
page('schedule.html', 'Schedule Integrity', 'Check, edit and recover Primavera P6 schedules: DCMA checks, a schedule studio, baselines, forecasting, recovery scenarios and reports.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Schedule Integrity</p><h1>A schedule you can defend.</h1><p class="lead">Import a P6 XER file and SIOS tells you what is missing, what is risky and what changed since the last update, activity by activity.</p><div class="btns"><a class="btn primary" href="contact.html">Request a demo</a></div></div></section>
<section><div class="wrap grid3">
  ${card('check', 'Quality checks', 'The DCMA 14-point assessment and logic checks: open ends, leads and lags, hard constraints, high float, out-of-sequence progress, invalid dates.')}
  ${card('flag', 'Findings on the activity', 'Each result is red, amber or green and opens the activity it is about, so a scheduler can fix it right away.')}
  ${card('gantt', 'Schedule Studio', 'Edit activities and links with a synchronized Gantt chart. Changes are drafts until you save them, and WBS and calendars update with them.')}
  ${card('chart', 'Baselines and updates', 'Compare any two versions: what moved, what was added, what was deleted, and how the finish date reacted.')}
  ${card('coin', 'Forecast and recovery', 'Try recovery options with calendars and capacity. The engine calculates the new dates; options are compared side by side.')}
  ${card('doc', 'Reports', 'One set of numbers, told for owners, executives, schedulers or a forensic review. Exports to PDF and CSV.')}
</div></section>
<section class="band"><div class="wrap split">
  <div><h2>Built for real schedule sizes</h2><p>SIOS handles large programs, and it was tested on a synthetic schedule of 500,000 activities. Work happens on your own machine, so large files are not uploaded anywhere.</p></div>
  <div><h2>Works with what you have</h2><p>XER in, XER out. Your P6 database stays the record of truth; SIOS is where you check, think and decide before you change it.</p></div>
</div></section>
${cta()}`);

// ---------- Estimate ----------
page('estimate.html', 'Nexus Estimate', 'Nexus Estimate takes a contractor from finding work to closeout: takeoff, estimate, supplier quotes, bids, proposal, contracts, field, billing and closeout.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Nexus Estimate</p><h1>From finding work to closeout, in one place.</h1><p class="lead">Built with electrical and specialty contractors. Every step of a job uses the same numbers, so nothing is typed twice.</p><div class="btns"><a class="btn primary" href="contact.html">Request a demo</a></div></div></section>
<section><div class="wrap">
<ol class="steps wide">
  <li><b>Find work</b><span>Public bid sources and invitations, scored with the reasons.</span></li>
  <li><b>Takeoff</b><span>Measure and count on the drawings. Schedules on the sheets are read into tables, and every doubtful cell is shown to a person.</span></li>
  <li><b>Estimate</b><span>Quantities linked live to the takeoff, your own price library, overhead and profit.</span></li>
  <li><b>Supplier quotes</b><span>Material lists go out as quote requests with follow-ups; replies are sorted and compared side by side.</span></li>
  <li><b>Subs and proposal</b><span>Bid leveling, a readiness score that blocks a proposal with critical gaps, and a printable proposal.</span></li>
  <li><b>Contracts</b><span>Review against your own terms, with every quote checked against the document. Electronic signatures.</span></li>
  <li><b>Build</b><span>Submittals, purchase orders, daily reports with installed quantities, changes and RFIs.</span></li>
  <li><b>Get paid and close</b><span>Pay applications that add up to the cent, invoices, lien waivers, punch list and closeout documents.</span></li>
</ol></div></section>
<section class="band"><div class="wrap grid3">
  ${card('link', 'Pages for the other side', 'General contractors, suppliers and subs get a private page to approve, quote, confirm or sign. No account needed.')}
  ${card('chat', 'Team chat per project', 'Every project has its own channel with its news, so the conversation stays with the work.')}
  ${card('ruler', 'Takeoff with Claude', 'An optional AI assistant can mark takeoffs on the drawings. Every mark is visible and can be undone.')}
</div></section>
${cta('See your next bid in Nexus', 'Bring one set of drawings. We take it from takeoff to proposal with you.')}`);

// ---------- Suite ----------
page('suite.html', 'Business suite', 'Campaigns, data tables, CRM, invoicing, e-signatures, team chat, notes and AI agents, run from one hub with one sign-in.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Business suite</p><h1>The office around the job.</h1><p class="lead">The tools a construction business runs on, made to work together and run under one sign-in, on your own server.</p><div class="btns"><a class="btn primary" href="contact.html">Request a demo</a></div></div></section>
<section><div class="wrap grid3">
  ${card('mail', 'Growth', 'Find companies, fill in tables from public sources, and run email campaigns with follow-ups, warm-up and one do-not-contact list.')}
  ${card('coin', 'ERP', 'CRM pipeline, invoicing, accounting, helpdesk, appointments, e-signatures and HR.')}
  ${card('chat', 'Chat', 'Channels, threads and direct messages for people and agents. Approvals arrive here too.')}
  ${card('book', 'Notes', 'Documents, wikis and databases: the shared memory of your team and of the agents.')}
  ${card('shield', 'Hub', 'Starts and watches every app, one sign-in for all of them, with two-factor sign-in if you want it.')}
  ${card('bot', 'AI agents', 'Six agents for research, campaigns, sales, finance and system health. Anything that reaches a customer or money waits for your approval.')}
</div></section>
<section class="band"><div class="wrap split"><div><h2>Your server, your data</h2><p>Every app listens only on its own machine. One gateway with HTTPS is the single door in, and it asks the hub before every request.</p></div><div><h2>Connect Claude, if you want to</h2><p>One connection gives AI tools access to everything they are allowed to use. Without a key the agents run fixed playbooks instead.</p></div></div></section>
${cta('One sign-in for the whole business', 'We set it up on your server with you and show your team around.')}`);

// ---------- Trust ----------
page('trust.html', 'How AI is governed', 'In SIOS the AI proposes and explains. Engines calculate, people approve, and every action is recorded.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">How AI is governed</p><h1>AI may suggest. It may not decide.</h1><p class="lead">Schedules end up in claims and in front of lenders. That is why SIOS separates what the AI says from what is calculated and from what a person approved.</p></div></section>
<section><div class="wrap grid2">
  <article class="card"><h3>The AI never makes up a number</h3><p>Finish dates, float, cost, recovered days and resources come only from the calculation engine. An idea the engine has not calculated yet is labeled a hypothesis.</p></article>
  <article class="card"><h3>People approve</h3><p>Proposed, approved and adopted are separate states. Only a person with the right role moves a scenario forward, and the server checks it.</p></article>
  <article class="card"><h3>Everything is on the record</h3><p>Actions, owners and commitments are kept in a record that is only ever added to. Who changed what, and when, can always be shown.</p></article>
  <article class="card"><h3>Off by default</h3><p>The AI is off until you turn it on. When it is on, only the text needed for a question is sent to the provider you chose. Everything else stays on your machine.</p></article>
</div></section>
<section class="band"><div class="wrap"><div class="chain wide"><span>AI proposes</span><span>Engine calculates</span><span>Options compared</span><span>A person approves</span><span>Action recorded</span><span>Report</span></div></div></section>
${cta('Questions about data and AI?', 'Your IT and legal people are welcome on the call.')}`);

// ---------- Pricing ----------
page('pricing.html', 'Pricing', 'SIOS pricing: per company, depending on the modules and where it runs.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Pricing</p><h1>Priced for your company, not per click.</h1><p class="lead">A quote depends on which modules you use and whether SIOS runs on your server or ours. Tell us a little and we send a proposal within two working days.</p></div></section>
<section><div class="wrap grid3 plans">
  <article class="card plan"><h3>Schedule Integrity</h3><p class="muted">For schedulers and project controls</p><ul><li>XER import and export</li><li>DCMA and logic checks</li><li>Schedule Studio and baselines</li><li>Forecast, recovery and reports</li></ul><a class="btn" href="contact.html?interest=Schedule%20Integrity">Ask for a quote</a></article>
  <article class="card plan featured"><p class="tag">Recommended</p><h3>Contractor</h3><p class="muted">For estimating and operations</p><ul><li>Everything in Schedule Integrity</li><li>Nexus Estimate, takeoff to closeout</li><li>Supplier quotes and contracts</li><li>Team chat per project</li></ul><a class="btn primary" href="contact.html?interest=Contractor">Ask for a quote</a></article>
  <article class="card plan"><h3>Whole business</h3><p class="muted">For the office as well</p><ul><li>Everything in Contractor</li><li>Growth campaigns and tables</li><li>ERP, Chat and Notes</li><li>Hub and AI agents</li></ul><a class="btn" href="contact.html?interest=Whole%20business">Ask for a quote</a></article>
</div><p class="center muted small">AI use is paid to your AI provider directly, with your own key. We do not add a margin on it.</p></section>
${cta()}`);

// ---------- About ----------
page('about.html', 'About', 'SIOS is made by Upscale Construct, for contractors and project controls teams.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">About</p><h1>Made by people who read schedules for a living.</h1><p class="lead">Upscale Construct builds SIOS for contractors and project controls teams who need answers they can stand behind.</p></div></section>
<section><div class="wrap grid3">
  <article class="card"><h3>Honest about limits</h3><p>When something has not been checked, SIOS says so. A missing price shows as missing, never as zero.</p></article>
  <article class="card"><h3>Your data stays yours</h3><p>It runs where you choose, and the AI is off until you turn it on.</p></article>
  <article class="card"><h3>Built with users</h3><p>Every module started from how a real team works, and was changed after they used it.</p></article>
</div></section>
${cta('Work with us', 'Tell us about your projects. We would like to hear what slows your team down.')}`);

// ---------- Contact ----------
page('contact.html', 'Request a demo', 'Request a SIOS demo or ask a question.', `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Contact</p><h1>Request a demo</h1><p class="lead">Tell us what you would like to see. We answer within two working days.</p></div></section>
<section><div class="wrap split contact">
  <form id="contact" class="card form" novalidate>
    <div class="row2"><label>Your name<input name="name" autocomplete="name" required></label><label>Company<input name="company" autocomplete="organization" required></label></div>
    <div class="row2"><label>Work email<input name="email" type="email" autocomplete="email" required></label><label>Phone (optional)<input name="phone" type="tel" autocomplete="tel"></label></div>
    <label>Interested in<select name="interest"><option>Schedule Integrity</option><option>Contractor</option><option>Whole business</option><option>Not sure yet</option></select></label>
    <label>Your role<select name="role"><option>Scheduler or project controls</option><option>Estimator</option><option>Project manager</option><option>Owner or executive</option><option>Other</option></select></label>
    <label>What would you like to see?<textarea name="message" rows="5" required></textarea></label>
    <label class="hp" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label>
    <label class="check"><input type="checkbox" name="consent" required> You may contact me about this request.</label>
    <button class="btn primary" type="submit">Send request</button>
    <p class="status" id="status" role="status" aria-live="polite"></p>
  </form>
  <aside><h2>What happens next</h2><ol class="next"><li>We reply to agree on a time.</li><li>If you like, you send one schedule or one set of drawings.</li><li>We walk through it together, about 45 minutes.</li></ol><p class="muted">Prefer email? <a class="js-email" href="#">Write to us directly</a>.</p></aside>
</div></section>`);

// ---------- Privacy ----------
page('privacy.html', 'Privacy', 'How this website handles your information.', `
<section class="page-hero"><div class="wrap"><h1>Privacy</h1><p class="lead">This page is about this website. How the SIOS software handles project data is agreed in your contract.</p></div></section>
<section><div class="wrap prose">
  <h2>No tracking</h2><p>This website sets no cookies, uses no analytics and loads nothing from other websites. Its fonts are part of the site. Your choice of light or dark mode is kept in your own browser.</p>
  <h2>When you contact us</h2><p>The contact form writes an email in your own email program, which you then send. We receive only what is in that email, and use it to answer you. Ask us at any time to delete it.</p>
  <h2>Questions</h2><p><a class="js-email" href="contact.html">Write to us</a>.</p>
</div></section>`);

// ---------- 404 ----------
page('404.html', 'Page not found', 'This page does not exist.', `
<section class="page-hero"><div class="wrap center"><h1>This page does not exist</h1><p class="lead">The link may be old. Start again from the home page.</p><div class="btns"><a class="btn primary" href="index.html">Home</a><a class="btn" href="contact.html">Contact</a></div></div></section>`);

console.log('Built', fs.readdirSync(OUT).length, 'files into', OUT);
