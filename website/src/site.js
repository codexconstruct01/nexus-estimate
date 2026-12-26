// Menu, light and dark, the email links and the contact form. Works without any server.
(function () {
  var cfg = window.SIOS_CONFIG || {};
  var email = String(cfg.email || '').trim();
  var ready = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/@example\.(com|org)$/i.test(email);

  var y = document.getElementById('year'); if (y) y.textContent = new Date().getFullYear();

  var menu = document.getElementById('menu'), nav = document.getElementById('nav');
  if (menu && nav) {
    menu.addEventListener('click', function () { var open = nav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); menu.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('open')) { nav.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); menu.focus(); } });
  }

  var theme = document.getElementById('theme');
  if (theme) theme.addEventListener('click', function () {
    var root = document.documentElement;
    var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('sios.theme', root.dataset.theme); } catch (e) { /* private browsing */ }
  });

  // Email links point straight to the address once it is set; until then they lead to the contact page.
  document.querySelectorAll('.js-email').forEach(function (a) { if (ready) a.href = 'mailto:' + email; else a.href = 'contact.html'; });

  var form = document.getElementById('contact');
  if (!form) return;
  var status = document.getElementById('status');
  var interest = new URLSearchParams(location.search).get('interest');
  if (interest) Array.prototype.forEach.call(form.interest.options, function (o) { if (o.text === interest) o.selected = true; });
  var say = function (text, kind) { status.className = 'status ' + (kind || ''); status.textContent = text; };

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (form.website.value) return; // filled in only by robots
    var bad = null;
    ['name', 'company', 'email', 'message'].forEach(function (k) { var f = form[k]; var ok = f.value.trim() && (k !== 'email' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.value.trim())); f.setAttribute('aria-invalid', ok ? 'false' : 'true'); if (!ok && !bad) bad = f; });
    if (bad) { say(bad.name === 'email' ? 'Please enter a valid email address.' : 'Please fill in the fields marked in red.', 'err'); bad.focus(); return; }
    if (!form.consent.checked) { say('Please tick the box, so we may answer you.', 'err'); form.consent.focus(); return; }
    var v = function (k) { return form[k].value.trim(); };
    var subject = 'Demo request: ' + v('interest') + ' (' + v('company') + ')';
    var body = ['Name: ' + v('name'), 'Company: ' + v('company'), 'Email: ' + v('email'), 'Phone: ' + (v('phone') || '-'), 'Interested in: ' + v('interest'), 'Role: ' + v('role'), '', v('message')].join('\n');
    if (!ready) { say('This form is not connected to an email address yet. Please try again later.', 'err'); return; }
    location.href = 'mailto:' + email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
    // If no email program opened, the visitor can still copy the request.
    status.className = 'status ok';
    status.innerHTML = '';
    status.appendChild(document.createTextNode('Your email program should open with the request written. Press send there. If nothing opened, copy this and send it to '));
    var a = document.createElement('a'); a.href = 'mailto:' + email; a.textContent = email; status.appendChild(a); status.appendChild(document.createTextNode(':'));
    var pre = document.createElement('pre'); pre.textContent = subject + '\n\n' + body; status.appendChild(pre);
  });
})();
