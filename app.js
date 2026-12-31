import { configured, onUser, google, emailIn, emailUp, resendVerify, out, Sync } from './fb.js';

const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ML = 29.5735, H = 36e5, D = 24 * H, G_PER_LB = 453.592;
const DEF = { birth: '', wake: '07:00', bed: '19:00', pbed: '23:00', gap: 4, small: 40, oz: 24, milk: '' };
const CHIPS = { oz: Array.from({ length: 18 }, (_, i) => (i + 1) / 4), ml: [20, 30, 45, 60, 75, 90, 100, 110, 120, 135, 150, 165] };
// Amount unit is a per-device choice; the log always stores ml.
let UNIT = localStorage.getItem('fp-unit') === 'ml' ? 'ml' : 'oz';
let S = { ...DEF }, EV = [], FEEDS = [], SLEEPS = [], DIAP = [], WTS = [];
let sync = null, user = null, justSignedIn = false;

// ---------- time helpers (local wall-clock strings YYYY-MM-DDTHH:MM) ----------
const pad = n => String(n).padStart(2, '0');
const toStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parse = s => { const [a, b = '12:00'] = s.split('T'); const [y, m, d] = a.split('-').map(Number); const [h, mi] = b.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hrOf = t => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60; };
const hm = s => { const [h, m] = (s || '0:0').split(':').map(Number); return h + (m || 0) / 60; };
const fT = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fD = t => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' });
const fDur = h => { const m = Math.round(h * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const fH = h => `${h.toFixed(1)} h`;
const oz = ml => ml / ML;
const FR = { 0: '', 1: '¼', 2: '½', 3: '¾' };
const qOz = v => { const q = Math.round(v * 4); return (Math.floor(q / 4) || (q % 4 ? '' : '0')) + FR[q % 4]; };
const fA = (ml, u = UNIT) => ml == null ? '' : u === 'oz' ? `${qOz(oz(ml))} oz` : `${Math.round(ml)} ml`;
const fA2 = ml => `${fA(ml)} (${fA(ml, UNIT === 'oz' ? 'ml' : 'oz')})`;
const toIn = ml => ml == null || ml === '' ? '' : UNIT === 'oz' ? +(Math.round(oz(ml) * 4) / 4).toFixed(2) : Math.round(ml);
const fromIn = v => v === '' || v == null ? null : UNIT === 'oz' ? Math.round(+v * ML * 10) / 10 : +v;
const inAttrs = () => UNIT === 'oz' ? 'min="0" max="14" step="0.25" inputmode="decimal"' : 'min="0" max="400" step="5" inputmode="numeric"';
const r10 = v => Math.round(v / 10) * 10;
const q = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo); };
const isNight = t => { const h = hrOf(t), b = hm(S.bed), w = hm(S.wake); return h >= b || h < w; };
const lbOz = g => { const tot = g / G_PER_LB * 16; let lb = Math.floor(tot / 16), o = Math.round((tot - lb * 16) * 10) / 10; if (o >= 16) { lb++; o = 0; } return `${lb} lb ${o} oz`; };
const uid = () => 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const nightBounds = d => { const s0 = parse(d + 'T' + S.bed) + H; return [s0, s0 + (24 - hm(S.bed) - 1 + hm(S.wake)) * H]; };
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// ---------- data ----------
function ingest() {
  EV = sync ? sync.events() : [];
  S = { ...DEF, ...(sync ? sync.settingsData() : {}) };
  const withT = EV.map(e => ({ ...e, t: parse(e.at) })).filter(e => !isNaN(e.t));
  FEEDS = withT.filter(e => e.type === 'feed' && typeof e.ml === 'number').sort((a, b) => a.t - b.t);
  SLEEPS = withT.filter(e => e.type === 'sleep').map(e => ({ ...e, t1: e.end ? parse(e.end) : null })).sort((a, b) => a.t - b.t);
  DIAP = withT.filter(e => e.type === 'diaper').sort((a, b) => a.t - b.t);
  WTS = withT.filter(e => e.type === 'weight' && e.g > 0).sort((a, b) => a.t - b.t);
}
const asleep = () => SLEEPS.filter(s => !s.t1).at(-1) || null;
const sleepEnd = (s, now) => s.t1 ?? now;

// ---------- model ----------
function model(now) {
  const F = FEEDS, n = F.length; if (!n) return null;
  const last = F[n - 1];
  const since = now - 7 * D;
  const pairs = []; for (let i = 0; i < n - 1; i++) { if (F[i].t < since) continue; const g = (F[i + 1].t - F[i].t) / H; if (g > 0 && g < 8) pairs.push({ f: F[i], g }); }
  const gapsFor = (t, ml) => {
    const night = isNight(t); let c = pairs.filter(p => isNight(p.f.t) === night && Math.abs(p.f.ml - ml) <= 25);
    let basis = 'similar-sized ' + (night ? 'night' : 'daytime') + ' feeds';
    if (c.length < 4) { c = pairs.filter(p => isNight(p.f.t) === night); basis = (night ? 'night' : 'daytime') + ' feeds'; }
    if (c.length < 4) { c = pairs; basis = 'recent feeds'; }
    const g = c.map(p => p.g); return { m: q(g, .5), lo: q(g, .25), hi: q(g, .75), n: g.length, basis };
  };
  const offerAt = t => {
    const h = hrOf(t), since3 = now - 3 * D;
    let c = F.filter(f => f.t >= since3 && f.ml > +S.small && Math.min(Math.abs(hrOf(f.t) - h), 24 - Math.abs(hrOf(f.t) - h)) <= 1.5).map(f => f.ml);
    if (c.length < 2) c = F.filter(f => f.t >= since3 && f.ml > +S.small).map(f => f.ml);
    return c.length ? Math.max(r10(q(c, .5)), +S.small + 20) : 60;
  };
  const G = gapsFor(last.t, last.ml);
  if (!G.n) return { last, next: null, sched: [], ...dayStats(now), pairs };
  const next = { t: last.t + G.m * H, lo: last.t + G.lo * H, hi: last.t + G.hi * H, ml: offerAt(last.t + G.m * H), G };
  next.conf = G.n >= 8 && (G.hi - G.lo) <= 1.25 ? 'High confidence' : G.n >= 5 ? 'Medium confidence' : 'Low confidence';
  const sched = []; let t = last.t, ml = last.ml;
  for (let k = 0; k < 8; k++) { const g = gapsFor(t, ml); t = t + g.m * H; if (t > now + 12 * H) break; if (t < now - H) { ml = offerAt(t); continue; } ml = offerAt(t); sched.push({ t, ml, night: isNight(t) }); }
  return { last, next, sched, ...dayStats(now), pairs };
}
function dayStats(now) {
  const F = FEEDS, today = dayKey(now), todayF = F.filter(f => dayKey(f.t) === today), sofar = todayF.reduce((s, f) => s + f.ml, 0);
  const days = [...new Set(F.map(f => dayKey(f.t)))].filter(d => d !== today);
  const full = days.slice(-3), nh = hrOf(now);
  let rem = 0;
  if (full.length) { for (const d of full) rem += F.filter(f => dayKey(f.t) === d && hrOf(f.t) > nh).reduce((s, f) => s + f.ml, 0); rem /= full.length; }
  const dayTot = d => F.filter(f => dayKey(f.t) === d).reduce((s, f) => s + f.ml, 0);
  return { sofar, todayF, proj: sofar + rem, rem, full, dayTot, today };
}
const sleepIn = (a, b, now) => SLEEPS.reduce((s, x) => s + overlap(x.t, sleepEnd(x, now), a, b), 0) / H;
const wetIn = (a, b) => DIAP.filter(d => d.t >= a && d.t < b && (d.kind === 'wet' || d.kind === 'both')).length;
const dirtyIn = (a, b) => DIAP.filter(d => d.t >= a && d.t < b && (d.kind === 'dirty' || d.kind === 'both')).length;

// Timeline labels: centre each on its mark, keep it inside the track, and drop any that would collide.
function placeLabels(tl) {
  const W = tl.clientWidth; if (!W) return;
  const kept = { top: [], bottom: [] };
  [...tl.querySelectorAll('span')].sort((p, q) => (p.classList.contains('n') ? -1 : +p.dataset.p) - (q.classList.contains('n') ? -1 : +q.dataset.p)).forEach(sp => {
    const w = sp.offsetWidth, cx = +sp.dataset.x / 100 * W;
    const left = Math.max(0, Math.min(W - w, cx - w / 2));
    const row = sp.classList.contains('n') ? kept.top : kept.bottom;
    if (row.some(([l, r]) => left < r + 6 && left + w > l - 6)) { sp.hidden = true; return; }
    row.push([left, left + w]); sp.style.left = left + 'px';
  });
}
let rzT; addEventListener('resize', () => { const tl = $('n-tl'); if (tl) placeLabels(tl); clearTimeout(rzT); rzT = setTimeout(() => { if (!$('v-trends').hidden) renderTrends(); }, 200); });

// ---------- render: now ----------
function renderNow() {
  const now = Date.now(), M = model(now), sl = asleep();
  $('n-sleep').hidden = !sl;
  if (sl) $('n-sleep-t').textContent = `Asleep ${fDur((now - sl.t) / H)}, since ${fT(sl.t)}`;
  renderSleepPanel(now);
  if (!M || !M.next) {
    $('n-time').textContent = '–'; $('n-in').textContent = M ? 'A few more feeds are needed before predictions start.' : 'Log the first feed to start predictions.';
    $('n-ml').textContent = '–'; $('n-conf').textContent = ''; $('n-tl').innerHTML = ''; $('n-last').textContent = M ? `Last feed: ${fA(M.last.ml)} at ${fT(M.last.t)}.` : ''; $('n-alert').hidden = true;
    if (M) renderToday(M, now); else { $('today').innerHTML = ''; $('today-n').textContent = ''; }
    $('sched').innerHTML = ''; $('guide').innerHTML = ''; return;
  }
  const { last, next } = M;
  const agoH = (now - last.t) / H, overdue = now > next.hi;
  $('n-lab').textContent = overdue ? 'Next feed was likely due around' : 'Next feed likely around';
  $('n-time').textContent = fT(next.t);
  $('n-in').textContent = next.t > now ? `in ${fDur((next.t - now) / H)} · window ${fT(next.lo)}–${fT(next.hi)}` : `window was ${fT(next.lo)}–${fT(next.hi)}`;
  $('n-ml').textContent = `~${fA2(next.ml)}`;
  $('n-conf').textContent = `${next.conf} · ${next.G.n} ${next.G.basis}`;
  $('n-last').textContent = `Last feed: ${fA(last.ml)} at ${fT(last.t)}${dayKey(last.t) !== dayKey(now) ? ' ' + fD(last.t) : ''}, ${fDur(agoH)} ago${last.by ? ' (' + last.by + ')' : ''}.`;
  const a = last.t, b = last.t + 5 * H, x = t => Math.max(0, Math.min(100, (t - a) / (b - a) * 100)), cap = last.t + 4 * H;
  $('n-tl').innerHTML = `<div class="tr"></div><div class="win" style="left:${x(next.lo)}%;width:${Math.max(1, x(next.hi) - x(next.lo))}%"></div><div class="cap" style="left:${x(cap)}%"></div>${now < b ? `<div class="now" style="left:${x(now)}%"></div><span class="n" data-x="${x(now)}">now</span>` : ''}<span data-x="${x(next.t)}" data-p="1">${fT(next.t)}</span><span data-x="0" data-p="2">${fT(a)}</span><span data-x="${x(cap)}" data-p="3">4 h</span>`;
  placeLabels($('n-tl'));
  const al = $('n-alert');
  if (agoH >= 4) { al.hidden = false; al.textContent = `It has been ${fDur(agoH)} since the last feed. In the first weeks the AAP advises waking a baby to offer a bottle if they sleep longer than 4 to 5 hours and start missing feeds.`; }
  else al.hidden = true;
  renderToday(M, now);
  $('sched').innerHTML = M.sched.length ? M.sched.map((s, i) => {
    const dpb = Math.abs(hrOf(s.t) - hm(S.pbed)), pb = dpb <= 1 || dpb >= 23;
    return `<li class="${i === 0 ? 'n' : ''}"><b>${fT(s.t)}</b><span>~${fA(s.ml)} <small>${dayKey(s.t) !== dayKey(now) ? fD(s.t) : ''}</small></span><span class="tag">${pb ? 'your bedtime feed' : s.night ? 'night' : 'day'}</span></li>`;
  }).join('') : '<li><span>Not enough recent data.</span></li>';
  renderGuide(M, now);
}

function renderToday(M, now) {
  const tgt = (+S.oz || 24) * ML, ydays = M.full.map(M.dayTot), d0 = parse(dayKey(now) + 'T00:00');
  const sl24 = sleepIn(now - D, now, now), hasSleep = SLEEPS.some(s => sleepEnd(s, now) > now - D);
  const wet = wetIn(d0, now + 1), dirty = dirtyIn(d0, now + 1), hasDiap = DIAP.some(d => d.t > now - 2 * D);
  const k = [[`${oz(M.sofar).toFixed(1)} oz`, `so far today, ${M.todayF.length} feed${M.todayF.length === 1 ? '' : 's'}`], [`~${oz(M.proj).toFixed(0)} oz`, 'projected by midnight'], [ydays.length ? `${oz(ydays.at(-1)).toFixed(1)} oz` : '–', 'yesterday'], [`${Math.max(0, oz(tgt - M.sofar)).toFixed(1)} oz`, `to reach ${S.oz} oz today`]];
  if (hasSleep) k.push([fH(sl24), 'sleep logged, last 24 h']);
  if (hasDiap) k.push([`${wet} · ${dirty}`, 'wet · dirty diapers today']);
  $('today').innerHTML = k.map(([b, s]) => `<div><b>${b}</b><span>${s}</span></div>`).join('');
  const mx = Math.max(tgt, M.proj) * 1.05;
  $('pb-a').style.width = (M.sofar / mx * 100) + '%'; $('pb-p').style.width = (M.proj / mx * 100) + '%';
  $('today-n').textContent = M.full.length ? `The projection adds what the last ${M.full.length} days took after ${fT(now)} on average (${fA(M.rem)}). Solid bar: taken. Hatched: projected.` : '';
}

function renderGuide(M, now) {
  const out = [], { last, next } = M, small = +S.small, agoH = (now - last.t) / H;
  const sm = M.pairs.filter(p => p.f.ml <= small).map(p => p.g), bg = M.pairs.filter(p => p.f.ml >= 70).map(p => p.g);
  if (agoH >= 4) out.push(['hi', 'Offer a feed now', `${fDur(agoH)} since the last one. AAP: in the first weeks, wake to feed if sleep runs past 4 to 5 hours.`]);
  if (last.ml <= small && agoH < 1.5) out.push(['hi', `Last feed was small (${fA(last.ml)}): try to finish it now rather than start a new one later`, sm.length >= 3 && bg.length ? `In the last week, small feeds were followed by the next feed after a median of ${fDur(q(sm, .5))}, against ${fDur(q(bg, .5))} after feeds of 70 ml or more.` : 'Small feeds tend to add an extra feed soon after.']);
  const h = hrOf(now), pb = hm(S.pbed), bed = hm(S.bed);
  if (h >= bed - 1 && h < pb + 0.5) out.push(['', `Plan a full feed around your bedtime (${fT(parse(dayKey(now) + 'T' + S.pbed))})`, 'A full late feed near your own bedtime lines the longest stretch up with your sleep.']);
  if (isNight(next.t)) out.push(['', `Night: one full feed (${fA(small + 20)} or more) per wake-up`, 'Nights without a small feed have had fewer feeds in this log. Keep it dark and quiet, then back to sleep.']);
  else {
    const dg = M.pairs.filter(p => !isNight(p.f.t) && p.f.t > now - 3 * D).map(p => p.g);
    if (dg.length) out.push(['', `Daytime: spacing target ${S.gap} h`, `Median daytime gap over the last 3 days: ${fDur(q(dg, .5))}. Full feeds (about ${fA(next.ml)}) make longer gaps likelier than small top-ups.`]);
  }
  // sleep
  const sl = asleep();
  if (sl && (now - sl.t) / H >= 4 && !(agoH >= 4)) out.push(['sl', `Asleep ${fDur((now - sl.t) / H)}`, 'AAP: in the first weeks, wake to feed if sleep runs past 4 to 5 hours.']);
  if (!sl) {
    const lastWake = SLEEPS.filter(s => s.t1).at(-1);
    if (lastWake && !isNight(now) && now - lastWake.t1 < 4 * H) {
      const ww = SLEEPS.slice(-30).map((s, i, a) => i && a[i - 1].t1 && !isNight(s.t) ? (s.t - a[i - 1].t1) / H : null).filter(v => v > 0 && v < 4);
      out.push(['sl', `Awake ${fDur((now - lastWake.t1) / H)}`, ww.length >= 3 ? `Recent daytime wake windows ran a median of ${fDur(q(ww, .5))} before the next sleep.` : 'Log sleeps to see typical wake windows.']);
    }
  }
  // diapers
  const hasDiap = DIAP.some(d => d.t > now - 2 * D) && DIAP[0].t < now - 20 * H;
  if (hasDiap) {
    const wet24 = wetIn(now - D, now + 1);
    if (wet24 < 6) out.push([wet24 < 4 ? 'hi' : '', `${wet24} wet diaper${wet24 === 1 ? '' : 's'} in the last 24 hours`, 'After the first week, about 6 or more wet diapers a day is a common sign a baby is getting enough. If fewer persist, or the baby seems unwell, call the pediatrician. Check that every change is being logged.']);
  }
  // spit-up
  const recent = FEEDS.filter(f => f.t > now - 3 * D && f.spit);
  const big = recent.filter(f => f.spit === 'large');
  if (big.length >= 2) {
    const other = recent.filter(f => f.spit !== 'large');
    out.push(['', `${big.length} large spit-ups in the last 3 days`, other.length ? `They followed feeds averaging ${fA(big.reduce((s, f) => s + f.ml, 0) / big.length)}, against ${fA(other.reduce((s, f) => s + f.ml, 0) / other.length)} for other feeds with spit-up recorded. Frequent or forceful spit-up is worth mentioning to the pediatrician.` : 'Frequent or forceful spit-up is worth mentioning to the pediatrician.']);
  }
  const tgt = (+S.oz || 24) * ML;
  if (M.proj < tgt) out.push(['', `Today is on pace for about ${oz(M.proj).toFixed(0)} oz`, `${S.oz} oz would need about ${fA(tgt - M.sofar)} more today. Follow hunger and fullness cues rather than pushing volume.`]);
  else out.push(['', `On pace to pass ${S.oz} oz today`, `Projected ${oz(M.proj).toFixed(1)} oz.`]);
  $('guide').innerHTML = out.map(([c, t, s]) => `<li class="${c}"><b>${esc(t)}</b><small>${esc(s)}</small></li>`).join('');
}

function renderSleepPanel(now) {
  const sl = asleep(), b = $('q-sleep-b');
  if (sl) { b.textContent = 'Woke up now'; b.dataset.sleep = 'end'; $('q-sleep-s').textContent = `Asleep ${fDur((now - sl.t) / H)}, since ${fT(sl.t)}${sl.by ? ' · ' + sl.by : ''}`; }
  else { b.textContent = 'Fell asleep now'; b.dataset.sleep = 'start'; const l = SLEEPS.filter(x => x.t1).at(-1); $('q-sleep-s').textContent = l ? `Awake ${fDur((now - l.t1) / H)}, since ${fT(l.t1)}` : 'Tap when the baby falls asleep'; }
  renderQuick(now);
}
const ago = (t, now) => now - t < 60e3 ? "just now" : `${fDur((now - t) / H)} ago`;
// Quick feed amounts: the three most-logged amounts of the last 3 days, in the chosen unit.
function quickAmounts(now) {
  const step = UNIT === 'oz' ? 0.25 : 5, cnt = new Map();
  FEEDS.filter(f => f.t > now - 3 * D && f.ml > 0).forEach(f => { const v = Math.round((UNIT === 'oz' ? oz(f.ml) : f.ml) / step) * step; cnt.set(v, (cnt.get(v) || 0) + 1); });
  const top = [...cnt].sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, 3).map(x => x[0]).sort((a, b) => a - b);
  return top.length ? top : UNIT === 'oz' ? [2, 3, 4] : [60, 90, 120];
}
function renderQuick(now) {
  const lf = FEEDS.at(-1);
  $('q-feed-s').textContent = lf ? `Last ${fA(lf.ml)} at ${fT(lf.t)}, ${ago(lf.t, now)}${lf.by ? ' · ' + lf.by : ''}` : 'No feeds yet';
  $('q-feed').innerHTML = quickAmounts(now).map(v => `<button type="button" class="btn" data-q="${v}">${UNIT === 'oz' ? qOz(v) + ' oz' : v + ' ml'}</button>`).join('') + '<button type="button" class="btn sec" data-open="feed">Other</button>';
  const ld = DIAP.at(-1), t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const td = DIAP.filter(x => x.t >= +t0), w = td.filter(x => x.kind !== 'dirty').length, d = td.filter(x => x.kind !== 'wet').length;
  $('q-diaper-s').textContent = ld ? `Last ${ld.kind} ${ago(ld.t, now)} · today ${w} wet, ${d} dirty` : 'No diapers logged yet';
  const lw = WTS.at(-1);
  $('q-weight-s').textContent = lw ? `Last ${lbOz(lw.g)} on ${fD(lw.t)}` : 'No weights yet';
  $('q-weight').innerHTML = '<button type="button" class="btn sec" data-open="weight">Log weight</button>';
  const ln = EV.filter(e => e.type === 'note' && !e.deleted).sort((a, b) => b.at.localeCompare(a.at))[0];
  $('q-note-s').textContent = ln ? `“${ln.text.length > 48 ? ln.text.slice(0, 46) + '…' : ln.text}”` : 'Anything worth remembering';
  $('q-note').innerHTML = '<button type="button" class="btn sec" data-open="note">Add a note</button>';
}

// ---------- render: trends ----------
const bar = (lab, w, val, cls = '', extra = '') => `<div class="bar"><span>${lab}</span><div class="track"><div class="fill ${cls}" style="width:${Math.max(0, Math.min(100, w))}%"></div>${extra}</div><span class="val">${val}</span></div>`;
function renderTrends() {
  const now = Date.now(), F = FEEDS, today = dayKey(now), tgt = +S.oz || 24;
  const lab = d => fD(parse(d + 'T12:00'));
  const days = [...new Set(F.map(f => dayKey(f.t)))].slice(-14);
  const tot = d => F.filter(f => dayKey(f.t) === d).reduce((s, f) => s + f.ml, 0) / ML;
  const mx = Math.max(tgt + 2, ...days.map(tot));
  $('tr-days').innerHTML = days.map(d => { const v = tot(d); return bar(lab(d), v / mx * 100, `${v.toFixed(1)} oz`, d === today ? 'part' : '', `<div class="ln" style="left:${tgt / mx * 100}%"></div>`); }).join('') || '<p class="note">No feeds yet.</p>';

  // sleep per day
  const sdays = [];
  for (let i = 13; i >= 0; i--) { const d = dayKey(now - i * D), a = parse(d + 'T00:00'), b = a + D; if (SLEEPS.some(s => sleepEnd(s, now) > a && s.t < b)) sdays.push([d, sleepIn(a, Math.min(b, now), now)]); }
  $('tr-sleep').innerHTML = sdays.map(([d, h]) => bar(lab(d), h / 18 * 100, fH(h), 'sl' + (d === today ? ' part' : ''))).join('') || '<p class="note">No sleep logged yet. Use the Sleep tab on the Now screen.</p>';

  // nights
  const nights = [];
  const ndays = [...new Set([...F.map(f => dayKey(f.t)), ...SLEEPS.map(s => dayKey(s.t))])].sort().slice(-14);
  ndays.forEach(d => {
    const [s0, s1] = nightBounds(d); if (s1 > now) return;
    const nf = F.filter(f => f.t >= s0 && f.t < s1);
    const ns = SLEEPS.filter(s => s.t1 && s.t1 > s0 && s.t < s1);
    let longest = null, src = '';
    if (ns.length) { longest = Math.max(...ns.map(s => (s.t1 - s.t) / H)); src = 'sleep'; }
    else { const fs = F.filter(f => f.t >= s0 - 2 * H && f.t < s1 + H); for (let i = 1; i < fs.length; i++) { const g = (fs[i].t - fs[i - 1].t) / H; if (fs[i].t > s0 && g < 10) longest = Math.max(longest ?? 0, g); } src = 'gap'; }
    if (nf.length || ns.length) nights.push({ d, nf, small: nf.filter(f => f.ml <= +S.small).length, longest, src });
  });
  $('tr-nights').innerHTML = nights.slice(-10).map(n => bar(lab(n.d), n.nf.length / 6 * 100, `${n.nf.length} feed${n.nf.length === 1 ? '' : 's'}${n.longest ? `<small>${fH(n.longest)} ${n.src === 'gap' ? 'gap' : 'sleep'}</small>` : ''}`, n.small ? 'hot' : '')).join('') || '<p class="note">No complete nights yet.</p>';

  // diapers
  const dd = [];
  for (let i = 13; i >= 0; i--) { const d = dayKey(now - i * D), a = parse(d + 'T00:00'); if (DIAP.some(x => dayKey(x.t) === d)) dd.push([d, wetIn(a, a + D), dirtyIn(a, a + D)]); }
  const dmx = Math.max(10, ...dd.map(x => x[1] + x[2]));
  $('tr-diapers').innerHTML = dd.length ? `<p class="legend"><span><i style="background:var(--s1)"></i>Wet</span><span><i style="background:#8a6d3b"></i>Dirty</span></p>` + dd.map(([d, w, k]) => `<div class="bar"><span>${lab(d)}</span><div class="track"><div class="fill st" style="width:${w / dmx * 100}%"></div><div class="fill b2" style="width:${k / dmx * 100}%"></div><div class="ln" style="left:${6 / dmx * 100}%"></div></div><span class="val">${w} wet<small>${k} dirty</small></span></div>`).join('') : '<p class="note">No diapers logged yet.</p>';

  renderWeight();

  // spit-up
  const withSpit = F.filter(f => f.spit && f.t > now - 14 * D);
  if (withSpit.length >= 3) {
    const bk = [[`Up to ${fA(60)}`, f => f.ml <= 60], [`${fA(61)}–${fA(90)}`, f => f.ml > 60 && f.ml <= 90], [`Over ${fA(90)}`, f => f.ml > 90]];
    $('tr-spit').innerHTML = `<table><thead><tr><th>Feed size</th><th class="n">Feeds</th><th class="n">Any spit-up</th><th class="n">Large</th></tr></thead><tbody>${bk.map(([l, fn]) => { const g = withSpit.filter(fn), any = g.filter(f => f.spit !== 'none').length, lg = g.filter(f => f.spit === 'large').length; return `<tr><td>${l}</td><td class="n">${g.length}</td><td class="n">${g.length ? Math.round(any / g.length * 100) + '%' : '–'}</td><td class="n">${g.length ? Math.round(lg / g.length * 100) + '%' : '–'}</td></tr>`; }).join('')}</tbody></table><p class="note">Last 14 days, feeds with spit-up recorded (${withSpit.length}).</p>`;
  } else $('tr-spit').innerHTML = '<p class="note">Record spit-up on a few feeds (under "Offered, spit-up, note") to compare feed sizes.</p>';

  // milk
  const wk = F.filter(f => f.t > now - 7 * D), byM = { formula: 0, breast: 0, mixed: 0, none: 0 };
  wk.forEach(f => byM[f.milk || 'none'] += f.ml);
  const tw = wk.reduce((s, f) => s + f.ml, 0);
  $('tr-milk').innerHTML = tw ? `<p>Last 7 days: ${[['formula', 'formula'], ['breast', 'breast milk'], ['mixed', 'mixed'], ['none', 'not recorded']].filter(([k]) => byM[k]).map(([k, l]) => `<b>${Math.round(byM[k] / tw * 100)}%</b> ${l}`).join(' · ')}.</p>` : '<p class="note">No feeds in the last 7 days.</p>';

  // readiness
  const b = S.birth ? parse(S.birth + 'T00:00') : null, age = b ? Math.floor((now - b) / D) : null, start = b ? b + 28 * D : null, w12 = b ? b + 84 * D : null;
  const full = days.filter(d => d !== today), lastTot = full.length ? tot(full.at(-1)) : 0;
  const wl = WTS.at(-1), wlb = wl ? wl.g / G_PER_LB : NaN;
  const ln = nights.at(-1);
  const items = [
    [age == null ? 'no' : age >= 28 ? 'ok' : 'mid', 'At least 4 weeks old', age == null ? 'Add the birth date in Settings' : age >= 28 ? `Met on ${fD(start)}` : `${Math.floor(age / 7)} wk ${age % 7} d today. Met on ${fD(start)}. 12 weeks: ${fD(w12)}.`],
    [isNaN(wlb) ? 'no' : wlb >= 9 ? 'ok' : 'mid', 'At least 9 lb', isNaN(wlb) ? 'Log a weight on the Now screen' : `${lbOz(wl.g)} on ${fD(wl.t)}`],
    [lastTot >= tgt ? 'ok' : 'mid', `At least ${tgt} oz in a day`, full.length ? `${lastTot.toFixed(1)} oz on ${lab(full.at(-1))} (${Math.round(lastTot / tgt * 100)}%)` : 'No full day yet'],
    [ln && ln.nf.length === 0 ? 'ok' : 'mid', 'No feeds overnight (12 hours)', ln ? `${ln.nf.length} feeds last complete night${ln.longest ? `, longest stretch ${fH(ln.longest)}` : ''}. In the first weeks, night feeds are still expected.` : 'No complete night yet']];
  $('tr-chk').innerHTML = items.map(([c, t, s]) => `<li class="${c}"><span class="ic" aria-hidden="true">${c === 'ok' ? '✓' : c === 'mid' ? '…' : '–'}</span><div><b>${t}</b><small>${esc(s)}</small></div><span class="st">${c === 'ok' ? 'Met' : c === 'mid' ? 'Not yet' : 'Needs input'}</span></li>`).join('');
}

function renderWeight() {
  if (!WTS.length) { $('tr-weight').innerHTML = '<p class="note">No weights logged yet. Use the Weight tab on the Now screen.</p>'; return; }
  const pts = WTS.map(w => ({ t: w.t, lb: w.g / G_PER_LB }));
  let html = '';
  if (pts.length >= 2) {
    const W = Math.max(260, Math.round($('tr-weight').clientWidth || 600)), Hh = Math.round(Math.min(220, Math.max(160, W * 0.42))), pl = 44, pr = 14, pt = 12, pb = 26;
    const t0 = pts[0].t, t1 = Math.max(pts.at(-1).t, t0 + D);
    const lo = Math.floor(Math.min(...pts.map(p => p.lb)) - 0.5), hi = Math.ceil(Math.max(9, ...pts.map(p => p.lb)) + 0.5);
    const X = t => pl + (t - t0) / (t1 - t0) * (W - pl - pr), Y = v => pt + (hi - v) / (hi - lo) * (Hh - pt - pb);
    let g = '';
    for (let v = lo; v <= hi; v++) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--grid)"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end">${v} lb</text>`;
    g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(9)}" y2="${Y(9)}" stroke="var(--acc)" stroke-dasharray="4 4"/>`;
    g += `<polyline fill="none" stroke="var(--s1)" stroke-width="2.5" points="${pts.map(p => `${X(p.t)},${Y(p.lb)}`).join(' ')}"/>`;
    g += pts.map(p => `<circle cx="${X(p.t)}" cy="${Y(p.lb)}" r="4" fill="var(--s1)"/>`).join('');
    g += `<text x="${pl}" y="${Hh - 6}">${fD(t0)}</text><text x="${W - pr}" y="${Hh - 6}" text-anchor="end">${fD(t1)}</text>`;
    html += `<svg class="chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Weight over time">${g}</svg>`;
    const days = (pts.at(-1).t - pts[0].t) / D;
    if (days >= 3) html += `<p class="note">Change: ${((pts.at(-1).lb - pts[0].lb) * 16 / days * 7).toFixed(1)} oz a week over ${Math.round(days)} days. Dashed line: 9 lb.</p>`;
  }
  html += `<table><thead><tr><th>Date</th><th class="n">Weight</th><th class="n">kg</th></tr></thead><tbody>${[...WTS].reverse().slice(0, 8).map(w => `<tr><td>${fD(w.t)}</td><td class="n">${lbOz(w.g)}</td><td class="n">${(w.g / 1000).toFixed(2)}</td></tr>`).join('')}</tbody></table>`;
  $('tr-weight').innerHTML = html;
}

// ---------- render: history ----------
let editing = null, hFilter = 'all', hDays = 14;
const ICON = { feed: '🍼', sleep: '🌙', diaper: '💧', weight: '⚖️', note: '📝' };
const MILK = { formula: 'formula', breast: 'breast milk', mixed: 'mixed' };
function summary(e) {
  switch (e.type) {
    case 'feed': return `${fA(e.ml)}${e.offered && e.offered !== e.ml ? ` of ${fA(e.offered)}` : ''}${e.milk ? ' · ' + MILK[e.milk] : ''}${e.spit && e.spit !== 'none' ? ' · ' + e.spit + ' spit-up' : ''}`;
    case 'sleep': return e.end ? `Slept ${fDur((parse(e.end) - parse(e.at)) / H)} until ${fT(parse(e.end))}` : 'Fell asleep (still asleep)';
    case 'diaper': return { wet: 'Wet diaper', dirty: 'Dirty diaper', both: 'Wet and dirty diaper' }[e.kind] || 'Diaper';
    case 'weight': return `Weight ${lbOz(e.g)}`;
    case 'note': return e.text;
  }
  return e.type;
}
function editForm(e) {
  const f = [];
  f.push(`<label>${e.type === 'sleep' ? 'Fell asleep' : 'Time'}<input type="datetime-local" name="at" value="${esc(e.at)}" required></label>`);
  if (e.type === 'feed') f.push(`<label>Taken (${UNIT})<input type="number" name="ml" value="${toIn(e.ml)}" ${inAttrs()} required></label><label>Offered (${UNIT})<input type="number" name="offered" value="${toIn(e.offered)}" ${inAttrs()}></label><label>Milk<select name="milk"><option value="">Not recorded</option>${Object.entries(MILK).map(([k, l]) => `<option value="${k}"${e.milk === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label>Spit-up<select name="spit"><option value="">Not recorded</option>${['none', 'small', 'large'].map(k => `<option value="${k}"${e.spit === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>`);
  if (e.type === 'sleep') f.push(`<label>Woke up<input type="datetime-local" name="end" value="${esc(e.end || '')}"></label>`);
  if (e.type === 'diaper') f.push(`<label>Kind<select name="kind">${['wet', 'dirty', 'both'].map(k => `<option${e.kind === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>`);
  if (e.type === 'weight') { const tot = e.g / G_PER_LB * 16; f.push(`<label>Pounds<input type="number" name="lb" value="${Math.floor(tot / 16)}" min="0" max="40" required></label><label>Ounces<input type="number" name="oz" value="${(Math.round((tot % 16) * 10) / 10)}" min="0" max="15.9" step="0.1"></label>`); }
  if (e.type === 'feed' || e.type === 'note') f.push(`<label>Note<input type="text" name="${e.type === 'note' ? 'text' : 'note'}" value="${esc(e.type === 'note' ? e.text : e.note || '')}" maxlength="300"${e.type === 'note' ? ' required' : ''}></label>`);
  return `<form data-edit="${esc(e.id)}">${f.join('')}<div class="eacts"><button class="btn" type="submit">Save</button><button class="btn sec" type="button" data-cancel>Cancel</button><button class="btn del" type="button" data-del="${esc(e.id)}">Delete</button></div></form>`;
}
function renderHistory() {
  const now = Date.now();
  const show = e => hFilter === 'all' || e.type === hFilter || (hFilter === 'other' && (e.type === 'weight' || e.type === 'note'));
  const list = EV.map(e => ({ ...e, t: parse(e.at) })).filter(e => !isNaN(e.t) && show(e)).sort((a, b) => b.t - a.t);
  const groups = {}; list.forEach(e => (groups[dayKey(e.t)] ??= []).push(e));
  const keys = Object.keys(groups);
  $('hist').innerHTML = keys.slice(0, hDays).map(d => {
    const es = groups[d], fs = es.filter(e => e.type === 'feed'), dt = parse(d + 'T00:00');
    const sum = [fs.length ? `${(fs.reduce((s, f) => s + f.ml, 0) / ML).toFixed(1)} oz · ${fs.length} feeds` : '', SLEEPS.some(s => s.t < dt + D && sleepEnd(s, now) > dt) ? fH(sleepIn(dt, Math.min(dt + D, now), now)) + ' sleep' : '', DIAP.some(x => dayKey(x.t) === d) ? `${wetIn(dt, dt + D)} wet · ${dirtyIn(dt, dt + D)} dirty` : ''].filter(Boolean).join(' · ');
    return `<div class="day"><h3>${fD(dt + 12 * H)}<span>${sum}</span></h3><ul class="hist">${es.map(e => `<li>${editing === e.id ? editForm(e) : `<div class="r"><b>${fT(e.t)}</b><span class="ico" aria-hidden="true">${ICON[e.type] || '•'}</span><span class="d">${esc(summary(e))}<span class="who">${[e.by, e.src === 'import' ? 'from Notes' : e.src === 'artifact' ? 'from the claude.ai planner' : '', e.type !== 'note' ? e.note : ''].filter(Boolean).map(esc).join(' · ')}</span></span><button type="button" data-ed="${esc(e.id)}" aria-label="Edit ${esc(summary(e))} at ${fT(e.t)}">Edit</button></div>`}</li>`).join('')}</ul></div>`;
  }).join('') || '<p class="note">Nothing logged yet.</p>';
  $('h-more').hidden = keys.length <= hDays;
}
$('h-filter').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; hFilter = b.dataset.f; $('h-filter').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderHistory(); });
$('h-more').addEventListener('click', () => { hDays += 14; renderHistory(); });
$('hist').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.ed) { editing = b.dataset.ed; renderHistory(); }
  else if ('cancel' in b.dataset) { editing = null; renderHistory(); }
  else if (b.dataset.del) {
    const ev = EV.find(x => x.id === b.dataset.del); if (!ev) return; editing = null;
    sync.remove(ev); toast(`Deleted: ${summary(ev)}`, () => sync.put({ ...ev, deleted: false }));
  }
});
$('hist').addEventListener('submit', e => {
  e.preventDefault(); const fm = e.target, ev = EV.find(x => x.id === fm.dataset.edit); if (!ev) return;
  const v = n => fm.elements[n]?.value ?? '', num = n => v(n) === '' ? null : +v(n);
  const next = { ...ev, at: v('at') };
  if (ev.type === 'feed') Object.assign(next, { ml: fromIn(v('ml')), offered: fromIn(v('offered')), milk: v('milk') || null, spit: v('spit') || null, note: v('note') || undefined });
  if (ev.type === 'sleep') { next.end = v('end') || null; if (next.end && parse(next.end) <= parse(next.at)) { toast('Wake-up has to be after falling asleep'); return; } }
  if (ev.type === 'diaper') next.kind = v('kind');
  if (ev.type === 'weight') next.g = Math.round(((num('lb') || 0) * 16 + (num('oz') || 0)) / 16 * G_PER_LB);
  if (ev.type === 'note') next.text = v('text');
  editing = null; sync.put(clean(next), ev.at); toast('Saved');
});
const clean = o => { const r = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined && k !== 't' && k !== 't1') r[k] = v; return r; };

// ---------- logging ----------
const me = () => localStorage.getItem('fp-name') || user?.displayName?.split(' ')[0] || '';
function add(ev) {
  if (!sync) { toast('Sign in in Settings first'); location.hash = '#settings'; return null; }
  const e = clean({ id: uid(), by: me(), created: Date.now(), ...ev });
  sync.put(e); return e;
}
const undoAdd = e => () => sync.remove(e);
function openTile(k, open) {
  document.querySelectorAll('.tile').forEach(t => {
    const on = t.dataset.k === k ? (open ?? $('lf-' + k).hidden) : false;
    $('lf-' + t.dataset.k).hidden = !on; t.classList.toggle('open', on); t.querySelector('.tx').setAttribute('aria-expanded', on);
  });
  resetTimes();
  if (k === 'note' && !$('lf-note').hidden) $('no-t').focus();
  if (k === 'sleep' && !$('lf-sleep').hidden && !$('sl-a').value) { $('sl-a').value = toStr(new Date(Date.now() - 2 * H)); $('sl-b').value = toStr(new Date()); }
}
$('logbox').addEventListener('click', e => {
  const tile = e.target.closest('.tile'); if (!tile) return; const k = tile.dataset.k;
  const op = e.target.closest('[data-open]'); if (op) { openTile(op.dataset.open, true); return; }
  if (e.target.closest('.tx') || (e.target.closest('.th') && !e.target.closest('button'))) { openTile(k); return; }
  const q = e.target.closest('[data-q]');
  if (q) {
    const ml = fromIn(q.dataset.q), at = toStr(new Date());
    const ev = add({ type: 'feed', at, ml, offered: null, milk: pills.milk || null, spit: null }); if (ev) toast(`Logged ${fA(ml)}${ev.milk ? ' ' + MILK[ev.milk].toLowerCase() : ''} at ${fT(parse(at))}`, undoAdd(ev));
    return;
  }
  const sb = e.target.closest('[data-sleep]');
  if (sb) { if (sb.dataset.sleep === 'start') { const ev = add({ type: 'sleep', at: toStr(new Date()), end: null }); if (ev) toast(`Asleep from ${fT(Date.now())}`, undoAdd(ev)); } else wake(); return; }
  const db = e.target.closest('#q-diaper [data-kind]');
  if (db) {
    const at = !$('lf-diaper').hidden && $('d-at').value ? $('d-at').value : toStr(new Date());
    const ev = add({ type: 'diaper', at, kind: db.dataset.kind }); if (!ev) return;
    resetTimes(true); toast(`${db.textContent} diaper at ${fT(parse(at))}`, undoAdd(ev));
  }
});
function setUnit(u, keep = true) {
  const was = keep ? [fromIn($('f-ml').value), fromIn($('f-off').value)] : [null, null];
  UNIT = u; localStorage.setItem('fp-unit', u);
  $('unit').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.u === u));
  document.querySelectorAll('.u').forEach(x => x.textContent = u);
  ['f-ml', 'f-off'].forEach(id => { const i = $(id); i.min = 0; i.step = u === 'oz' ? '0.25' : '5'; i.max = u === 'oz' ? '14' : '400'; i.inputMode = u === 'oz' ? 'decimal' : 'numeric'; });
  $('f-ml').value = toIn(was[0]); $('f-off').value = toIn(was[1]);
  $('chips').innerHTML = CHIPS[u].map(v => `<button type="button" data-v="${v}" aria-pressed="false">${u === 'oz' ? qOz(v) : v}</button>`).join('');
  $('chips').classList.toggle('oz', u === 'oz');
  syncChips();
}
const syncChips = () => $('chips').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', $('f-ml').value !== '' && Math.abs(+x.dataset.v - +$('f-ml').value) < 1e-6));
$('unit').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.dataset.u === UNIT) return; setUnit(b.dataset.u); if (typeof renderAll === 'function' && sync) renderAll(); });
setUnit(UNIT, false);
$('chips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('f-ml').value = b.dataset.v; syncChips(); });
$('f-ml').addEventListener('input', syncChips);
const pills = {};
document.querySelectorAll('.pills').forEach(p => p.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const n = p.dataset.name;
  pills[n] = pills[n] === b.dataset.v ? null : b.dataset.v;
  p.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === pills[n]));
  if (n === 'milk') milkTouched = true;
}));
const setPill = (n, v) => { pills[n] = v || null; document.querySelector(`.pills[data-name=${n}]`).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === pills[n])); };
// Milk type starts at the shared default; a pick in the form lasts until that feed is logged.
let milkTouched = false;
setPill('milk', S.milk || null); setPill('spit', null);

const touched = new Set();
document.querySelectorAll('input.when').forEach(i => i.addEventListener('input', () => touched.add(i.id)));
function resetTimes(force) {
  document.querySelectorAll('input.when').forEach(i => { if ((force || !touched.has(i.id)) && document.activeElement !== i) { i.value = toStr(new Date()); if (force) touched.delete(i.id); } });
  if (!$('w-d').value) $('w-d').value = dayKey(Date.now());
}
$('lf-feed').addEventListener('submit', e => {
  e.preventDefault(); const ml = fromIn($('f-ml').value); if (!(ml != null && ml >= 0)) return;
  const at = $('f-at').value || toStr(new Date());
  const ev = add({ type: 'feed', at, ml, offered: fromIn($('f-off').value), milk: pills.milk || null, spit: pills.spit || null, note: $('f-note').value.trim() || undefined });
  if (!ev) return;
  $('f-ml').value = ''; $('f-off').value = ''; $('f-note').value = ''; setPill('spit', null); milkTouched = false; setPill('milk', S.milk || null); syncChips(); resetTimes(true); openTile('feed', false);
  toast(`Logged ${fA(ml)}${ev.milk ? ' ' + MILK[ev.milk].toLowerCase() : ''} at ${fT(parse(at))}`, undoAdd(ev));
});
$('n-wake').addEventListener('click', wake);
function wake() {
  const sl = asleep(); if (!sl) return;
  const end = toStr(new Date()), prev = clean(sl);
  if (parse(end) <= sl.t) { sync.remove(prev); toast('Sleep removed (under a minute)'); return; }
  sync.put({ ...prev, end }); toast(`Slept ${fDur((parse(end) - sl.t) / H)}`, () => sync.put({ ...prev, end: null }));
}
$('lf-sleep').addEventListener('submit', e => {
  e.preventDefault(); const a = $('sl-a').value, b = $('sl-b').value;
  if (!a || !b || parse(b) <= parse(a)) { toast('Wake-up has to be after falling asleep'); return; }
  const ev = add({ type: 'sleep', at: a, end: b }); if (!ev) return;
  $('sl-a').value = ''; $('sl-b').value = ''; openTile('sleep', false); toast(`Added ${fDur((parse(b) - parse(a)) / H)} of sleep`, undoAdd(ev));
});
$('lf-diaper').addEventListener('submit', e => e.preventDefault());
$('lf-weight').addEventListener('submit', e => {
  e.preventDefault(); const lb = +$('w-lb').value, o = +($('w-oz').value || 0);
  if (!(lb > 0) || o < 0 || o >= 16) { toast('Check the pounds and ounces'); return; }
  const g = Math.round((lb * 16 + o) / 16 * G_PER_LB);
  const wd = $('w-d').value, ev = add({ type: 'weight', at: wd === dayKey(Date.now()) ? toStr(new Date()) : wd + 'T12:00', g }); if (!ev) return;
  $('w-lb').value = ''; $('w-oz').value = ''; openTile('weight', false); toast(`Logged ${lbOz(g)}`, undoAdd(ev));
});
$('lf-note').addEventListener('submit', e => {
  e.preventDefault(); const t = $('no-t').value.trim(); if (!t) return;
  const ev = add({ type: 'note', at: $('no-at').value || toStr(new Date()), text: t }); if (!ev) return;
  $('no-t').value = ''; resetTimes(true); openTile('note', false); toast('Note added', undoAdd(ev));
});

let tt = null, undoFn = null;
function toast(msg, undo) { $('toast-t').textContent = msg; undoFn = undo || null; $('toast-u').hidden = !undo; $('toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => $('toast').hidden = true, 7000); }
$('toast-u').addEventListener('click', () => { $('toast').hidden = true; if (undoFn) undoFn(); });

// ---------- settings ----------
const SKEYS = ['birth', 'wake', 'bed', 'pbed', 'gap', 'small', 'oz', 'milk'];
const fillSettings = () => { SKEYS.forEach(k => { const el = $('s-' + k); if (document.activeElement !== el) el.value = S[k] ?? ''; }); if (!milkTouched) setPill('milk', S.milk || null); };
SKEYS.forEach(k => $('s-' + k).addEventListener('change', () => {
  if (!sync) return; const el = $('s-' + k);
  sync.setSettings({ [k]: el.type === 'number' && el.value !== '' ? +el.value : el.value });
}));
const authMsg = e => ({ 'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.', 'auth/user-not-found': 'No account with that email. Tap Create account.', 'auth/email-already-in-use': 'That email already has an account. Tap Sign in.', 'auth/weak-password': 'Use at least 8 characters.', 'auth/popup-closed-by-user': 'Sign-in was closed before it finished.', 'auth/network-request-failed': 'No connection. Try again when online.', 'auth/unauthorized-domain': 'This web address isn\'t on the Firebase project\'s authorized domains yet.' }[e.code] || 'Could not sign in: ' + (e.code || e.message));
function fillAcct() {
  $('acct-out').hidden = !!user; $('acct-in').hidden = !user; $('a-out').hidden = !user;
  if (user) { $('a-who').innerHTML = `Signed in as <b>${esc(user.email || user.displayName || 'you')}</b>.`; if (document.activeElement !== $('c-name')) $('c-name').value = me(); }
}
$('c-name').addEventListener('change', () => localStorage.setItem('fp-name', $('c-name').value.trim()));
$('a-google').addEventListener('click', async () => { $('a-msg').textContent = 'Opening Google…'; justSignedIn = true; try { await google(); $('a-msg').textContent = ''; } catch (e) { $('a-msg').textContent = authMsg(e); } });
$('a-email').addEventListener('submit', async e => { e.preventDefault(); $('a-msg').textContent = 'Signing in…'; justSignedIn = true; try { await emailIn($('a-em').value.trim(), $('a-pw').value); $('a-msg').textContent = ''; } catch (err) { $('a-msg').textContent = authMsg(err); } });
$('a-new').addEventListener('click', async () => { if (!$('a-email').reportValidity()) return; try { await emailUp($('a-em').value.trim(), $('a-pw').value); $('a-msg').textContent = 'Account created. Open the email we just sent, tap the link, then come back and sign in.'; await out(); } catch (err) { $('a-msg').textContent = authMsg(err); } });
function renderMembers() {
  const m = sync?.members, mine = user?.email?.toLowerCase();
  $('mem').hidden = !(m && mine && m.owner === mine);
  if ($('mem').hidden) return;
  $('mem-list').innerHTML = m.emails.map(e => `<li><span>${esc(e)}</span><span></span>${e === m.owner ? '<span class="tag">owner</span>' : `<button type="button" class="btn del" data-rm="${esc(e)}" style="min-height:36px;padding:0 12px">Remove</button>`}</li>`).join('');
}
$('mem-list').addEventListener('click', async e => {
  const b = e.target.closest('[data-rm]'); if (!b || !confirm(`Remove ${b.dataset.rm}? They will lose access straight away.`)) return;
  try { await sync.setMembers(sync.members.emails.filter(x => x !== b.dataset.rm)); toast('Removed'); } catch (err) { toast('Could not remove: ' + (err.code || err.message)); }
});
$('mem-add').addEventListener('submit', async e => {
  e.preventDefault(); const em = $('mem-em').value.trim().toLowerCase(); if (!em) return;
  if (sync.members.emails.includes(em)) { toast('Already on the list'); return; }
  try { await sync.setMembers([...sync.members.emails, em]); $('mem-em').value = ''; toast(`Added ${em}. Send them the app link.`); } catch (err) { toast('Could not add: ' + (err.code || err.message)); }
});
$('a-out').addEventListener('click', async () => { if (sync?.pendingCount() && !confirm('Some entries have not synced yet. Sign out anyway?')) return; await out(); });
$('x-json').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ events: EV, settings: S }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `baby-log-backup-${dayKey(Date.now())}.json`; a.click();
});
$('x-imp').addEventListener('change', async () => {
  const f = $('x-imp').files[0]; if (!f || !sync) return;
  try {
    const d = JSON.parse(await f.text()), list = Array.isArray(d) ? d : d.events || [];
    if (!confirm(`Import ${list.length} entries? Entries with the same id are replaced.`)) return;
    const n = await sync.importEvents(list);
    if (d.settings && !Object.keys(sync.settingsData()).length) await sync.importSettings(d.settings);
    toast(`Imported ${n} entries`);
  } catch (e) { toast('Could not import: ' + (e.code || e.message)); }
  $('x-imp').value = '';
});
$('x-csv').addEventListener('click', () => {
  const cols = ['type', 'date', 'time', 'end', 'ml', 'offered', 'milk', 'spit', 'kind', 'weight_lb', 'text', 'by', 'id'];
  const rows = EV.map(e => ({ ...e, t: parse(e.at) })).sort((a, b) => a.t - b.t).map(e => [e.type, e.at.slice(0, 10), e.at.slice(11), e.end || '', e.ml ?? '', e.offered ?? '', e.milk || '', e.spit || '', e.kind || '', e.g ? (e.g / G_PER_LB).toFixed(2) : '', e.text || e.note || '', e.by || '', e.id]);
  const csv = [cols, ...rows].map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `baby-log-${dayKey(Date.now())}.csv`; a.click();
});

// ---------- status ----------
function showStatus(state, err) {
  const st = $('status'), sy = $('sync');
  if (!configured) { st.hidden = false; st.textContent = 'This app isn\'t linked to its Firebase project yet.'; sy.textContent = ''; return; }
  if (!user) { st.hidden = false; st.innerHTML = '<a href="#settings">Sign in</a> to see and add to the log.'; sy.textContent = ''; return; }
  const n = sync?.pendingCount() || 0;
  sy.classList.toggle('bad', state === 'error' || (state === 'offline' && n > 0));
  sy.textContent = state === 'syncing' ? 'Syncing…' : state === 'offline' ? (n ? `Offline · ${n} to sync` : 'Offline') : state === 'error' ? 'Sync problem' : n ? `${n} to sync` : 'Synced';
  if (state === 'error') {
    st.hidden = false;
    st.textContent = err?.code === 'permission-denied' ? (user.emailVerified === false ? 'Verify your email first: open the link in the email we sent, then sign out and back in.' : `${user.email} isn't on this log's member list. Ask the owner to add it in Firebase.`) : `Sync problem: ${err?.code || err?.message || 'unknown'}. Entries are kept on this phone and will retry.`;
  } else if (!EV.length && state === 'ok') { st.hidden = false; st.textContent = 'Signed in. Nothing logged yet. To bring in earlier history, import a backup file in Settings.'; }
  else st.hidden = true;
  $('x-info').textContent = sync ? `${EV.length} entries.` : '';
}

// ---------- routing ----------
const VIEWS = ['now', 'trends', 'history', 'settings'];
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'now';
  VIEWS.forEach(x => { $('v-' + x).hidden = x !== v; $('t-' + x).removeAttribute('aria-current'); if (x === v) $('t-' + x).setAttribute('aria-current', 'page'); });
  if (v === 'history') renderHistory();
  if (v === 'trends') renderTrends();
  window.scrollTo(0, 0);
}
addEventListener('hashchange', route);

function renderAll() {
  renderNow(); fillSettings(); renderMembers();
  if (!$('v-trends').hidden) renderTrends();
  if (!$('v-history').hidden && !editing) renderHistory();
}

// ---------- boot ----------
function start() {
  sync?.stop();
  sync = new Sync({ onChange: () => { ingest(); renderAll(); showStatus(sync.state, sync.error); }, onStatus: showStatus });
  ingest(); renderAll();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { resetTimes(); renderNow(); } });
setInterval(() => { resetTimes(); renderNow(); }, 30000);

resetTimes(); route(); ingest(); renderAll(); showStatus();
onUser(u => {
  user = u; fillAcct();
  if (u) { start(); if (justSignedIn && location.hash === '#settings') location.hash = '#now'; justSignedIn = false; }
  else { sync?.stop(); sync = null; ingest(); renderAll(); showStatus(); if (configured) location.hash = '#settings'; }
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
