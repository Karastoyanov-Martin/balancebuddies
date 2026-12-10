import type { IncomingMessage, ServerResponse } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

type LiveRuns = typeof import('./src/negotiation/live-runs');
type SetupServer = typeof import('./src/agents/setup/server');
type InvestigateServer = typeof import('./src/agents/investigate/server');
type CollectServer = typeof import('./src/agents/collect/server');

/**
 * Live agents on the dev server (npm run dev only): Task 1's evidence collection (/api/collect: the Reddit crawler and the
 * four collector agents), Task 1's analysts and Synthesizing Agent (/api/investigate), Task 2's
 * Persona Creator (/api/setup-assistant) and Task 3's negotiations (/api/negotiate). Live negotiations for Task 3: The page asks this dev server to run them; the engine runs here in
 * Node with the key from the terminal's OPENROUTER_API_KEY (or LLM_API_KEY), so the key never reaches the browser or a
 * file, and every event streams back to the page (src/negotiation/live-runs.ts). Only pages served from this machine
 * may ask. The static build has no server: there Task 3 opens saved runs only.
 */
function negotiationRunner(): Plugin {
  const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  return {
    name: 'balancebuddies-negotiation-runner',
    apply: 'serve',
    configureServer(server) {
      const env = () => ({ apiKey: process.env.OPENROUTER_API_KEY ?? process.env.LLM_API_KEY ?? '', testAgents: !!process.env.BB_TEST_AGENTS, root: server.config.root });
      server.middlewares.use('/api/negotiate', async (req, res) => {
        // only this page: a site open in another tab must not be able to spend the key
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if ((origin && !LOCAL.test(origin)) || (site && site !== 'same-origin' && site !== 'none'))
          return send(res, 403, { error: { message: 'Only the BalanceBuddies page on this machine may start negotiations.' } });
        let m: LiveRuns;
        try {
          // loaded per request, so edits to the engine apply without restarting the server
          m = (await server.ssrLoadModule('/src/negotiation/live-runs.ts')) as LiveRuns;
        } catch (e) {
          return send(res, 500, { error: { message: `The negotiation engine did not load: ${(e as Error).message}` } });
        }
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/status') return send(res, 200, m.liveStatus(env()));
        if (req.method !== 'POST' || (path !== '/' && path !== '')) return send(res, 404, { error: { message: `Not here: ${req.method} ${path}` } });
        const status = m.liveStatus(env());
        if (!status.live) return send(res, 503, { error: { message: status.reason } });
        let request: ReturnType<LiveRuns['readRequest']>;
        try {
          request = m.readRequest(JSON.parse((await readBody(req)) || '{}'));
        } catch (e) {
          return send(res, 400, { error: { message: (e as Error).message } });
        }
        // one JSON line per message while the negotiations run
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        let stopped = false;
        // the page closed or pressed Stop: no new model call goes out
        res.on('close', () => {
          if (!res.writableFinished) stopped = true;
        });
        const write = (msg: unknown) => {
          if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(msg) + '\n');
        };
        try {
          await m.runLive(request, env(), write, () => stopped);
        } catch (e) {
          write({ type: 'error', message: (e as Error).message });
        }
        res.end();
      });
      // Core Task 1, step 1: the Reddit crawler and the four collector agents (src/agents/collect/server.ts)
      server.middlewares.use('/api/collect', async (req, res) => {
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if ((origin && !LOCAL.test(origin)) || (site && site !== 'same-origin' && site !== 'none'))
          return send(res, 403, { error: { message: 'Only the BalanceBuddies page on this machine may start a collection.' } });
        let m: CollectServer;
        try {
          m = (await server.ssrLoadModule('/src/agents/collect/server.ts')) as CollectServer;
        } catch (e) {
          return send(res, 500, { error: { message: `The evidence collection did not load: ${(e as Error).message}` } });
        }
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/status') return send(res, 200, m.collectStatus(env()));
        if (req.method !== 'POST' || (path !== '/' && path !== '')) return send(res, 404, { error: { message: `Not here: ${req.method} ${path}` } });
        let request: ReturnType<CollectServer['readCollectRequest']>;
        try {
          request = m.readCollectRequest(JSON.parse((await readBody(req)) || '{}'));
        } catch (e) {
          return send(res, 400, { error: { message: (e as Error).message } });
        }
        const why = m.cannotRun(env(), request.settings);
        if (why) return send(res, 503, { error: { message: why } });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        let stopped = false;
        res.on('close', () => {
          if (!res.writableFinished) stopped = true;
        });
        const write = (msg: unknown) => {
          if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(msg) + '\n');
        };
        try {
          await m.runCollectionLive(request, env(), write, () => stopped);
        } catch (e) {
          if (!stopped) write({ type: 'error', message: (e as Error).message });
        }
        res.end();
      });
      // Core Task 1: the Quantitative and Qualitative Agents, then the Synthesizing Agent (src/agents/investigate/server.ts)
      server.middlewares.use('/api/investigate', async (req, res) => {
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if ((origin && !LOCAL.test(origin)) || (site && site !== 'same-origin' && site !== 'none'))
          return send(res, 403, { error: { message: 'Only the BalanceBuddies page on this machine may start the analysis.' } });
        let m: InvestigateServer;
        try {
          m = (await server.ssrLoadModule('/src/agents/investigate/server.ts')) as InvestigateServer;
        } catch (e) {
          return send(res, 500, { error: { message: `The Task 1 agents did not load: ${(e as Error).message}` } });
        }
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/status') return send(res, 200, m.investigateStatus(env()));
        if (req.method !== 'POST' || (path !== '/' && path !== '')) return send(res, 404, { error: { message: `Not here: ${req.method} ${path}` } });
        const status = m.investigateStatus(env());
        if (!status.live) return send(res, 503, { error: { message: status.reason } });
        let request: ReturnType<InvestigateServer['readInvestigateRequest']>;
        try {
          request = m.readInvestigateRequest(JSON.parse((await readBody(req)) || '{}'));
        } catch (e) {
          return send(res, 400, { error: { message: (e as Error).message } });
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        let stopped = false;
        res.on('close', () => {
          if (!res.writableFinished) stopped = true;
        });
        const write = (msg: unknown) => {
          if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(msg) + '\n');
        };
        try {
          await m.runInvestigationLive(request, env(), write, () => stopped);
        } catch (e) {
          write({ type: 'error', message: (e as Error).message });
        }
        res.end();
      });
      // Core Task 2: the Persona Creator suggests the communities for the selected issue (src/agents/setup/server.ts)
      server.middlewares.use('/api/setup-assistant', async (req, res) => {
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if ((origin && !LOCAL.test(origin)) || (site && site !== 'same-origin' && site !== 'none'))
          return send(res, 403, { error: { message: 'Only the BalanceBuddies page on this machine may ask the Persona Creator.' } });
        let m: SetupServer;
        try {
          m = (await server.ssrLoadModule('/src/agents/setup/server.ts')) as SetupServer;
        } catch (e) {
          return send(res, 500, { error: { message: `The Persona Creator did not load: ${(e as Error).message}` } });
        }
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/status') return send(res, 200, m.setupStatus(env()));
        if (req.method !== 'POST' || (path !== '/' && path !== '')) return send(res, 404, { error: { message: `Not here: ${req.method} ${path}` } });
        const status = m.setupStatus(env());
        if (!status.live) return send(res, 503, { error: { message: status.reason } });
        let request: ReturnType<SetupServer['readSetupRequest']>;
        try {
          request = m.readSetupRequest(JSON.parse((await readBody(req)) || '{}'));
        } catch (e) {
          return send(res, 400, { error: { message: (e as Error).message } });
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        let stopped = false;
        res.on('close', () => {
          if (!res.writableFinished) stopped = true;
        });
        const write = (msg: unknown) => {
          if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(msg) + '\n');
        };
        try {
          await m.runSetupLive(request, env(), write, () => stopped);
        } catch (e) {
          write({ type: 'error', message: (e as Error).message });
        }
        res.end();
      });
    },
  };
}

// Builds ONE self-contained dist/index.html (all JS/CSS inlined) so the
// prototype runs offline by double-clicking the file, and on any static host.
export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile(), negotiationRunner()],
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
