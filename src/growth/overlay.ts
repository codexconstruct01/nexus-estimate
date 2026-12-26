/** Dialogs and menus go into a .growth element at the end of the page, so Growth's styles reach them and nothing else. */
export function overlayRoot() {
  let el = document.getElementById('growth-overlay');
  if (!el) { el = document.createElement('div'); el.id = 'growth-overlay'; el.className = 'growth'; document.body.appendChild(el); }
  return el;
}
