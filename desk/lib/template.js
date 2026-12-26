// Email templating: {{variable|fallback}} and {spin|tax}. From Loam (server/outreach/lib/template.js).
// Changed here: spintax runs on the template only, never on the filled-in values, so a material description that
// contains braces or a "|" reaches the supplier exactly as written.
const VAR = /\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g;

// These are blank on purpose when a project has no location, spec section or plans link.
const MAY_BE_BLANK = new Set(['project_in_location', 'spec_note', 'plans_note', 'quote_link', 'quote_note', 'spec_section', 'last_name', 'title']);

/** Names used in a template that have no value and no fallback. */
export function missingVars(text, vars) {
  const out = new Set();
  for (const [, name, fallback] of String(text || '').matchAll(VAR)) if ((vars[name] == null || vars[name] === '') && !(fallback ?? '').trim() && !MAY_BE_BLANK.has(name)) out.add(name);
  return [...out];
}

// Innermost-first so nested spintax like {Hi {there|friend}|Hello} works.
export function spin(text, rand = Math.random) {
  let out = String(text || '');
  const re = /\{([^{}]*\|[^{}]*)\}/;
  for (let guard = 0; guard < 200 && re.test(out); guard++) {
    out = out.replace(re, (_, body) => { const opts = body.split('|'); return opts[Math.floor(rand() * opts.length)]; });
  }
  return out;
}

export function render(text, vars, rand = Math.random) {
  const values = [];
  const held = String(text || '').replace(VAR, (_, name, fallback) => {
    const v = vars[name];
    values.push(v != null && v !== '' ? String(v) : (fallback ?? '').trim());
    return `\u0001${values.length - 1}\u0002`;
  });
  // eslint-disable-next-line no-control-regex
  return spin(held, rand).replace(/\u0001(\d+)\u0002/g, (_, i) => values[Number(i)]);
}

export function pickVariant(variants, rand = Math.random) {
  const live = variants.filter((v) => v.enabled !== false);
  if (!live.length) return null;
  const total = live.reduce((s, v) => s + (Number(v.weight) || 1), 0);
  let r = rand() * total;
  for (const v of live) { r -= Number(v.weight) || 1; if (r <= 0) return v; }
  return live[live.length - 1];
}

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const textToHtml = (t) => escapeHtml(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\r?\n/g, '<br>');
