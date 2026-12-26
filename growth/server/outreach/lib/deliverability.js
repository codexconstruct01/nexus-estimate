// Domain authentication checks (MX, SPF, DKIM, DMARC) using live DNS.
import dns from 'node:dns/promises';

const DKIM_SELECTORS = ['google', 'selector1', 'selector2', 'default', 'k1', 's1', 's2', 'mail', 'dkim', 'zoho', 'smtp'];

const txt = async name => { try { return (await dns.resolveTxt(name)).map(r => r.join('')); } catch { return []; } };

export async function checkDomain(domain) {
  domain = String(domain).trim().toLowerCase().replace(/^.*@/, '');
  const [mx, root, dmarc] = await Promise.all([
    dns.resolveMx(domain).catch(() => []), txt(domain), txt(`_dmarc.${domain}`),
  ]);
  const spf = root.find(r => r.toLowerCase().startsWith('v=spf1'));
  const dmarcRec = dmarc.find(r => r.toLowerCase().startsWith('v=dmarc1'));
  const dkim = [];
  await Promise.all(DKIM_SELECTORS.map(async s => {
    const rec = (await txt(`${s}._domainkey.${domain}`)).find(r => /v=dkim1|k=rsa|p=/i.test(r));
    if (rec) dkim.push({ selector: s, record: rec.slice(0, 80) + (rec.length > 80 ? '...' : '') });
  }));
  const checks = [
    { name: 'MX', ok: mx.length > 0, detail: mx.length ? mx.sort((a, b) => a.priority - b.priority).map(m => m.exchange).join(', ') : 'No MX records - this domain cannot receive replies' },
    { name: 'SPF', ok: Boolean(spf), detail: spf || 'Missing. Add a TXT record like: v=spf1 include:_spf.google.com ~all' },
    { name: 'DKIM', ok: dkim.length > 0, detail: dkim.length ? `Found selector(s): ${dkim.map(d => d.selector).join(', ')}` : 'No DKIM key found on common selectors. Enable DKIM signing in your email provider.' },
    { name: 'DMARC', ok: Boolean(dmarcRec), detail: dmarcRec || 'Missing. Add TXT at _dmarc: v=DMARC1; p=none; rua=mailto:dmarc@' + domain },
  ];
  if (spf && (spf.match(/include:/g) || []).length > 9) checks.push({ name: 'SPF lookups', ok: false, detail: 'More than 10 DNS lookups - SPF will fail' });
  if (dmarcRec && /p=none/i.test(dmarcRec)) checks.push({ name: 'DMARC policy', ok: true, warn: true, detail: 'Policy is p=none (monitoring). Fine for warm-up; consider quarantine later.' });
  return { domain, score: Math.round((checks.filter(c => c.ok).length / checks.length) * 100), checks };
}
