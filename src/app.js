// HTTP API shared by the Cloud Run server (server.js) and the edge build (worker.js).
// store: { load(): Promise<state>, save(state): Promise<void>, hit(key, limit, windowSec): Promise<boolean> }
import * as core from './core.js';
import * as ai from './gemini.js';
import { CATALOG, BRANCHES, LANGUAGES } from './catalog.js';

const MAX_B64 = 6_000_000; // ~4.5 MB payload cap

function j(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
function err(message, status = 400) { return j({ error: message }, status); }

async function body(req) {
  const t = await req.text();
  if (t.length > MAX_B64 + 10000) throw new Error('Payload too large');
  return t ? JSON.parse(t) : {};
}

function media(o, kind) {
  if (!o || !o.b64) return null;
  if (typeof o.b64 !== 'string' || o.b64.length > MAX_B64) throw new Error(kind + ' too large');
  const mime = String(o.mime || '').toLowerCase();
  const ok = kind === 'audio' ? /^audio\/(wav|x-wav|mpeg|mp3|ogg|webm|aac|flac|mp4)/.test(mime) : /^image\/(jpeg|png|webp)/.test(mime);
  if (!ok) throw new Error('Unsupported ' + kind + ' type');
  return { b64: o.b64, mime };
}

function publicJob(job) {
  return {
    ...job,
    signature: undefined,
    lines: job.lines.map((l) => ({ ...l, name: CATALOG[l.code].name })),
    needs_customer: core.needsCustomer(job),
    needs_manager: core.needsManager(job),
  };
}

function cardView(job) {
  return {
    vehicle_number: job.vehicle.number, vehicle_model: job.vehicle.model, odometer_km: job.vehicle.odometer_km,
    lines: job.lines.map((l) => ({ code: l.code, qty: l.qty, side: l.side, note: l.note })),
    warranty_claim: job.flags.warranty, discount_percent: job.flags.discount_pct,
  };
}

async function notifyCustomerIfNeeded(env, state, job) {
  if (job.status !== 'awaiting_customer' || job.customer_message) return;
  const msg = await ai.customerMessage(env, job);
  job.customer_message = { ...msg, revision: job.revision, at: new Date().toISOString() };
  core.addLog(state, job.id, 'agent', 'customer_notified', (LANGUAGES[msg.lang] || msg.lang) + ' voice note sent for ' + core.rupees(job.estimate.total));
}

export async function handle(req, env, store) {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;
  if (!path.startsWith('/api/')) return null;

  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'local';
  const aiRoute = method === 'POST' && /\/(voice|text|photo|reply|ask|speak)$/.test(path);
  if (aiRoute) {
    if (!(await store.hit('ip:' + ip.split(',')[0].trim(), Number(env.RATE_PER_HOUR || 120), 3600))) return err('Too many requests from this device, try again in a while', 429);
    if (!(await store.hit('global', Number(env.RATE_PER_DAY || 3000), 86400))) return err('Daily demo limit reached', 429);
  }

  try {
    if (method === 'GET' && path === '/api/health') return j({ ok: true, model: ai.models(env).main, gemini: !!env.GEMINI_API_KEY });
    if (method === 'GET' && path === '/api/catalog') return j({ catalog: CATALOG, branches: BRANCHES, languages: LANGUAGES });

    const state = await store.load();

    if (method === 'GET' && path === '/api/jobs') {
      const jobs = Object.values(state.jobs).sort((a, b) => (a.created < b.created ? 1 : -1)).map(publicJob);
      return j({ jobs, summary: core.summary(state), log: state.log.slice(0, 60), stock: state.stock });
    }
    if (method === 'POST' && path === '/api/jobs') {
      const b = await body(req);
      const job = core.createJob(state, { customer_name: b.customer_name, customer_lang: b.customer_lang, limit_paise: b.limit_rs !== undefined ? Math.round(Number(b.limit_rs) * 100) : undefined });
      await store.save(state);
      return j({ job: publicJob(job) });
    }
    if (method === 'POST' && path === '/api/demo/reset') {
      const fresh = core.newState();
      core.addLog(fresh, null, 'system', 'demo_reset', 'Fresh floor');
      await store.save(fresh);
      return j({ ok: true });
    }
    if (method === 'POST' && path === '/api/manager/ask') {
      const b = await body(req);
      if (!b.question) return err('Ask a question');
      const answer = await ai.managerAnswer(env, b.question, core.floorSnapshot(state));
      core.addLog(state, null, 'manager', 'asked_assistant', String(b.question).slice(0, 120));
      await store.save(state);
      return j({ answer });
    }
    if (method === 'POST' && path === '/api/speak') {
      const b = await body(req);
      const audio = await ai.speak(env, String(b.text || '').slice(0, 600));
      return j({ audio });
    }

    const m = path.match(/^\/api\/jobs\/(JC\d+)(?:\/([a-z_]+))?$/);
    if (!m) return err('Not found', 404);
    const job = state.jobs[m[1]];
    if (!job) return err('Job not found', 404);
    const action = m[2] || '';

    if (method === 'GET' && !action) return j({ job: publicJob(job) });

    if (method === 'POST' && (action === 'voice' || action === 'text')) {
      const b = await body(req);
      const audio = action === 'voice' ? media(b.audio, 'audio') : null;
      if (action === 'voice' && !audio) return err('No audio');
      if (action === 'text' && !String(b.text || '').trim()) return err('Say something');
      const card = await ai.extractCard(env, { audio, text: action === 'text' ? b.text : '', current: cardView(job) });
      delete card.customer_language; // the customer's language is set by the advisor, never inferred from the mechanic's speech
      job.heard.unshift({ at: new Date().toISOString(), text: String(card.heard || b.text || '').slice(0, 400), via: action });
      job.heard.length = Math.min(job.heard.length, 20);
      core.addLog(state, job.id, 'mechanic', action === 'voice' ? 'spoke' : 'typed', '"' + String(card.heard || b.text || '').slice(0, 160) + '"');
      const { changes } = core.applyCard(state, job, card, 'agent');
      await notifyCustomerIfNeeded(env, state, job);
      const say = card.unclear ? card.unclear : await ai.readBack(env, job);
      await store.save(state);
      return j({ job: publicJob(job), heard: card.heard, changes, say, unclear: card.unclear || '' });
    }

    if (method === 'POST' && action === 'photo') {
      const b = await body(req);
      const image = media(b.image, 'image');
      if (!image) return err('No photo');
      const r = await ai.readPhoto(env, { image });
      const patch = {};
      if (r.odometer_km) patch.odometer_km = r.odometer_km;
      if (r.vehicle_number) patch.vehicle_number = r.vehicle_number;
      if (r.suggested_code && r.suggested_code !== 'NONE' && CATALOG[r.suggested_code] && !job.lines.some((l) => l.code === r.suggested_code)) {
        patch.lines = [...cardView(job).lines, { code: r.suggested_code, qty: 1, note: 'from photo' }];
      }
      core.addLog(state, job.id, 'agent', 'photo_read', r.what + ': ' + String(r.observation || '').slice(0, 140));
      core.applyCard(state, job, patch, 'agent');
      await notifyCustomerIfNeeded(env, state, job);
      await store.save(state);
      return j({ job: publicJob(job), photo: r });
    }

    if (method === 'POST' && action === 'limit') {
      const b = await body(req);
      const rs = Number(b.limit_rs);
      if (!Number.isFinite(rs) || rs < 0 || rs > 1000000) return err('Invalid limit');
      if (b.customer_lang && LANGUAGES[b.customer_lang]) job.customer.lang = b.customer_lang;
      if (b.customer_name !== undefined) job.customer.name = String(b.customer_name).slice(0, 40);
      core.setLimit(state, job, rs * 100);
      await notifyCustomerIfNeeded(env, state, job);
      await store.save(state);
      return j({ job: publicJob(job) });
    }

    if (method === 'POST' && action === 'reply') {
      // Customer replies by voice (or text) to the estimate request.
      const b = await body(req);
      if (job.status !== 'awaiting_customer') return err('No approval pending on this job');
      if (Number(b.revision) !== job.revision) return err('The estimate changed. Please refresh to see the new amount.', 409);
      const audio = media(b.audio, 'audio');
      const r = await ai.classifyReply(env, { audio, text: b.text, lang: job.customer.lang });
      if (r.decision === 'unclear') {
        core.addLog(state, job.id, 'customer', 'reply_unclear', '"' + String(r.transcript || '').slice(0, 120) + '"');
        await store.save(state);
        return j({ job: publicJob(job), result: r });
      }
      core.recordCustomerDecision(state, job, { decision: r.decision, via: audio ? 'voice' : 'text', transcript: r.transcript, revision: b.revision });
      await store.save(state);
      return j({ job: publicJob(job), result: r });
    }

    if (method === 'POST' && action === 'customer') {
      const b = await body(req);
      core.recordCustomerDecision(state, job, { decision: b.decision, via: 'button', revision: b.revision });
      await store.save(state);
      return j({ job: publicJob(job) });
    }
    if (method === 'POST' && action === 'manager') {
      const b = await body(req);
      core.recordManagerDecision(state, job, { decision: b.decision, note: b.note, revision: b.revision });
      await store.save(state);
      return j({ job: publicJob(job) });
    }
    if (method === 'POST' && action === 'complete') {
      core.completeJob(state, job);
      await store.save(state);
      return j({ job: publicJob(job) });
    }
    return err('Not found', 404);
  } catch (e) {
    const msg = String((e && e.message) || e);
    return err(msg, /Gemini/.test(msg) ? 502 : 400);
  }
}
