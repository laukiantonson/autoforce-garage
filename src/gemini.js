// Thin Gemini API client (REST, no SDK) used by both the Cloud Run server and the edge build.
import { CATALOG, LANGUAGES } from './catalog.js';
import { rupees } from './core.js';

const API = 'https://generativelanguage.googleapis.com/v1beta/models/';

export function models(env) {
  return {
    main: env.GEMINI_MODEL || 'gemini-3.5-flash',
    tts: env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts',
  };
}

async function call(env, model, body) {
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set on the server');
  const res = await fetch(API + model + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Gemini ' + res.status + ': ' + ((data.error && data.error.message) || 'request failed').slice(0, 200));
  return data;
}

function textOf(data) {
  const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  return parts.map((p) => p.text || '').join('');
}

async function json(env, parts, schema, system) {
  const data = await call(env, models(env).main, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 },
  });
  const t = textOf(data);
  try { return JSON.parse(t); } catch { throw new Error('Gemini returned non-JSON output'); }
}

const CODES = Object.keys(CATALOG);
const catalogText = CODES.map((c) => `${c}: ${CATALOG[c].name} (mechanics say: ${CATALOG[c].hi})`).join('\n');

const CARD_SCHEMA = {
  type: 'OBJECT',
  properties: {
    heard: { type: 'STRING', description: 'Verbatim transcript of what the mechanic said, in the original language/script mix' },
    vehicle_number: { type: 'STRING', description: 'Indian registration like MH12AB4521, empty if not said' },
    vehicle_model: { type: 'STRING' },
    odometer_km: { type: 'NUMBER' },
    customer_name: { type: 'STRING' },
    customer_language: { type: 'STRING', enum: Object.keys(LANGUAGES) },
    lines: {
      type: 'ARRAY',
      description: 'The COMPLETE list of work items after applying this utterance (including earlier items that still apply)',
      items: {
        type: 'OBJECT',
        properties: { code: { type: 'STRING', enum: CODES }, qty: { type: 'INTEGER' }, side: { type: 'STRING' }, note: { type: 'STRING' } },
        required: ['code', 'qty'],
      },
    },
    warranty_claim: { type: 'BOOLEAN' },
    discount_percent: { type: 'NUMBER' },
    exception_reason: { type: 'STRING' },
    unclear: { type: 'STRING', description: 'One short question if something important is ambiguous, else empty' },
  },
  required: ['heard', 'lines'],
};

const CARD_SYSTEM = `You are the job-card agent in an Indian two-wheeler service workshop. A mechanic speaks in Hinglish, Hindi, Marathi or another Indian language while working, often with background noise.
Turn what he says into a structured job card using ONLY these catalogue codes:
${catalogText}
Rules:
- Return the COMPLETE updated list of lines. If a current job card is given, keep its lines unless the mechanic removes or corrects them ("nahi, front nahi, rear" means replace the front item with the rear one; "oil change hata do" removes it).
- "brake shoe ghis gaya" with rear / peeche = BRAKE_SHOE_REAR; front disc = BRAKE_PAD_FRONT. "chain loose/dheeli" = CHAIN_ADJUST unless he says the chain set must be replaced. "self start weak" = SELF_START_SERVICE (battery only if he says battery).
- Registration numbers: Indian format, letters and digits only, e.g. MH12AB4521. Spoken digits may be in Hindi ("char paanch do ek" = 4521).
- Warranty claim or discount requests (e.g. "warranty mein daalo", "10 percent kam karo") set warranty_claim / discount_percent; those go to the manager.
- Never invent prices; pricing is done by the system.
- heard = faithful transcript.`;

export async function extractCard(env, { audio, text, current }) {
  const parts = [];
  if (current && current.lines && current.lines.length) {
    parts.push({ text: 'Current job card (JSON): ' + JSON.stringify(current) });
  }
  if (audio) {
    parts.push({ text: 'Mechanic voice note follows.' });
    parts.push({ inlineData: { mimeType: audio.mime || 'audio/wav', data: audio.b64 } });
  }
  if (text) parts.push({ text: 'Mechanic said: ' + String(text).slice(0, 1000) });
  return json(env, parts, CARD_SCHEMA, CARD_SYSTEM);
}

const PHOTO_SCHEMA = {
  type: 'OBJECT',
  properties: {
    what: { type: 'STRING', enum: ['odometer', 'number_plate', 'part', 'other'] },
    odometer_km: { type: 'NUMBER' },
    vehicle_number: { type: 'STRING' },
    observation: { type: 'STRING', description: 'One line on what is visible, e.g. brake shoe lining worn to metal' },
    suggested_code: { type: 'STRING', enum: [...CODES, 'NONE'] },
  },
  required: ['what', 'observation'],
};

export async function readPhoto(env, { image }) {
  return json(env, [
    { text: 'Photo from the service bay. Read the odometer (km) or the Indian number plate if visible, or describe the worn part and map it to a catalogue code. Catalogue:\n' + catalogText },
    { inlineData: { mimeType: image.mime || 'image/jpeg', data: image.b64 } },
  ], PHOTO_SCHEMA, 'You read photos for a vehicle workshop. Be exact with digits. If unsure, say so in observation and leave numbers empty.');
}

export async function customerMessage(env, job) {
  const lang = LANGUAGES[job.customer.lang] || 'Marathi';
  const items = job.lines.map((l) => CATALOG[l.code].name + ' ' + rupees(l.line_paise)).join('; ');
  const out = await json(env, [{ text: `Write a short, polite voice-note script (max 70 words) in ${lang} (native script) for the vehicle owner${job.customer.name ? ' ' + job.customer.name : ''}. Vehicle ${job.vehicle.number || ''} ${job.vehicle.model || ''}. The work found: ${items}. New total ${rupees(job.estimate.total)}, which is above the ${rupees(job.customer.limit_paise)} they had approved. ${job.lines.some((l) => l.eta) ? 'One part comes from another branch: ' + job.lines.filter((l) => l.eta).map((l) => CATALOG[l.code].name + ' (' + l.eta + ')').join(', ') + '.' : ''} Ask them to reply "yes" to approve or "no" to decline. Also give an English translation.` }],
    { type: 'OBJECT', properties: { script: { type: 'STRING' }, english: { type: 'STRING' } }, required: ['script', 'english'] },
    'You write clear customer messages for an Indian vehicle workshop. Use the exact amounts given. No promises beyond the facts.');
  return { lang: job.customer.lang, script: out.script, english: out.english };
}

// Returns base64 16-bit PCM mono at 24 kHz, or null if TTS is unavailable.
export async function speak(env, text) {
  try {
    const data = await call(env, models(env).tts, {
      contents: [{ role: 'user', parts: [{ text: 'Say warmly and clearly: ' + text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
    });
    const part = ((((data.candidates || [])[0] || {}).content || {}).parts || []).find((p) => p.inlineData);
    return part ? { b64: part.inlineData.data, mime: part.inlineData.mimeType || 'audio/L16;rate=24000' } : null;
  } catch {
    return null;
  }
}

export async function classifyReply(env, { audio, text, lang }) {
  const parts = [{ text: `The vehicle owner replied to an estimate approval request (language likely ${LANGUAGES[lang] || 'Marathi'}). Decide approve, reject or unclear.` }];
  if (audio) parts.push({ inlineData: { mimeType: audio.mime || 'audio/wav', data: audio.b64 } });
  if (text) parts.push({ text: 'Reply: ' + String(text).slice(0, 500) });
  return json(env, parts, {
    type: 'OBJECT',
    properties: { decision: { type: 'STRING', enum: ['approve', 'reject', 'unclear'] }, transcript: { type: 'STRING' }, english: { type: 'STRING' } },
    required: ['decision', 'transcript'],
  }, 'Classify consent strictly. Only a clear yes (ho, haan, chalel, theek aahe, yes, kar do) is approve. Anything conditional or unclear is unclear.');
}

export async function managerAnswer(env, question, snapshot) {
  const data = await call(env, models(env).main, {
    systemInstruction: { parts: [{ text: 'You are the service manager assistant for an Indian workshop. Answer only from the floor data given, in the language of the question (Hinglish is fine), in under 80 words. Mention job numbers and vehicle numbers. If the data does not contain the answer, say so.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Floor data (JSON): ' + JSON.stringify(snapshot) + '\n\nQuestion: ' + String(question).slice(0, 500) }] }],
    generationConfig: { temperature: 0.2 },
  });
  return textOf(data).trim();
}

export async function readBack(env, job) {
  // Short Hinglish confirmation the bay speaker reads to the mechanic.
  const items = job.lines.map((l) => CATALOG[l.code].hi.split('/')[0].trim()).join(', ');
  let s = `${job.vehicle.number || 'Gaadi'}: ${items || 'koi kaam nahi'}. Total ${Math.round(job.estimate.total / 100)} rupaye.`;
  const moved = job.lines.filter((l) => l.eta);
  if (moved.length) s += ' ' + moved.map((l) => CATALOG[l.code].hi.split('/')[0].trim()).join(', ') + ' dusri branch se aa raha hai.';
  if (job.status === 'awaiting_customer') s += ' Limit se upar hai, customer ko message bhej diya.';
  if (job.status === 'awaiting_manager') s += ' Manager approval chahiye.';
  return s;
}
