// Cloud Run / local entry. Node 20+, zero dependencies.
// State is in memory by default (single instance demo). Set FIRESTORE=1 to persist in Firestore (see DEPLOY.md).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from './src/app.js';
import { newState } from './src/core.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const PORT = Number(process.env.PORT || 8080);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function memoryStore() {
  let state = newState();
  const hits = new Map();
  return {
    async load() { return state; },
    async save(s) { state = s; },
    async hit(key, limit, windowSec) {
      const k = key + ':' + Math.floor(Date.now() / 1000 / windowSec);
      const n = (hits.get(k) || 0) + 1;
      hits.set(k, n);
      if (hits.size > 10000) hits.clear();
      return n <= limit;
    },
  };
}

async function firestoreStore() {
  // Optional: uses the Firestore REST API with the Cloud Run service account (metadata server token).
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  const doc = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/autoforce/state`;
  async function token() {
    const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
    return (await r.json()).access_token;
  }
  const mem = memoryStore();
  return {
    async load() {
      const r = await fetch(doc, { headers: { authorization: 'Bearer ' + (await token()) } });
      if (r.status === 404) return newState();
      const d = await r.json();
      return JSON.parse(d.fields.json.stringValue);
    },
    async save(s) {
      await fetch(doc + '?updateMask.fieldPaths=json', {
        method: 'PATCH',
        headers: { authorization: 'Bearer ' + (await token()), 'content-type': 'application/json' },
        body: JSON.stringify({ fields: { json: { stringValue: JSON.stringify(s) } } }),
      });
    },
    hit: mem.hit,
  };
}

const store = process.env.FIRESTORE === '1' ? await firestoreStore() : memoryStore();

async function serveStatic(pathname) {
  if (pathname === '/about' || pathname === '/about.html') return new Response(null, { status: 301, headers: { location: '/' } });
  let p = pathname === '/' ? '/index.html' : pathname;
  if (p.startsWith('/c/')) p = '/customer.html';
  if (!extname(p)) p += '.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT)) return new Response('Not found', { status: 404 });
  try {
    const data = await readFile(file);
    return new Response(data, { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = 'http://' + (req.headers.host || 'localhost') + req.url;
    const init = { method: req.method, headers: req.headers };
    if (!['GET', 'HEAD'].includes(req.method)) init.body = Buffer.concat(chunks);
    const request = new Request(url, init);
    const out = (await handle(request, process.env, store)) || (await serveStatic(new URL(url).pathname));
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'server error' }));
  }
}).listen(PORT, () => console.log('AutoForce Garage on :' + PORT));
