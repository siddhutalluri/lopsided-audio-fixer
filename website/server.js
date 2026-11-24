'use strict';
// Lopsided Audio Fixer: a small zero-dependency server around ffmpeg and ffprobe.
//
//   POST /api/analyze?name=<file name>   body: the raw file  -> analysis JSON
//   GET  /api/download/<id>/fixed        the repaired audio (M4A), when outcome is "fix"
//   GET  /api/download/<id>/original     the original audio stream, copied untouched (MKA)
//
// Uploaded files live in a temporary folder and are deleted after 30 minutes.

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { analyzeFile, renderFixed, extractOriginal, AnalysisError } = require('./lib/analyze');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BYTES = 250 * 1024 * 1024;
const MAX_ACTIVE = 3;
const FILE_TTL_MS = 30 * 60 * 1000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const JOBS_DIR = process.env.JOBS_DIR || path.join(os.tmpdir(), 'lopsided-audio-fixer');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.m4a': 'audio/mp4', '.mp4': 'video/mp4',
  '.zip': 'application/zip', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "style-src 'self' https://api.fontshare.com https://fonts.googleapis.com",
    "font-src https://cdn.fontshare.com https://fonts.gstatic.com",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
};

let active = 0;
const building = new Map(); // job output being built, so parallel downloads share one run

// ------------------------------------------------------------------ helpers

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, data) {
  send(res, status, JSON.stringify(data), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
}

function sendError(res, err) {
  if (err instanceof AnalysisError) {
    return sendJson(res, err.status, { code: err.code, message: err.message });
  }
  console.error(err);
  return sendJson(res, 500, { code: 'server-error', message: 'Something went wrong on our side. Try again.' });
}

function safeBaseName(name) {
  const base = String(name || 'audio').replace(/\.[^.]*$/, '');
  const cleaned = base.replace(/[^A-Za-z0-9._ -]+/g, '').trim().slice(0, 80);
  return cleaned || 'audio';
}

async function saveBody(req, file) {
  let size = 0;
  const limit = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_BYTES) cb(new AnalysisError('too-large', 'That file is over 250 MB.', 413));
      else cb(null, chunk);
    }
  });
  await pipeline(req, limit, fs.createWriteStream(file));
}

async function cleanupOld() {
  let entries;
  try { entries = await fsp.readdir(JOBS_DIR, { withFileTypes: true }); } catch { return; }
  const cutoff = Date.now() - FILE_TTL_MS;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(JOBS_DIR, entry.name);
    try {
      const stat = await fsp.stat(dir);
      if (stat.mtimeMs < cutoff) await fsp.rm(dir, { recursive: true, force: true });
    } catch { /* already gone */ }
  }
}

// -------------------------------------------------------------------- routes

async function handleAnalyze(req, res, url) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_BYTES) {
    return sendJson(res, 413, { code: 'too-large', message: 'That file is over 250 MB.' });
  }
  if (active >= MAX_ACTIVE) {
    return sendJson(res, 503, { code: 'busy', message: 'The server is busy. Try again in a minute.' });
  }

  active += 1;
  const id = crypto.randomUUID();
  const dir = path.join(JOBS_DIR, id);
  try {
    await fsp.mkdir(dir, { recursive: true });
    const input = path.join(dir, 'input.bin');
    await saveBody(req, input);

    const { audioIndex, ...result } = await analyzeFile(input);
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify({
      outcome: result.outcome,
      side: result.side || null,
      audioIndex,
      name: safeBaseName(url.searchParams.get('name'))
    }));
    sendJson(res, 200, { id, ...result });
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    if (!res.headersSent) sendError(res, err);
  } finally {
    active -= 1;
  }
}

async function handleDownload(res, id, kind) {
  const dir = path.join(JOBS_DIR, id);
  let meta;
  try {
    meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));
  } catch {
    return sendJson(res, 404, { code: 'expired', message: 'That file is gone. Files are deleted after 30 minutes.' });
  }
  if (kind === 'fixed' && meta.outcome !== 'fix') {
    return sendJson(res, 404, { code: 'no-fix', message: 'There is no repaired file for this recording.' });
  }

  const input = path.join(dir, 'input.bin');
  const output = path.join(dir, kind === 'fixed' ? 'fixed.m4a' : 'original.mka');
  const downloadName = kind === 'fixed'
    ? `${meta.name}-fixed.m4a`
    : `${meta.name}-original-audio.mka`;

  try {
    await fsp.access(output).catch(async () => {
      if (!building.has(output)) {
        const job = (kind === 'fixed'
          ? renderFixed(input, output, meta.audioIndex, meta.side)
          : extractOriginal(input, output, meta.audioIndex)
        ).finally(() => building.delete(output));
        building.set(output, job);
      }
      await building.get(output);
    });
  } catch (err) {
    await fsp.rm(output, { force: true }).catch(() => {});
    console.error(err);
    return sendJson(res, 422, { code: 'convert-failed', message: 'We could not create that file.' });
  }

  const stat = await fsp.stat(output);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': kind === 'fixed' ? 'audio/mp4' : 'audio/x-matroska',
    'Content-Length': stat.size,
    'Content-Disposition': `attachment; filename="${downloadName}"`,
    'Cache-Control': 'no-store'
  });
  fs.createReadStream(output).pipe(res);
}

async function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
  if (pathname.endsWith('/')) pathname += 'index.html';

  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');

  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
}

function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const download = url.pathname.match(/^\/api\/download\/([0-9a-f-]{36})\/(fixed|original)$/);

      if (req.method === 'POST' && url.pathname === '/api/analyze') return await handleAnalyze(req, res, url);
      if (req.method === 'GET' && download) return await handleDownload(res, download[1], download[2]);
      if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, url);
      return send(res, 405, 'Method not allowed');
    } catch (err) {
      if (!res.headersSent) sendError(res, err);
      else res.destroy();
    }
  });
}

if (require.main === module) {
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  cleanupOld();
  setInterval(cleanupOld, 5 * 60 * 1000).unref();
  createServer().listen(PORT, HOST, () => {
    console.log(`Lopsided Audio Fixer: http://${HOST}:${PORT}`);
  });
}

module.exports = { createServer, cleanupOld, JOBS_DIR };
