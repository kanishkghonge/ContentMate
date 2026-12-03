/**
 * Edit service admin: create doctor accounts (their edit service key) and add credits.
 *
 *   node edit-worker/admin.mjs create "Dr Sanchita" 20     → prints the key to paste into her app
 *   node edit-worker/admin.mjs credits <key> 50            → add 50 credits (negative removes)
 *   node edit-worker/admin.mjs accounts
 *   node edit-worker/admin.mjs jobs
 *
 * Uses the same EDIT_API_BASE / EDIT_WORKER_TOKEN as the worker (config.json or env).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fileConfig = fs.existsSync(path.join(HERE, 'config.json')) ? JSON.parse(fs.readFileSync(path.join(HERE, 'config.json'), 'utf8')) : {};
const cfg = (name, fallback) => process.env[name] ?? fileConfig[name] ?? fallback;
const API = String(cfg('EDIT_API_BASE', 'http://localhost:8788/api/edit')).replace(/\/$/, '');
const TOKEN = cfg('EDIT_WORKER_TOKEN', 'dev-worker-token');

async function call(pathname, method = 'GET', body) {
  const response = await fetch(`${API}${pathname}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) { console.error(`${response.status}: ${text}`); process.exit(1); }
  return JSON.parse(text);
}

const [command, a, b] = process.argv.slice(2);
if (command === 'create' && a) console.log(await call('/admin/accounts', 'POST', { name: a, credits: Number(b) || 0 }));
else if (command === 'credits' && a && b) console.log(await call(`/admin/accounts/${encodeURIComponent(a)}/credits`, 'POST', { add: Number(b) }));
else if (command === 'accounts') console.table(await call('/admin/accounts'));
else if (command === 'jobs') console.table(await call('/admin/jobs'));
else console.log('Usage: node edit-worker/admin.mjs create "<name>" <credits> | credits <key> <n> | accounts | jobs');
