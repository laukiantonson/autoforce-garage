// Edge build: same API. All state lives in one Durable Object ("the floor") so every
// request sees the latest job cards (strongly consistent), static UI from ./public.
import { DurableObject } from 'cloudflare:workers';
import { handle } from './app.js';
import { newState } from './core.js';

export class Floor extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.mem = null;
    this.hits = new Map();
  }
  store() {
    return {
      load: async () => {
        if (!this.mem) this.mem = (await this.ctx.storage.get('state')) || newState();
        return this.mem;
      },
      save: async (s) => { this.mem = s; await this.ctx.storage.put('state', s); },
      hit: async (key, limit, windowSec) => {
        const k = key + ':' + Math.floor(Date.now() / 1000 / windowSec);
        const n = (this.hits.get(k) || 0) + 1;
        this.hits.set(k, n);
        if (this.hits.size > 5000) this.hits.clear();
        return n <= limit;
      },
    };
  }
  async fetch(req) {
    return (await handle(req, this.env, this.store())) || new Response('Not found', { status: 404 });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.FLOOR.get(env.FLOOR.idFromName('demo-floor'));
      const headers = new Headers(req.headers);
      return stub.fetch(new Request(req, { headers }));
    }
    if (url.pathname.startsWith('/c/')) return env.ASSETS.fetch(new Request(new URL('/customer.html', url), req));
    return env.ASSETS.fetch(req);
  },
};
