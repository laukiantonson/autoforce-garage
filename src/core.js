// AutoForce Garage deterministic workflow core.
// Gemini only turns speech / photos into structured intent. Everything that touches money,
// stock or approvals is decided here, in plain code.
import { CATALOG, BRANCHES, HOME_BRANCH, seedStock } from './catalog.js';

export const DEFAULT_LIMIT_PAISE = 150000; // customer pre-approved Rs 1,500 unless told otherwise
const OPEN = new Set(['draft', 'in_progress', 'awaiting_customer', 'awaiting_manager']);

export function newState() {
  return { seq: 1000, jobs: {}, stock: seedStock(), log: [] };
}

export function rupees(paise) {
  const r = Math.round(paise) / 100;
  return 'Rs ' + r.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

const PLATE_RE = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/;
export function normPlate(s) {
  if (!s) return '';
  return String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
}
export function validPlate(s) {
  return PLATE_RE.test(normPlate(s));
}

export function addLog(state, jobId, actor, action, detail) {
  const entry = { at: new Date().toISOString(), job: jobId || null, actor, action, detail: detail || '' };
  state.log.unshift(entry);
  if (state.log.length > 300) state.log.length = 300;
  if (jobId && state.jobs[jobId]) {
    state.jobs[jobId].log.unshift(entry);
    if (state.jobs[jobId].log.length > 100) state.jobs[jobId].log.length = 100;
  }
  return entry;
}

export function createJob(state, init = {}) {
  state.seq += 1;
  const id = 'JC' + state.seq;
  state.jobs[id] = {
    id,
    created: new Date().toISOString(),
    vehicle: { number: '', model: '', odometer_km: null },
    customer: { name: init.customer_name || '', lang: init.customer_lang || 'mr', limit_paise: init.limit_paise ?? DEFAULT_LIMIT_PAISE },
    lines: [],
    flags: { warranty: false, discount_pct: 0, reason: '' },
    revision: 0,
    signature: '',
    estimate: { parts: 0, labour: 0, discount: 0, total: 0 },
    customer_decision: null,
    manager_decision: null,
    customer_message: null,
    completed: false,
    heard: [],
    log: [],
    status: 'draft',
  };
  addLog(state, id, 'system', 'job_created', 'Job card opened');
  return state.jobs[id];
}

function reservedElsewhere(state, jobId, code, branch) {
  let n = 0;
  for (const j of Object.values(state.jobs)) {
    if (j.id === jobId || j.completed || !OPEN.has(j.status)) continue;
    for (const l of j.lines) if (l.code === code && l.source_branch === branch) n += l.qty;
  }
  return n;
}

export function available(state, jobId, code, branch) {
  const onhand = (state.stock[code] || {})[branch] || 0;
  return onhand - reservedElsewhere(state, jobId, code, branch);
}

function allocate(state, job, line) {
  if (CATALOG[line.code].part === 0) {
    line.source_branch = null; line.stock_note = 'Labour only'; line.eta = null; return;
  }
  if (available(state, job.id, line.code, HOME_BRANCH) >= line.qty) {
    line.source_branch = HOME_BRANCH; line.stock_note = 'In stock here'; line.eta = null; return;
  }
  for (const b of BRANCHES) {
    if (b.id === HOME_BRANCH) continue;
    if (available(state, job.id, line.code, b.id) >= line.qty) {
      line.source_branch = b.id;
      line.stock_note = 'Reserved from ' + b.name;
      line.eta = 'Transfer by next morning';
      return;
    }
  }
  line.source_branch = null; line.stock_note = 'Out of stock in all branches: order raised'; line.eta = 'Supplier 2 days';
}

export function priceJob(job) {
  let parts = 0, labour = 0;
  for (const l of job.lines) {
    const c = CATALOG[l.code];
    l.part_paise = c.part * l.qty;
    l.labour_paise = c.labour;
    l.line_paise = l.part_paise + l.labour_paise;
    parts += l.part_paise; labour += l.labour_paise;
  }
  const pct = Math.max(0, Math.min(50, Math.round(job.flags.discount_pct || 0)));
  const discount = Math.round(((parts + labour) * pct) / 100);
  const warrantyOff = job.flags.warranty ? parts : 0; // warranty covers parts, labour still billed
  job.estimate = { parts, labour, discount, warranty: warrantyOff, total: Math.max(0, parts + labour - discount - warrantyOff) };
  return job.estimate;
}

function signatureOf(job) {
  return JSON.stringify([job.lines.map((l) => [l.code, l.qty, l.side || '']), job.flags.warranty, job.flags.discount_pct, job.customer.limit_paise]);
}

export function needsCustomer(job) { return job.estimate.total > job.customer.limit_paise; }
export function needsManager(job) { return !!job.flags.warranty || (job.flags.discount_pct || 0) > 0; }

export function computeStatus(job) {
  if (job.completed) return (job.status = 'completed');
  const cd = job.customer_decision, md = job.manager_decision;
  if (cd && cd.revision === job.revision && cd.decision === 'reject') return (job.status = 'rejected');
  if (md && md.revision === job.revision && md.decision === 'reject') return (job.status = 'rejected');
  if (!job.lines.length) return (job.status = 'draft');
  if (needsCustomer(job) && !(cd && cd.revision === job.revision && cd.decision === 'approve')) return (job.status = 'awaiting_customer');
  if (needsManager(job) && !(md && md.revision === job.revision && md.decision === 'approve')) return (job.status = 'awaiting_manager');
  return (job.status = 'in_progress');
}

// Apply a structured card (from Gemini or the typed form). Validates every field; unknown codes are dropped.
export function applyCard(state, job, card, actor = 'mechanic') {
  if (job.completed) throw new Error('Job already completed');
  const changes = [];
  if (card.vehicle_number) {
    const p = normPlate(card.vehicle_number);
    if (validPlate(p) && p !== job.vehicle.number) { job.vehicle.number = p; changes.push('vehicle ' + p); }
  }
  if (card.vehicle_model && String(card.vehicle_model).trim() && card.vehicle_model !== job.vehicle.model) {
    job.vehicle.model = String(card.vehicle_model).slice(0, 40); changes.push('model ' + job.vehicle.model);
  }
  const km = Number(card.odometer_km);
  if (Number.isFinite(km) && km > 0 && km < 2000000 && km !== job.vehicle.odometer_km) { job.vehicle.odometer_km = Math.round(km); changes.push('odometer ' + job.vehicle.odometer_km + ' km'); }
  if (card.customer_name) job.customer.name = String(card.customer_name).slice(0, 40);
  if (card.customer_language && /^[a-z]{2}$/.test(card.customer_language)) job.customer.lang = card.customer_language;
  if (Array.isArray(card.lines)) {
    const merged = new Map();
    for (const raw of card.lines) {
      if (!raw || !CATALOG[raw.code]) continue;
      const qty = Math.max(1, Math.min(10, Math.round(Number(raw.qty) || 1)));
      const key = raw.code;
      const prev = merged.get(key);
      merged.set(key, { code: raw.code, qty: prev ? prev.qty + qty : qty, side: raw.side || '', note: String(raw.note || '').slice(0, 80) });
    }
    const next = [...merged.values()].map((l, i) => ({ id: i + 1, ...l }));
    const before = job.lines.map((l) => l.code + 'x' + l.qty).join(',');
    const after = next.map((l) => l.code + 'x' + l.qty).join(',');
    if (before !== after) changes.push('work: ' + (next.map((l) => CATALOG[l.code].name + (l.qty > 1 ? ' x' + l.qty : '')).join(', ') || 'none'));
    job.lines = next;
  }
  if (typeof card.warranty_claim === 'boolean') job.flags.warranty = card.warranty_claim;
  if (card.discount_percent !== undefined && card.discount_percent !== null) job.flags.discount_pct = Math.max(0, Math.min(50, Math.round(Number(card.discount_percent) || 0)));
  if (card.exception_reason) job.flags.reason = String(card.exception_reason).slice(0, 120);
  for (const l of job.lines) allocate(state, job, l);
  priceJob(job);
  const sig = signatureOf(job);
  if (sig !== job.signature) {
    job.signature = sig;
    job.revision += 1;
    job.customer_message = null; // old message described an old estimate
    if (job.revision > 1) changes.push('estimate revision ' + job.revision + ' (earlier approvals no longer apply)');
  }
  computeStatus(job);
  addLog(state, job.id, actor, 'job_card_updated', changes.join('; ') || 'no change');
  return { changes, job };
}

export function setLimit(state, job, limitPaise, actor = 'advisor') {
  job.customer.limit_paise = Math.max(0, Math.round(limitPaise));
  applyCard(state, job, {}, actor);
}

export function recordCustomerDecision(state, job, { decision, via = 'button', transcript = '', revision }) {
  if (!['approve', 'reject'].includes(decision)) throw new Error('decision must be approve or reject');
  if (revision !== undefined && Number(revision) !== job.revision) throw new Error('Estimate changed since this was shown. Please review the new estimate.');
  job.customer_decision = { revision: job.revision, decision, via, transcript: String(transcript).slice(0, 300), total_paise: job.estimate.total, at: new Date().toISOString() };
  computeStatus(job);
  addLog(state, job.id, 'customer', 'customer_' + decision, rupees(job.estimate.total) + ' via ' + via + (transcript ? ': "' + transcript.slice(0, 120) + '"' : ''));
  return job;
}

export function recordManagerDecision(state, job, { decision, note = '', revision }) {
  if (!['approve', 'reject'].includes(decision)) throw new Error('decision must be approve or reject');
  if (revision !== undefined && Number(revision) !== job.revision) throw new Error('Estimate changed. Review the new revision.');
  job.manager_decision = { revision: job.revision, decision, note: String(note).slice(0, 200), at: new Date().toISOString() };
  computeStatus(job);
  addLog(state, job.id, 'manager', 'manager_' + decision, (job.flags.warranty ? 'warranty ' : '') + (job.flags.discount_pct ? job.flags.discount_pct + '% discount ' : '') + note);
  return job;
}

export function completeJob(state, job) {
  computeStatus(job);
  if (job.status !== 'in_progress') throw new Error('Cannot complete: job is ' + job.status.replace('_', ' '));
  for (const l of job.lines) {
    if (l.source_branch && state.stock[l.code]) state.stock[l.code][l.source_branch] = Math.max(0, (state.stock[l.code][l.source_branch] || 0) - l.qty);
  }
  job.completed = true;
  computeStatus(job);
  addLog(state, job.id, 'mechanic', 'job_completed', 'Billed ' + rupees(job.estimate.total));
  return job;
}

export function summary(state) {
  const jobs = Object.values(state.jobs).sort((a, b) => (a.created < b.created ? 1 : -1));
  const count = (s) => jobs.filter((j) => j.status === s).length;
  return {
    total: jobs.length,
    awaiting_customer: count('awaiting_customer'),
    awaiting_manager: count('awaiting_manager'),
    in_progress: count('in_progress'),
    completed: count('completed'),
    rejected: count('rejected'),
    billed_paise: jobs.filter((j) => j.completed).reduce((s, j) => s + j.estimate.total, 0),
  };
}

// Compact view of the floor for the manager assistant (no internal ids beyond job numbers).
export function floorSnapshot(state) {
  return Object.values(state.jobs).map((j) => ({
    job: j.id,
    vehicle: j.vehicle.number,
    model: j.vehicle.model,
    status: j.status,
    total_rs: j.estimate.total / 100,
    customer_limit_rs: j.customer.limit_paise / 100,
    work: j.lines.map((l) => CATALOG[l.code].name + (l.stock_note && l.stock_note !== 'In stock here' && l.stock_note !== 'Labour only' ? ' [' + l.stock_note + ']' : '')),
    warranty: j.flags.warranty,
    discount_pct: j.flags.discount_pct,
    opened: j.created,
  }));
}
