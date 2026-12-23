// Port Moody Jungle Gym auto-booker.
// Runs on GitHub Actions. Reads bookings.json, waits until booking opens
// (class start minus 25 hours, Vancouver time), signs in to PerfectMind and books.
//
//   node book.js --check            -> is anything due soon? (no browser needed)
//   MODE=scheduled node book.js     -> book whatever is due (waits for the exact minute)
//   MODE=book-now BOOKING_ID=... node book.js
//   MODE=dry-run  BOOKING_ID=... node book.js   -> goes through the steps, stops before the final click
//
// Secrets (env): PM_EMAIL, PM_PASSWORD, PARTICIPANTS (comma-separated first names, e.g. "Mia")
// Optional env: ALLOW_PAYMENT=true (click a "Pay" button if no card has to be typed in)

const fs = require('fs');
const path = require('path');

const BASE = process.env.PM_BASE || 'https://cityofportmoody.perfectmind.com';
const FILE = path.join(__dirname, 'bookings.json');   // written by the phone app
const STATUS_FILE = path.join(__dirname, 'status.json'); // written only by this robot
const SHOTS = path.join(__dirname, 'screenshots');

const WINDOW_AHEAD_MIN = Number(process.env.WINDOW_AHEAD_MIN || 320); // a run that starts up to ~5 h early waits (job limit is 6 h)
const RETRY_FOR_MIN = Number(process.env.RETRY_FOR_MIN || 15);       // keep trying this long after opening

// ---------- time helpers ----------
// B.C. has been on permanent Pacific Time (UTC-7, no more clock changes) since March 2026.
// A fixed offset is used on purpose: older time-zone databases on cloud servers may not know that yet.
const UTC_OFFSET_HOURS = Number(process.env.UTC_OFFSET_HOURS || -7);
function localToUtcMs(dateStr, timeStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) - UTC_OFFSET_HOURS * 3600 * 1000;
}
function fmt(ms) {
  const d = new Date(ms + UTC_OFFSET_HOURS * 3600 * 1000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const p = n => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]} ${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} PT`;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

// ---------- data ----------
function load() { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
function loadStatus() { try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { return {}; } }
function saveStatus(s) { fs.writeFileSync(STATUS_FILE, JSON.stringify(s, null, 2) + '\n'); }

function resolve(b, defaults) {
  const r = { ...defaults, ...b };
  r.startMs = localToUtcMs(r.date, r.time);
  r.openMs = r.startMs - (r.openHoursBefore ?? 25) * 3600 * 1000;
  r.url = `${BASE}/Contacts/BookMe4LandingPages/Class?widgetId=${r.widgetId}` +
    `&redirectedFromEmbededMode=False&classId=${r.classId}&occurrenceDate=${r.date.replace(/-/g, '')}`;
  return r;
}

function pickDue(data, now = Date.now(), status = loadStatus()) {
  return data.bookings
    .filter(b => {
      const st = status[b.id];
      if (b.cancelled) return false;
      if (!st || !st.status) return true;
      return !!(b.retryAt && b.retryAt > st.updatedAt); // app asked to try again
    })
    .map(b => resolve(b, data.defaults))
    .filter(b => b.startMs > now && b.openMs - now <= WINDOW_AHEAD_MIN * 60000)
    .sort((a, b) => a.openMs - b.openMs);
}

function setStatus(id, status, note) {
  const s = loadStatus();
  s[id] = { ...(s[id] || {}), status, note, updatedAt: new Date().toISOString() };
  saveStatus(s);
  log(`Status for ${id}: ${status} — ${note}`);
}

// ---------- browser helpers ----------
let shotN = 0;
async function shot(page, name) {
  try {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${String(++shotN).padStart(2, '0')}-${name}.png`), fullPage: true });
  } catch (e) { log('screenshot failed', e.message); }
}

async function allText(page) {
  let t = '';
  for (const f of page.frames()) {
    try { t += '\n' + await f.locator('body').innerText({ timeout: 3000 }); } catch {}
  }
  return t;
}

// Find a visible clickable element whose text matches one of the regexes (in priority order).
async function findButton(page, regexes, exclude = /^$/) {
  for (const re of regexes) {
    for (const f of page.frames()) {
      const els = await f.locator('button, a, input[type=submit], input[type=button], [role=button]').all();
      for (const el of els) {
        try {
          if (!(await el.isVisible())) continue;
          const txt = ((await el.innerText().catch(() => '')) || (await el.getAttribute('value')) || '').trim();
          if (!txt || txt.length > 40) continue;
          if (exclude.test(txt)) continue;
          if (re.test(txt)) return { el, txt };
        } catch {}
      }
    }
  }
  return null;
}

const START_BTNS = [/^(register|book now|book|reserve|sign ?up|enrol+)$/i, /^register\b/i];
const STEP_BTNS = [/^(next|continue|proceed|add to cart|checkout|check ?out|proceed to checkout)\b/i];
const FINAL_BTNS = [/^(place (my )?order|complete( (order|purchase|registration|booking))?|confirm( (booking|registration|order))?|finish|submit( order)?|book it)\b/i];
const PAY_BTNS = [/^(pay( now)?|make payment|process payment)\b/i];
const NEVER = /log ?in|sign ?in|create an account|log ?out|sign ?out|cancel|back|remove|delete|load more|similar/i;

const SUCCESS = /(thank you|registration (is )?(complete|confirmed|successful)|successfully (registered|booked|enrolled)|order (number|#|confirmation)|receipt|booking confirmed|you('| a)re (registered|booked|all set))/i;
const ALREADY = /(already (registered|booked|enrolled)|is already in|duplicate registration)/i;
const FULL = /(class is full|no (more )?spots|fully booked|no spaces? available|sold out)/i;

async function login(page, returnUrl) {
  const email = process.env.PM_EMAIL, pw = process.env.PM_PASSWORD;
  if (!email || !pw) throw new Error('PM_EMAIL / PM_PASSWORD secrets are missing');
  const rel = returnUrl.replace(BASE, '');
  await page.goto(`${BASE}/Contacts/MemberRegistration/MemberSignIn?returnUrl=${encodeURIComponent(rel)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  // Only visible fields: the page also has hidden inputs (e.g. "referralUserID") that must be skipped.
  const user = page.locator('#textBoxUsername:visible, input[type=email]:visible, input[name="username" i]:visible').first();
  const pass = page.locator('#textBoxPassword:visible, input[type=password]:visible').first();
  await user.waitFor({ state: 'visible', timeout: 20000 });
  await user.fill(email);
  await pass.fill(pw);
  const btn = page.locator('#btnLogin:visible, button[type=submit]:visible, input[type=submit]:visible').filter({ hasNotText: /create|reset|sign ?up/i }).first();
  await btn.click();
  // The form posts and loads a new page; wait (up to 30 s) until we've left the sign-in page.
  let signedIn = false;
  for (let i = 0; i < 30 && !signedIn; i++) {
    await sleep(1000);
    const onSignIn = /MemberSignIn/i.test(page.url());
    const pwVisible = await page.locator('#textBoxPassword:visible').count().catch(() => 1);
    signedIn = !onSignIn || pwVisible === 0;
  }
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  await shot(page, 'after-login');
  if (!signedIn) {
    const err = await page.locator('#error-message-tooltip, .field-validation-error:visible, .error-area:visible, .k-tooltip:visible, [class*="error" i]:visible')
      .allInnerTexts().catch(() => []);
    const msg = err.map(x => x.trim()).filter(Boolean).join(' / ');
    throw new Error('Sign-in did not work' + (msg ? `: "${msg}"` : ' (still on the sign-in page after 30 s)') + '. Check PM_EMAIL / PM_PASSWORD.');
  }
  log('Signed in.');
}

async function tickParticipants(page) {
  const names = (process.env.PARTICIPANTS || '').split(',').map(s => s.trim()).filter(Boolean);
  let ticked = 0;
  for (const name of names) {
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    for (const f of page.frames()) {
      // 1) a real checkbox with that name as its label
      const cb = f.getByRole('checkbox', { name: re }).first();
      if (await cb.isVisible().catch(() => false)) {
        if (!(await cb.isChecked().catch(() => false))) await cb.check({ force: true }).catch(() => cb.click({ force: true }));
        ticked++; break;
      }
      // 2) a row/label containing the name that holds a checkbox
      const row = f.locator('label, li, tr, .bm-attendee, [class*="attendee" i], [class*="participant" i]').filter({ hasText: re }).first();
      if (await row.isVisible().catch(() => false)) {
        const inner = row.locator('input[type=checkbox], input[type=radio]').first();
        if (await inner.count()) {
          if (!(await inner.isChecked().catch(() => false))) await inner.check({ force: true }).catch(() => inner.click({ force: true }));
        } else {
          await row.click().catch(() => {});
        }
        ticked++; break;
      }
    }
  }
  return ticked;
}

async function needsCardTyping(page) {
  for (const f of page.frames()) {
    const u = f.url();
    if (/moneris|stripe|bambora|globalpay|payment|chase|paysafe/i.test(u) && f !== page.mainFrame()) return true;
    if (await f.locator('input[name*="card" i], input[id*="card" i], input[autocomplete="cc-number"]').first().isVisible().catch(() => false)) return true;
  }
  return false;
}

// Walk the booking pages. Returns {ok, note}
async function runFlow(page, { dryRun }) {
  const allowPay = String(process.env.ALLOW_PAYMENT).toLowerCase() === 'true';
  let lastText = '';
  for (let step = 1; step <= 15; step++) {
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await sleep(800);
    await shot(page, `step${step}`);
    const text = await allText(page);
    lastText = text;

    if (step > 1 && SUCCESS.test(text)) return { ok: true, note: 'Booked! Confirmation page reached.' };
    if (ALREADY.test(text)) return { ok: true, note: 'Already registered for this class.' };

    if (/attendee|participant|who (is|will be) (attending|participating)|select .*(member|person)/i.test(text)) {
      const n = await tickParticipants(page);
      log(`Participants ticked: ${n}`);
    }

    // Agree to waivers / terms checkboxes if present
    for (const f of page.frames()) {
      const boxes = await f.getByRole('checkbox', { name: /agree|waiver|terms|acknowledg|consent/i }).all();
      for (const b of boxes) if (await b.isVisible().catch(() => false)) await b.check({ force: true }).catch(() => {});
    }

    const final = await findButton(page, FINAL_BTNS, NEVER);
    const pay = await findButton(page, PAY_BTNS, NEVER);
    if (final || pay) {
      const target = final || pay;
      if (await needsCardTyping(page)) {
        return { ok: false, status: 'needs-attention', note: 'The checkout asks for card details. Use a pass/membership on the account or pay at the desk; the robot will not type a card.' };
      }
      if (!final && pay && !allowPay) {
        return { ok: false, status: 'needs-attention', note: `Checkout wants payment ("${pay.txt}"). Set ALLOW_PAYMENT=true if a saved card should be charged.` };
      }
      if (dryRun) return { ok: true, note: `Dry run OK — stopped before clicking "${target.txt}". Real bookings will click it.` };
      log(`Clicking final button: ${target.txt}`);
      await target.el.click();
      continue;
    }

    const btn = (step === 1 ? await findButton(page, START_BTNS, NEVER) : null)
      || await findButton(page, STEP_BTNS, NEVER)
      || await findButton(page, START_BTNS, NEVER);
    if (!btn) {
      if (FULL.test(text)) return { ok: false, status: 'full', note: 'The class is full.' };
      return { ok: false, notFound: true, note: 'No booking button found. Page says: ' + text.replace(/\s+/g, ' ').slice(0, 300) };
    }
    log(`Step ${step}: clicking "${btn.txt}"`);
    await btn.el.click();
  }
  return { ok: false, note: 'Too many steps without a confirmation. Last page: ' + lastText.replace(/\s+/g, ' ').slice(0, 300) };
}

async function book(b, { dryRun = false, waitForOpen = true } = {}) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const ctx = await browser.newContext({ locale: 'en-CA', timezoneId: 'America/Vancouver', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  try {
    log(`Target: ${b.label} ${fmt(b.startMs)} — booking opens ${fmt(b.openMs)}`);
    // Sign in ~2 minutes before opening (session stays valid)
    if (waitForOpen && b.openMs - Date.now() > 2.5 * 60000) {
      const ms = b.openMs - Date.now() - 2.5 * 60000;
      log(`Waiting ${Math.round(ms / 60000)} min before signing in…`);
      await sleep(ms);
    }
    await login(page, b.url);
    if (waitForOpen && b.openMs > Date.now()) {
      const ms = b.openMs - Date.now() + 1500;
      log(`Signed in early. Waiting ${Math.round(ms / 1000)} s for booking to open…`);
      await sleep(ms);
    }
    const deadline = Math.max(Date.now(), b.openMs) + RETRY_FOR_MIN * 60000;
    let attempt = 0, res;
    while (true) {
      attempt++;
      await page.goto(b.url, { waitUntil: 'domcontentloaded' });
      res = await runFlow(page, { dryRun });
      log(`Attempt ${attempt}:`, res.note);
      if (res.ok || !res.notFound || Date.now() > deadline || dryRun) break;
      await sleep(10000); // button not there yet; try again
    }
    return res;
  } finally {
    await browser.close();
  }
}

// ---------- main ----------
async function main() {
  const data = load();

  if (process.argv.includes('--check')) {
    const due = pickDue(data);
    const out = process.env.GITHUB_OUTPUT;
    const line = `due=${due.length > 0}\n`;
    if (out) fs.appendFileSync(out, line);
    console.log(due.length ? `Due: ${due.map(d => `${d.date} ${d.time} (opens ${fmt(d.openMs)})`).join(', ')}` : 'Nothing due right now.');
    return;
  }

  const mode = process.env.MODE || 'scheduled';
  if (mode === 'scheduled') {
    const due = pickDue(data);
    if (!due.length) return log('Nothing due.');
    for (const b of due) {
      let res;
      try { res = await book(b); } catch (e) { res = { ok: false, note: e.message }; }
      setStatus(b.id, res.ok ? 'booked' : (res.status || 'failed'), res.note);
      if (!res.ok) process.exitCode = 1; // makes GitHub email you about the failure
    }
    return;
  }

  const id = process.env.BOOKING_ID;
  const raw = data.bookings.find(x => x.id === id);
  if (!raw) throw new Error(`No booking with id "${id}" in bookings.json`);
  const b = resolve(raw, data.defaults);

  if (mode === 'dry-run') {
    const res = await book(b, { dryRun: true, waitForOpen: false });
    log('DRY RUN RESULT:', res.ok ? 'OK' : 'PROBLEM', '—', res.note);
    const st = loadStatus();
    st[id] = { ...(st[id] || {}), lastTest: `${res.ok ? 'OK' : 'Problem'}: ${res.note}`, lastTestAt: new Date().toISOString() };
    saveStatus(st);
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (mode === 'book-now') {
    const res = await book(b, { waitForOpen: false });
    setStatus(b.id, res.ok ? 'booked' : (res.status || 'failed'), res.note);
    if (!res.ok) process.exitCode = 1;
    return;
  }
  throw new Error('Unknown MODE ' + mode);
}

if (require.main === module) {
  main().catch(e => {
    log('ERROR:', e.message);
    const id = process.env.BOOKING_ID;
    if (id && process.env.MODE === 'book-now') setStatus(id, 'failed', e.message);
    if (id && process.env.MODE === 'dry-run') {
      const st = loadStatus();
      st[id] = { ...(st[id] || {}), lastTest: `Problem: ${e.message}`, lastTestAt: new Date().toISOString() };
      saveStatus(st);
    }
    process.exitCode = 1;
  });
}

module.exports = { localToUtcMs, resolve, pickDue, fmt };
