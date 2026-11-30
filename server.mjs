import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS } from './agents/definitions.mjs';
import { testGeminiApiKey } from './agents/geminiClient.mjs';
import { runTenAgentPipeline } from './agents/orchestrator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

/**
 * Load optional .env file from project root without overriding existing env vars.
 */
async function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  try {
    const content = await fs.readFile(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = value;
      }
    }
  } catch {
    // Optional .env file absent
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('Request payload exceeds 15 MB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

async function serveStatic(reqUrl, res) {
  let reqPath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(fullPath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'File not found' });
  }
}

function writeSseEvent(res, eventType, data) {
  if (res.writableEnded) return;
  res.write(`event: ${eventType}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

await loadDotEnv();

const PORT = Number(process.env.PORT) || 3456;

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && reqUrl.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      agents: AGENTS.length,
      hasServerApiKey: Boolean(process.env.GEMINI_API_KEY)
    });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/api/agents') {
    sendJson(res, 200, {
      agents: AGENTS.map((a) => ({
        id: a.id,
        index: a.index,
        name: a.name,
        role: a.role,
        icon: a.icon,
        backupAgentId: a.backupAgentId
      }))
    });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/api/test-key') {
    const headerKey = typeof req.headers['x-gemini-api-key'] === 'string'
      ? req.headers['x-gemini-api-key'].trim()
      : '';
    const apiKey = headerKey || process.env.GEMINI_API_KEY || '';
    const result = await testGeminiApiKey(apiKey);
    sendJson(res, 200, result);
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/api/analyze') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }

    const headerKey = typeof req.headers['x-gemini-api-key'] === 'string'
      ? req.headers['x-gemini-api-key'].trim()
      : '';
    const apiKey = headerKey || process.env.GEMINI_API_KEY || '';
    const demoMode = Boolean(body.demoMode) || !apiKey;

    if (!demoMode && !body.imageBase64) {
      sendJson(res, 400, { error: 'Please upload or paste a chart image before running live analysis.' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    let clientClosed = false;
    req.on('close', () => {
      clientClosed = true;
    });

    try {
      await runTenAgentPipeline({
        imageBase64: body.imageBase64 || '',
        mimeType: body.mimeType || 'image/png',
        context: {
          pair: typeof body.pair === 'string' ? body.pair.trim() : '',
          timeframe: typeof body.timeframe === 'string' ? body.timeframe.trim() : '',
          style: typeof body.style === 'string' ? body.style.trim() : 'Intraday / Swing SMC'
        },
        apiKey,
        primaryModel: typeof body.primaryModel === 'string' && body.primaryModel.trim()
          ? body.primaryModel.trim()
          : 'gemini-flash-latest',
        fallbackModel: typeof body.fallbackModel === 'string' && body.fallbackModel.trim()
          ? body.fallbackModel.trim()
          : 'gemini-2.5-flash',
        executionMode: body.executionMode === 'deep-10call' ? 'deep-10call' : 'fast-3wave',
        demoMode,
        simulateFailureAgentId:
          body.simulateFailureAgentId === false || body.simulateFailureAgentId === ''
            ? null
            : body.simulateFailureAgentId || 'poi-finder',
        onEvent: (eventType, payload) => {
          if (!clientClosed) {
            writeSseEvent(res, eventType, payload);
          }
        }
      });
    } catch (err) {
      if (!clientClosed) {
        writeSseEvent(res, 'pipeline_error', {
          message: err?.message || 'Unexpected pipeline failure.'
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  if (req.method === 'GET') {
    await serveStatic(reqUrl, res);
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
});

server.listen(PORT, () => {
  console.log(`SMC-10 Agent Trading Analyzer listening on http://localhost:${PORT}`);
});
