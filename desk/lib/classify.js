// Sorts a supplier's reply by intent. Loam's heuristicClassify (server/outreach/lib/ai.js) rewritten for quote requests.
// Fixed rules, no AI: nothing a supplier writes leaves this computer, and a person can always change the category.
export const CATEGORIES = ['quote', 'interested', 'question', 'no_bid', 'out_of_office', 'wrong_person', 'do_not_contact', 'other'];

/** The new text only. The quoted original holds our own words ("quote", "remove"), which would decide the category. */
export function stripQuoted(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l, i) => /^\s*>/.test(l)
    || /^\s*-{2,}\s*(original message|forwarded message)/i.test(l)
    || /^\s*_{10,}\s*$/.test(l)
    || (/^\s*from:\s.+/i.test(l) && /^\s*(sent|date|to|subject):/im.test(lines.slice(i + 1, i + 5).join('\n')))
    || /^\s*on .{6,200}wrote:\s*$/i.test(l)
    || (/^\s*on .{6,}/i.test(l) && /wrote:\s*$/i.test(lines[i + 1] ?? '')));
  return (cut < 0 ? lines : lines.slice(0, cut)).join('\n').trim();
}

const RULES = [
  ['out_of_office', /out of (the )?office|on vacation|annual leave|automatic reply|auto[- ]?reply|away from (the office|my desk)|limited access to (my )?e-?mail/],
  ['do_not_contact', /unsubscribe|remove (me|us)\b|^\s*remove[.!]?\s*$|stop (e-?mailing|contacting)|do not contact|don'?t contact|take (me|us) off/m],
  ['wrong_person', /wrong (person|contact|branch)|not the right (person|contact)|no longer (with|at|works)|better contact|left the company|please (contact|email|reach out to) (?!me|us)\w+/],
  ['no_bid', /no[- ]?bid|not (going to |gonna )?(be )?(bid|bidding|quot(e|ing))\b|(won'?t|will not|can'?t|cannot|unable to|not able to) (be able to )?(bid|quote|price|supply)|we('ll| will)? (have to )?pass\b|(going to|have to|need to|gonna) pass\b|passing on (this|it)|declin(e|ing)|not interested|don'?t (carry|stock|sell|supply)|no thanks|no thank you/],
];

export function classifyReply({ subject = '', body = '', attachments = [] }) {
  const own = stripQuoted(body).toLowerCase();
  const head = subject.toLowerCase();
  for (const [category, re] of RULES) if (re.test(own) || (category === 'out_of_office' && re.test(head))) return category;
  const file = attachments.some((a) => /\.(pdf|xlsx?|csv|docx?)$/i.test(a));
  const price = /\$\s?\d|\b\d[\d,]*\.\d{2}\b/.test(own);
  // "attached is our quote", or a price in the text. "We will quote this by Friday" is not a quote yet.
  if (price || (file && /quot|pric|propos|attach/.test(own)) || /(attached|here) (is|are) (our|the|my) (quote|quotation|pricing|proposal)/.test(own)) return 'quote';
  if (/\?/.test(own) || /can you (send|confirm|clarify)|please (send|confirm|clarify|advise)|need (the|a|more) /.test(own)) return 'question';
  if (/(will|we'll|i'll|can|happy to|going to) (get|have|send|quote|price|bid|work|take)|interested|working on (it|this)|you('ll| will) have/.test(own)) return 'interested';
  return 'other';
}
