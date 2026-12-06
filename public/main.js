import { Recorder, photoToB64, speakLocal, pcmToWavUrl } from './audio.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rs = (p) => 'Rs ' + (Math.round(p) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const STATUS = { draft: 'Listening', in_progress: 'In progress', awaiting_customer: 'Waiting for customer', awaiting_manager: 'Waiting for manager', completed: 'Completed', rejected: 'Declined' };
const LANGS = { mr: 'Marathi', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', bn: 'Bengali', gu: 'Gujarati', en: 'English' };

let jobs = [], current = null, view = 'bay', lastData = null, busy = false, prevStatus = {};

async function api(path, data) {
  const res = await fetch(path, data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await res.json().catch(() => ({ error: 'Bad response' }));
  if (!res.ok) throw new Error(out.error || 'Request failed');
  return out;
}
function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2600); }

// ---------- tabs ----------
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  view = b.dataset.view;
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  for (const v of ['bay', 'customer', 'manager', 'about']) $('#v-' + v).classList.toggle('hidden', v !== view);
  render();
});

// ---------- data ----------
async function refresh() {
  try {
    const d = await api('/api/jobs');
    lastData = d; jobs = d.jobs;
    if (current) current = jobs.find((j) => j.id === current.id) || null;
    const qJob = new URLSearchParams(location.search).get('job');
    if (!current && qJob) current = jobs.find((j) => j.id === qJob) || null;
    if (!current && jobs.length) current = jobs.find((j) => !['completed', 'rejected'].includes(j.status)) || jobs[0];
    for (const j of jobs) {
      if (prevStatus[j.id] && prevStatus[j.id] !== j.status && j.id === current?.id) {
        if (j.status === 'in_progress' && prevStatus[j.id] === 'awaiting_customer') { toast('Customer approved ' + j.id); speakLocal('Customer ne approve kar diya. Kaam shuru karo.'); }
        if (j.status === 'rejected') toast(j.id + ' declined');
      }
      prevStatus[j.id] = j.status;
    }
    render();
  } catch (e) { console.warn(e); }
}

async function ensureJob() {
  if (current && !['completed', 'rejected'].includes(current.status)) return current;
  const { job } = await api('/api/jobs', { limit_rs: 1500, customer_lang: 'mr' });
  current = job; prevStatus[job.id] = job.status; await refresh();
  return current;
}

// ---------- render ----------
function render() {
  renderStrip();
  if (view === 'bay') renderCard();
  if (view === 'customer') renderCustomer();
  if (view === 'manager') renderManager();
}

function renderStrip() {
  const s = $('#jobstrip');
  s.innerHTML = jobs.map((j) => `<button class="jobchip s-${j.status} ${current && j.id === current.id ? 'on' : ''}" data-id="${j.id}"><span class="dot"></span><b>${j.id}</b> ${esc(j.vehicle.number || 'new vehicle')}</button>`).join('') + `<button class="jobchip" id="newJob">+ New job card</button>`;
}
$('#jobstrip').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'newJob') { const { job } = await api('/api/jobs', { limit_rs: 1500, customer_lang: 'mr' }); current = job; $('#feed').innerHTML = ''; await refresh(); return; }
  current = jobs.find((j) => j.id === b.dataset.id); render();
});

let lastSig = '';
function renderCard() {
  const w = $('#jobcardWrap');
  const j = current;
  if (!j) { w.innerHTML = `<div class="card"><div class="empty-state"><div class="big">No job card yet</div>Speak or type the first job, or try an example on the left.</div></div>`; lastSig = ''; return; }
  const sig = JSON.stringify([j.id, j.revision, j.status, j.vehicle, j.customer, j.customer_message && j.customer_message.revision]);
  if (sig === lastSig) return; // avoid re-animating on every poll
  const fresh = !lastSig.startsWith('["' + j.id + '"');
  lastSig = sig;
  const pct = j.customer.limit_paise ? Math.min(100, (j.estimate.total / j.customer.limit_paise) * 100) : 100;
  const over = j.estimate.total > j.customer.limit_paise;
  const stamp = j.status === 'completed' ? '<div class="stamp ok">DONE</div>' : j.status === 'rejected' ? '<div class="stamp bad">DECLINED</div>' :
    j.status === 'awaiting_customer' ? '<div class="stamp wait">ASKED CUSTOMER</div>' : j.status === 'awaiting_manager' ? '<div class="stamp mgr">MANAGER</div>' :
    (j.customer_decision && j.customer_decision.revision === j.revision && j.customer_decision.decision === 'approve') ? '<div class="stamp ok">APPROVED</div>' : '';
  w.innerHTML = `<div class="card jobcard" style="${fresh ? '' : 'animation:none'}">
    ${stamp}
    <div class="jc-head">
      <div><span class="label">Job card ${j.id} · rev ${j.revision}</span><div style="margin-top:8px"><span class="plate ${j.vehicle.number ? '' : 'empty'}">${esc(j.vehicle.number || 'MH00 XX 0000')}</span></div></div>
      <span class="pill s-${j.status}">${STATUS[j.status]}</span>
    </div>
    <div class="meta"><span>Model <b>${esc(j.vehicle.model || '—')}</b></span><span>Odometer <b>${j.vehicle.odometer_km ? j.vehicle.odometer_km.toLocaleString('en-IN') + ' km' : '—'}</b></span>${j.flags.warranty ? '<span>Warranty <b>claimed</b></span>' : ''}${j.flags.discount_pct ? '<span>Discount <b>' + j.flags.discount_pct + '%</b></span>' : ''}</div>
    ${j.lines.length ? `<table class="lines"><thead><tr><th>Work</th><th class="num">Part</th><th class="num">Labour</th></tr></thead><tbody>
      ${j.lines.map((l, i) => `<tr style="animation-delay:${fresh ? i * 0.06 : 0}s"><td><b>${esc(l.name)}</b>${l.qty > 1 ? ' × ' + l.qty : ''}<br><span class="stock ${l.stock_note && l.stock_note.startsWith('Reserved') ? 'moved' : l.stock_note && l.stock_note.startsWith('Out') ? 'out' : ''}">${esc(l.stock_note || '')}${l.eta ? ' · ' + esc(l.eta) : ''}</span></td><td class="num">${l.part_paise ? rs(l.part_paise) : '—'}</td><td class="num">${rs(l.labour_paise)}</td></tr>`).join('')}
    </tbody></table>
    <div class="totals"><div><span>Parts</span><span>${rs(j.estimate.parts)}</span></div><div><span>Labour</span><span>${rs(j.estimate.labour)}</span></div>
      ${j.estimate.discount ? `<div><span>Discount</span><span>− ${rs(j.estimate.discount)}</span></div>` : ''}${j.estimate.warranty ? `<div><span>Warranty (parts)</span><span>− ${rs(j.estimate.warranty)}</span></div>` : ''}
      <div class="grand"><span>Estimate</span><b>${rs(j.estimate.total)}</b></div></div>
    <div class="limitbar ${over ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    <div style="font-size:12.5px;color:var(--muted)">${over ? 'Above' : 'Within'} the customer's pre-approved ${rs(j.customer.limit_paise)}</div>`
    : `<div class="empty-state"><div class="big">Listening…</div>Say the vehicle number and the work.</div>`}
    <div class="cust">
      <input class="input" id="cName" placeholder="Customer name" value="${esc(j.customer.name)}" />
      <input class="input" id="cLimit" type="number" min="0" step="100" value="${j.customer.limit_paise / 100}" title="Pre-approved limit (Rs)" />
      <select class="input" id="cLang">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === j.customer.lang ? 'selected' : ''}>${v}</option>`).join('')}</select>
    </div>
    ${j.customer_message && j.status === 'awaiting_customer' ? `<div class="notice"><span class="label">Voice note sent to customer · ${LANGS[j.customer_message.lang] || ''}</span><div class="script">${esc(j.customer_message.script)}</div><div class="en">${esc(j.customer_message.english)}</div><div class="actions" style="margin-top:8px"><button class="btn" data-act="play">▶ Play voice note</button><button class="btn" data-act="custview">Open customer view</button></div></div>` : ''}
    <div class="actions">
      <button class="btn ok" data-act="complete" ${j.status === 'in_progress' ? '' : 'disabled'}>Mark job complete</button>
      <button class="btn" data-act="custview">Customer view</button>
      <button class="btn" data-act="manager">Manager view</button>
    </div>
  </div>`;
}

$('#jobcardWrap').addEventListener('change', async (e) => {
  if (!current || !['cName', 'cLimit', 'cLang'].includes(e.target.id)) return;
  try {
    const { job } = await api(`/api/jobs/${current.id}/limit`, { limit_rs: Number($('#cLimit').value), customer_lang: $('#cLang').value, customer_name: $('#cName').value });
    current = job; lastSig = ''; await refresh();
  } catch (err) { toast(err.message); }
});
$('#jobcardWrap').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]'); if (!b || !current) return;
  const act = b.dataset.act;
  if (act === 'complete') {
    try { const { job } = await api(`/api/jobs/${current.id}/complete`, {}); current = job; lastSig = ''; speakLocal('Job complete. Bill ' + Math.round(job.estimate.total / 100) + ' rupaye.'); await refresh(); } catch (err) { toast(err.message); }
  }
  if (act === 'custview') document.querySelector('#tabs button[data-view="customer"]').click();
  if (act === 'manager') document.querySelector('#tabs button[data-view="manager"]').click();
  if (act === 'play') playNote(current, b);
});

async function playNote(j, btn) {
  btn.disabled = true; btn.textContent = 'Generating voice…';
  try {
    const { audio } = await api('/api/speak', { text: j.customer_message.script });
    if (audio) new Audio(pcmToWavUrl(audio.b64, audio.mime)).play();
    else speakLocal(j.customer_message.script, j.customer_message.lang + '-IN');
  } catch { speakLocal(j.customer_message.script, j.customer_message.lang + '-IN'); }
  btn.disabled = false; btn.textContent = '▶ Play voice note';
}

// ---------- mechanic input ----------
function feed(html, cls) { const d = document.createElement('div'); d.className = 'bubble ' + cls; d.innerHTML = html; const f = $('#feed'); f.prepend(d); while (f.children.length > 6) f.lastChild.remove(); }
function setBusy(on, hint) { busy = on; $('#mic').classList.toggle('busy', on); $('#micHint').textContent = hint || (on ? 'Gemini is listening back…' : 'Tap the mic and speak the job'); }

async function afterAgent(r) {
  current = r.job; lastSig = '';
  if (r.heard) feed(`<span class="label">Heard</span>“${esc(r.heard)}”`, 'heard');
  if (r.say) { feed(`<span>🔊</span><div><span class="label">Agent says</span>${esc(r.say)}</div>`, 'say'); speakLocal(r.say, 'hi-IN'); }
  await refresh();
}

const rec = new Recorder($('#wave'));
let recording = false;
$('#mic').addEventListener('click', async () => {
  if (busy) return;
  if (!recording) {
    try { await rec.start(); recording = true; $('#mic').classList.add('rec'); $('#micHint').textContent = 'Listening… tap again to send'; }
    catch { toast('Microphone blocked. Allow mic access, or type below.'); }
    return;
  }
  recording = false; $('#mic').classList.remove('rec');
  const audio = await rec.stop();
  if (audio.seconds < 0.6) { setBusy(false, 'Too short, try again'); return; }
  setBusy(true);
  try { const j = await ensureJob(); await afterAgent(await api(`/api/jobs/${j.id}/voice`, { audio })); }
  catch (e) { feed(esc(e.message), 'err'); }
  setBusy(false);
});

async function sendText(text) {
  if (!text.trim() || busy) return;
  setBusy(true, 'Gemini is reading…');
  try { const j = await ensureJob(); await afterAgent(await api(`/api/jobs/${j.id}/text`, { text })); $('#say').value = ''; }
  catch (e) { feed(esc(e.message), 'err'); }
  setBusy(false);
}
$('#sendText').addEventListener('click', () => sendText($('#say').value));
$('#say').addEventListener('keydown', (e) => e.key === 'Enter' && sendText($('#say').value));
$('#examples').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) sendText(b.textContent); });
$('#photo').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return; e.target.value = '';
  setBusy(true, 'Gemini is reading the photo…');
  try {
    const j = await ensureJob();
    const r = await api(`/api/jobs/${j.id}/photo`, { image: await photoToB64(f) });
    current = r.job; lastSig = '';
    feed(`<span>📷</span><div><span class="label">Photo · ${esc(r.photo.what.replace('_', ' '))}</span>${esc(r.photo.observation)}${r.photo.odometer_km ? ' · ' + r.photo.odometer_km + ' km' : ''}${r.photo.vehicle_number ? ' · ' + esc(r.photo.vehicle_number) : ''}</div>`, 'say');
    await refresh();
  } catch (err) { feed(esc(err.message), 'err'); }
  setBusy(false);
});

// ---------- customer tab ----------
function renderCustomer() {
  const j = current;
  if (!j) { $('#custTitle').textContent = 'No job yet'; return; }
  const link = location.origin + '/c/' + j.id;
  $('#custTitle').textContent = j.id + ' · ' + (j.vehicle.number || 'new vehicle');
  $('#custLink').value = link; $('#openLink').href = link;
  const ph = $('#phone'); if (ph.dataset.src !== link) { ph.src = link + '?embed=1'; ph.dataset.src = link; }
  const cd = j.customer_decision;
  $('#custInfo').innerHTML = `Status: <b>${STATUS[j.status]}</b><br>Estimate: <b>${rs(j.estimate.total)}</b> against a pre-approved <b>${rs(j.customer.limit_paise)}</b><br>Language: <b>${LANGS[j.customer.lang]}</b>` +
    (cd ? `<br>Last decision: <b>${cd.decision}</b> by ${cd.via} on revision ${cd.revision}${cd.revision !== j.revision ? ' (old estimate, no longer valid)' : ''}${cd.transcript ? '<br>She said: “' + esc(cd.transcript) + '”' : ''}` : '') +
    (j.status !== 'awaiting_customer' && !cd ? '<br><br>Tip: set the limit below the estimate on the job card (e.g. Rs 1,000) to trigger a customer approval.' : '');
}
$('#copyLink').addEventListener('click', () => { navigator.clipboard?.writeText($('#custLink').value); toast('Link copied'); });

// ---------- manager tab ----------
function renderManager() {
  if (!lastData) return;
  const s = lastData.summary;
  $('#kpis').innerHTML = [['Waiting for customer', s.awaiting_customer], ['Waiting for manager', s.awaiting_manager], ['In progress', s.in_progress], ['Completed', s.completed], ['Billed today', rs(s.billed_paise)]]
    .map(([l, n], i) => `<div class="kpi" style="animation-delay:${i * 0.05}s"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');
  const q = jobs.filter((j) => j.status === 'awaiting_manager' || j.status === 'awaiting_customer');
  $('#queue').innerHTML = q.length ? q.map((j) => `<div class="qitem"><div class="top"><div><b>${j.id}</b> · <span class="plate" style="font-size:14px;padding:2px 8px 2px 24px">${esc(j.vehicle.number || '—')}</span></div><span class="pill s-${j.status}">${STATUS[j.status]}</span></div>
      <div style="margin:8px 0;font-size:14px;color:var(--ink-2)">${j.lines.map((l) => esc(l.name)).join(', ')}<br>Estimate <b>${rs(j.estimate.total)}</b>${j.flags.warranty ? ' · warranty claim' : ''}${j.flags.discount_pct ? ' · ' + j.flags.discount_pct + '% discount asked' : ''}${j.flags.reason ? ' · ' + esc(j.flags.reason) : ''}</div>
      ${j.status === 'awaiting_manager' ? `<div class="actions" style="margin-top:6px"><button class="btn ok" data-m="approve" data-id="${j.id}" data-rev="${j.revision}">Approve</button><button class="btn bad" data-m="reject" data-id="${j.id}" data-rev="${j.revision}">Reject</button></div>` : `<div style="font-size:13px;color:var(--muted)">Customer has the voice note. Managers cannot approve for her.</div>`}</div>`).join('')
    : '<div class="empty-state" style="padding:16px">Nothing waiting. 🎉</div>';
  $('#log').innerHTML = lastData.log.map((l) => `<li><time>${new Date(l.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</time><div><span class="who">${esc(l.actor)}</span>${l.job ? '<b>' + l.job + '</b> · ' : ''}${esc(l.action.replace(/_/g, ' '))}${l.detail ? ' · <span style="color:var(--muted)">' + esc(l.detail) + '</span>' : ''}</div></li>`).join('');
  const st = lastData.stock; const names = {}; jobs.forEach((j) => j.lines.forEach((l) => (names[l.code] = l.name)));
  const codes = Object.keys(st).filter((c) => names[c] || ['BRAKE_SHOE_REAR', 'BATTERY_12V', 'TYRE_REAR', 'ENGINE_OIL_CHANGE'].includes(c));
  $('#stock').innerHTML = `<table class="stocktbl"><thead><tr><th>Part</th><th class="num">Kothrud</th><th class="num">Baner</th><th class="num">Hadapsar</th></tr></thead><tbody>${codes.map((c) => `<tr><td>${esc(names[c] || c.replace(/_/g, ' ').toLowerCase())}</td>${['KOTHRUD', 'BANER', 'HADAPSAR'].map((b) => `<td class="num ${st[c][b] === 0 ? 'zero' : ''}">${st[c][b]}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
$('#queue').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-m]'); if (!b) return;
  try { await api(`/api/jobs/${b.dataset.id}/manager`, { decision: b.dataset.m, revision: Number(b.dataset.rev), note: b.dataset.m === 'approve' ? 'Approved by service manager' : 'Rejected by service manager' }); toast(b.dataset.id + ' ' + b.dataset.m + 'd'); await refresh(); }
  catch (err) { toast(err.message); }
});
async function ask(q) {
  if (!q.trim()) return;
  $('#answer').innerHTML = '<div class="answer">Thinking…</div>';
  try { const { answer } = await api('/api/manager/ask', { question: q }); $('#answer').innerHTML = `<div class="answer">${esc(answer)}</div>`; }
  catch (e) { $('#answer').innerHTML = `<div class="answer" style="color:var(--bad)">${esc(e.message)}</div>`; }
}
$('#askBtn').addEventListener('click', () => ask($('#ask').value));
$('#ask').addEventListener('keydown', (e) => e.key === 'Enter' && ask($('#ask').value));
$('#askEx').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { $('#ask').value = b.textContent; ask(b.textContent); } });
$('#reset').addEventListener('click', async () => { if (!confirm('Clear all demo jobs?')) return; await api('/api/demo/reset', {}); current = null; $('#feed').innerHTML = ''; lastSig = ''; await refresh(); });

const startQuery = new URLSearchParams(location.search);
const startView = (location.hash || '').slice(1) || startQuery.get('view') || '';
if (['customer', 'manager', 'about'].includes(startView)) document.querySelector(`#tabs button[data-view="${startView}"]`).click();
refresh();
setInterval(refresh, 3000);
if (startQuery.get('focus')) setTimeout(() => document.getElementById(startQuery.get('focus'))?.scrollIntoView({ block: 'start' }), 1200);
