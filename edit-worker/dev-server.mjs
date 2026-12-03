/**
 * Local stand-in for Cloudflare Pages: serves the app and runs the real
 * functions/api/edit handler against local D1 (node:sqlite) and R2 (folder)
 * shims, so the whole edit service can be tested on one PC.
 *
 *   node edit-worker/dev-server.mjs            → http://localhost:8788
 *   Env: PORT, EDIT_WORKER_TOKEN (default "dev-worker-token"), EDIT_DEV_DATA (default edit-worker/.dev-data)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT || 8788);
const DATA = path.resolve(process.env.EDIT_DEV_DATA || path.join(HERE, '.dev-data'));
const TOKEN = process.env.EDIT_WORKER_TOKEN || 'dev-worker-token';
fs.mkdirSync(path.join(DATA, 'r2'), { recursive: true });

/* ---------- D1 shim ---------- */
const sqlite = new DatabaseSync(path.join(DATA, 'd1.sqlite'));
sqlite.exec(fs.readFileSync(path.join(HERE, 'schema.sql'), 'utf8'));
class Stmt {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.sql, args); }
  async first() { return sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args) }; }
  async run() { const r = sqlite.prepare(this.sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; }
}
const D1 = {
  prepare: (sql) => new Stmt(sql),
  async batch(stmts) {
    sqlite.exec('BEGIN');
    try { const out = []; for (const s of stmts) out.push(await s.run()); sqlite.exec('COMMIT'); return out; }
    catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  }
};

/* ---------- R2 shim (files on disk) ---------- */
const r2Path = (key) => path.join(DATA, 'r2', key.replace(/\.\./g, '_'));
const metaPath = (key) => `${r2Path(key)}.meta.json`;
const R2 = {
  async head(key) { return fs.existsSync(r2Path(key)) ? { size: fs.statSync(r2Path(key)).size } : null; },
  async get(key) {
    if (!fs.existsSync(r2Path(key))) return null;
    const meta = fs.existsSync(metaPath(key)) ? JSON.parse(fs.readFileSync(metaPath(key), 'utf8')) : {};
    return { size: fs.statSync(r2Path(key)).size, httpMetadata: meta, body: Readable.toWeb(fs.createReadStream(r2Path(key))) };
  },
  async createMultipartUpload(key, opts = {}) {
    const uploadId = crypto.randomUUID();
    fs.mkdirSync(path.join(DATA, 'parts', uploadId), { recursive: true });
    fs.writeFileSync(path.join(DATA, 'parts', uploadId, 'meta.json'), JSON.stringify(opts.httpMetadata || {}));
    return { uploadId };
  },
  resumeMultipartUpload(key, uploadId) {
    const dir = path.join(DATA, 'parts', uploadId);
    return {
      async uploadPart(n, body) {
        if (!fs.existsSync(dir)) throw new Error('Unknown upload.');
        const bytes = body && typeof body.getReader === 'function' ? await new Response(body).arrayBuffer() : body;
        fs.writeFileSync(path.join(dir, String(n)), Buffer.from(bytes));
        return { partNumber: n, etag: `etag-${n}` };
      },
      async complete(parts) {
        fs.mkdirSync(path.dirname(r2Path(key)), { recursive: true });
        const out = fs.openSync(r2Path(key), 'w');
        for (const p of parts) fs.writeSync(out, fs.readFileSync(path.join(dir, String(p.partNumber))));
        fs.closeSync(out);
        fs.copyFileSync(path.join(dir, 'meta.json'), metaPath(key));
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
  }
};

const env = { EDIT_DB: D1, EDIT_MEDIA: R2, EDIT_WORKER_TOKEN: TOKEN };
const handler = await import(pathToFileURL(path.join(ROOT, 'functions', 'api', 'edit', '[[path]].js')).href);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/edit/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      const response = await handler.onRequest({ request, env, params: { path: url.pathname.slice('/api/edit/'.length).split('/').filter(Boolean) } });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) for await (const chunk of response.body) res.write(chunk);
      return res.end();
    }
    if (url.pathname.startsWith('/edit-worker') || url.pathname.startsWith('/functions')) { res.writeHead(404); return res.end('Not found'); } // same as Cloudflare
    let file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    console.error(error);
    res.writeHead(500); res.end(String(error.message || error));
  }
}).listen(PORT, () => console.log(`ContentMate dev server with edit API on http://localhost:${PORT} (worker token: ${TOKEN === 'dev-worker-token' ? 'dev-worker-token' : 'from env'})`));
