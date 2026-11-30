/**
 * PK ↔ Deposco sync console — self-contained web UI for one-off manual syncs.
 *
 * Self-contained & Railway-ready: this folder is its own deployable repo. `npm run build`
 * compiles src/ → dist/, `npm start` runs this server. It spawns the compiled single-order
 * sync workers and streams their verbose stdout/stderr to the browser (SSE):
 *   TRFO...                      → dist/to/sync-to.js   (transfer)
 *   WSP...                       → dist/po/sync-po.js   (purchase order)
 *   PKSO/WSOD/HDSO/DISO/TEST...  → dist/co/sync-co.js   (sales -> customer order)
 * Two buttons per order: "Push → Deposco" (--push-only) and "Ship/Receive → BC" (--post-only).
 *
 * Env:
 *   PORT           listen port (Railway injects this; falls back to WEB_PORT then 8787)
 *   WEB_USER, WEB_PASS  if BOTH set, gate the whole app behind HTTP Basic Auth
 *   plus the BC_ and DEPOSCO_ vars the workers need (see .env.example)
 */
import 'dotenv/config'; // load .env locally (Railway injects env vars directly)
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import pg from 'pg';
import { sweepAlerts, recentAlerts, channelsConfigured } from './dist/sync/alerts.js';
import { deadLetteredInvAdjustments } from './dist/sync/db-log.js';
import { resolveByWebshopCode } from './dist/sync/inventory.js';
import { loadBcConfig } from './dist/sync/config.js';
import { mapWithConcurrency } from './dist/sync/bc-client.js';
import { getBcToken } from './dist/auth.js';

// Lazy read-only pool for rendering the sync logs (sync_runs / sync_events). Null if
// DATABASE_URL isn't set — the /logs view then shows "logging not configured".
let pgPool = null;
function db() {
  if (!process.env.DATABASE_URL) return null;
  if (!pgPool) pgPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3, connectionTimeoutMillis: 10_000 });
  return pgPool;
}

// Shared by /logs/data and /logs/export.csv so the file you download is exactly the list you were
// looking at. The status filter keeps its fixed allowlist; worker and the free-text search are
// bound parameters, never interpolated. The search also covers `detail` (the JSON column) so a
// BC CorrelationId or an error body that got truncated out of `message` is still findable.
function logsFilter(url) {
  const filter = url.searchParams.get('filter') || 'issues';
  const worker = (url.searchParams.get('worker') || '').trim();
  const q = (url.searchParams.get('q') || '').trim();
  const clauses = [];
  const params = [];
  if (filter === 'fail') clauses.push("status = 'fail'");
  else if (filter === 'issues') clauses.push("status in ('fail','desync','floor')");
  if (worker) { params.push(worker); clauses.push(`worker = $${params.length}`); }
  if (q) {
    params.push(`%${q}%`);
    clauses.push(`(entity_id ilike $${params.length} or message ilike $${params.length} or detail::text ilike $${params.length})`);
  }
  return { where: clauses.length ? `where ${clauses.join(' and ')}` : '', params };
}

// Console-level logging for order piping — one sync_event per order (ok/fail + the error line),
// so po/co/to runs show up in /logs uniformly without editing each worker. Never throws.
async function logRunStart(worker, trigger) {
  const p = db(); if (!p) return null;
  try { return (await p.query('insert into sync_runs(worker,trigger) values($1,$2) returning id', [worker, trigger])).rows[0].id; }
  catch (e) { console.warn('[logs] run start:', e.message); return null; }
}
async function logRunFinish(id, status, counts) {
  const p = db(); if (!p || id == null) return;
  try { await p.query('update sync_runs set finished_at=now(), status=$2, counts=$3 where id=$1', [id, status, JSON.stringify(counts)]); }
  catch (e) { console.warn('[logs] run finish:', e.message); }
}
async function logOrderEvent(ev) {
  const p = db(); if (!p) return;
  try {
    await p.query(
      `insert into sync_events(run_id,worker,direction,entity_type,entity_id,action,status,side,message)
       values($1,$2,$3,'order',$4,$5,$6,$7,$8)`,
      [ev.runId ?? null, ev.worker, ev.direction ?? null, ev.entityId ?? null, ev.action ?? null, ev.status, ev.side ?? null, ev.message ?? null]);
  } catch (e) { console.warn('[logs] event:', e.message); }
}

// ── Scheduled inventory pull ────────────────────────────────────────────────
// Runs the pull automatically every INV_SCHEDULE_MS so Deposco adjustments flow without a
// button click. `invBusy` is the run-lock, SHARED with the manual /inv route, so a scheduled
// tick and a button press can't overlap and double-post (single Railway replica → in-process
// flag is a sufficient lock). Set INV_SCHEDULE_MS=0 to disable. The worker logs to the DB itself.
const INV_SCHEDULE_MS = parseInt(process.env.INV_SCHEDULE_MS ?? '300000', 10);
let invBusy = false;
function runScheduledInvPull() {
  if (invBusy) { console.log('[schedule] inv pull skipped — previous sync still running'); return; }
  invBusy = true;
  console.log(`[schedule] inventory pull tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/inv/sync-inv.js'), '--once', '--pull-only'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule' } });
  child.stdout.on('data', (d) => process.stdout.write('[inv] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[inv] ' + d));
  child.on('close', () => { invBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); invBusy = false; });
}

// Run-lock for manual order pushes, keyed by order number and SHARED across /sync requests
// (same idea as invBusy; single Railway replica → an in-process set is a sufficient lock).
//
// Why this exists: the workers' "already in Deposco?" existence check is a read followed by a
// POST, which is only safe if one process at a time is doing it for a given order. On
// 2026-08-12 two /sync requests for DISO210970 landed 78ms apart (runs 13483/13484), each
// spawned its own `sync-co.js --order …` child, both lookups answered "not found", and both
// POSTed — Deposco ended up with CO381 and CO382, duplicate copies of one BC sales order.
// customerOrders POST does not upsert, so a duplicate is a real second document in the WMS.
const inFlightOrders = new Set();

// Scheduled sales-order push — the CO worker's batch tick (--once) lists recent RELEASED SOs
// per prefix and pushes any not yet in Deposco (idempotent existence check). Own lock so
// overlapping ticks can't double-run. The worker logs each new push / failure to the DB.
const ORDER_SCHEDULE_MS = parseInt(process.env.ORDER_SCHEDULE_MS ?? '300000', 10);
let coBusy = false;
function runScheduledOrderPush() {
  if (coBusy) { console.log('[schedule] order push skipped — previous run still running'); return; }
  coBusy = true;
  console.log(`[schedule] order push tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/co/sync-co.js'), '--once'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule' } });
  child.stdout.on('data', (d) => process.stdout.write('[co] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[co] ' + d));
  child.on('close', () => { coBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); coBusy = false; });
}

// Scheduled PO sync (BC→Deposco push + Deposco→BC receipt pull), batch --once.
const PO_SCHEDULE_MS = parseInt(process.env.PO_SCHEDULE_MS ?? '300000', 10);
let poBusy = false;
function runScheduledPoSync() {
  if (poBusy) { console.log('[schedule] PO sync skipped — previous run still running'); return; }
  poBusy = true;
  console.log(`[schedule] PO sync tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/po/sync-po.js'), '--once'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule' } });
  child.stdout.on('data', (d) => process.stdout.write('[po] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[po] ' + d));
  child.on('close', () => { poBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); poBusy = false; });
}

// Scheduled TO sync (transfer orders). Push is enabled for the scheduled run (TO_PUSH_ENABLED
// defaults true here); BC-side posting stays gated by TO_POST_ENABLED (default off). Now reads
// headers from our own bmiTransferHeaders page (not the fragile TransferOrders OData feed), so
// it's back ON by default.
const TO_SCHEDULE_MS = parseInt(process.env.TO_SCHEDULE_MS ?? '300000', 10);
let toBusy = false;
function runScheduledToSync() {
  if (toBusy) { console.log('[schedule] TO sync skipped — previous run still running'); return; }
  toBusy = true;
  console.log(`[schedule] TO sync tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/to/sync-to.js'), '--once'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule', TO_PUSH_ENABLED: process.env.TO_PUSH_ENABLED ?? 'true' } });
  child.stdout.on('data', (d) => process.stdout.write('[to] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[to] ' + d));
  child.on('close', () => { toBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); toBusy = false; });
}

// Scheduled RO sync (sales return orders → Deposco PO receive flow). Same gating shape as TO:
// push on by default for the scheduled run, BC-side receipt posting gated by RO_POST_ENABLED.
const RO_SCHEDULE_MS = parseInt(process.env.RO_SCHEDULE_MS ?? '300000', 10);
let roBusy = false;
function runScheduledRoSync() {
  if (roBusy) { console.log('[schedule] RO sync skipped — previous run still running'); return; }
  roBusy = true;
  console.log(`[schedule] RO sync tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/ro/sync-ro.js'), '--once'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule', RO_PUSH_ENABLED: process.env.RO_PUSH_ENABLED ?? 'true' } });
  child.stdout.on('data', (d) => process.stdout.write('[ro] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[ro] ' + d));
  child.on('close', () => { roBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); roBusy = false; });
}

// Scheduled PRO sync (purchase return orders → Deposco CO ship flow). Same gating as RO.
const PRO_SCHEDULE_MS = parseInt(process.env.PRO_SCHEDULE_MS ?? '300000', 10);
let proBusy = false;
function runScheduledProSync() {
  if (proBusy) { console.log('[schedule] PRO sync skipped — previous run still running'); return; }
  proBusy = true;
  console.log(`[schedule] PRO sync tick @ ${new Date().toISOString()}`);
  const child = spawn('node', [resolve(ROOT, 'dist/pro/sync-pro.js'), '--once'], { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'schedule', PRO_PUSH_ENABLED: process.env.PRO_PUSH_ENABLED ?? 'true' } });
  child.stdout.on('data', (d) => process.stdout.write('[pro] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[pro] ' + d));
  child.on('close', () => { proBusy = false; });
  child.on('error', (e) => { console.log('[schedule] spawn error:', e.message); proBusy = false; });
}

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT ?? process.env.WEB_PORT ?? '8787', 10);

// Optional HTTP Basic Auth gate. Enabled only when BOTH WEB_USER and WEB_PASS are set
// (so local dev stays open). This console mutates PRODUCTION Deposco/BC — set these on Railway.
const AUTH_USER = process.env.WEB_USER ?? '';
const AUTH_PASS = process.env.WEB_PASS ?? '';
const AUTH_ON = AUTH_USER !== '' && AUTH_PASS !== '';
function authOk(req) {
  if (!AUTH_ON) return true;
  const h = req.headers.authorization ?? '';
  if (!h.startsWith('Basic ')) return false;
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
  return u === AUTH_USER && p === AUTH_PASS;
}

// prefix → compiled worker
function workerFor(order) {
  const u = order.toUpperCase();
  if (u.startsWith('TRFO')) return { script: 'dist/to/sync-to.js', kind: 'transfer' };
  if (u.startsWith('SRTO')) return { script: 'dist/ro/sync-ro.js', kind: 'sales return' };
  if (u.startsWith('PROD')) return { script: 'dist/pro/sync-pro.js', kind: 'purchase return' };
  if (u.startsWith('WSP')) return { script: 'dist/po/sync-po.js', kind: 'purchase order' };
  if (/^(PKSO|WSOD|HDSO|DISO|TEST)/.test(u)) return { script: 'dist/co/sync-co.js', kind: 'sales order' };
  return null;
}

const PAGE = /* html */ `<!doctype html><html><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>PK ↔ Deposco Sync Console</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif; background:#0d1117; color:#c9d1d9; }
  header { padding:16px 20px; border-bottom:1px solid #21262d; }
  h1 { margin:0; font-size:16px; font-weight:600; }
  .sub { color:#8b949e; font-size:12px; margin-top:2px; }
  .bar { display:flex; gap:8px; align-items:center; padding:16px 20px; flex-wrap:wrap; }
  input { flex:0 0 220px; padding:9px 12px; border-radius:6px; border:1px solid #30363d; background:#010409; color:#e6edf3; font:14px monospace; text-transform:uppercase; }
  input:focus { outline:none; border-color:#1f6feb; }
  .chip { font-size:12px; padding:3px 9px; border-radius:20px; background:#161b22; border:1px solid #30363d; color:#8b949e; }
  .chip.ok { color:#3fb950; border-color:#238636; } .chip.bad { color:#f85149; border-color:#8b2b25; }
  button { padding:9px 14px; border-radius:6px; border:1px solid #30363d; cursor:pointer; font-size:13px; font-weight:600; color:#e6edf3; }
  button:disabled { opacity:.45; cursor:not-allowed; }
  .push { background:#1f6feb; border-color:#1f6feb; }
  .post { background:#238636; border-color:#238636; }
  .inv { background:#8957e5; border-color:#8957e5; }
  .sep { width:1px; align-self:stretch; background:#30363d; margin:0 4px; }
  .clear { background:#161b22; margin-left:auto; }
  #log { margin:0 20px 20px; padding:12px 14px; background:#010409; border:1px solid #21262d; border-radius:8px;
         height:calc(100vh - 190px); overflow:auto; font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace; white-space:pre-wrap; }
  .ln { display:block; }
  .run { color:#58a6ff; font-weight:700; margin-top:10px; border-top:1px dashed #21262d; padding-top:8px; }
  .err { color:#f85149; } .warn { color:#d29922; } .ok { color:#3fb950; } .dim { color:#6e7681; }
</style></head><body>
<header><h1>PK ↔ Deposco Sync Console &nbsp;<a href="/logs" style="font-size:12px;font-weight:500;color:#8957e5;">→ Sync Logs</a> &nbsp;<a href="/alerts" style="font-size:12px;font-weight:500;color:#d29922;">→ Alerts</a></h1>
<div class="sub">Type one or more BC order #s — space/comma separated (TRFO / SRTO / PROD / WSP / PKSO / WSOD / HDSO / DISO / TEST). ① pushes to Deposco. ② posts the Deposco ship/receive back to BC. Runs sequentially.</div></header>
<div class="bar">
  <input id="order" placeholder="WSOD139248, WSOD139249 TEST0001" autocomplete="off" spellcheck="false"/>
  <span id="type" class="chip">enter an order</span>
  <button class="push" id="btnPush" disabled>① Push → Deposco</button>
  <button class="post" id="btnPost" disabled>② Ship / Receive → BC</button>
  <span class="sep"></span>
  <button class="inv" id="btnInvPull">Inventory Pull (Deposco → BC)</button>
  <button class="inv" id="btnInvRetryDead" title="Inventory adjustments BC rejected are never retried on their own. After fixing the cause in BC (blocked variant, missing stock …), click to replay all of them. Already-posted ones are skipped.">Retry dead-lettered inventory</button>
  <a href="/inv/dead-letters.csv" style="font-size:12px;color:#8957e5;" title="Item No, Variant Code, Webshop Variant Code and total quantity of every dead-lettered adjustment — for a BC item journal">⬇ dead-lettered CSV</a>
  <button class="inv" id="btnRetryChronic" title="Orders whose BC post-back has failed 2+ days are only retried hourly. After fixing them in BC, click to retry all of them on the next scheduled tick.">Retry chronic now</button>
  <button class="clear" id="btnClear">Clear log</button>
</div>
<div id="log"></div>
<script>
const $=(id)=>document.getElementById(id);
const order=$('order'), type=$('type'), log=$('log');
const kinds=[['TRFO','transfer'],['SRTO','sales return'],['PROD','purchase return'],['WSP','purchase order'],['PKSO','sales order'],['WSOD','sales order'],['HDSO','sales order'],['DISO','sales order'],['TEST','sales order']];
function parseOrders(v){ return [...new Set(v.split(/[\\s,]+/).map(s=>s.trim().toUpperCase()).filter(Boolean))]; }
function detectOne(o){ const m=kinds.find(([p])=>o.startsWith(p)); return m?m[1]:null; }
function refresh(){
  const list=parseOrders(order.value);
  const valid=list.filter(detectOne), bad=list.filter(o=>!detectOne(o));
  if(list.length===0){ type.textContent='enter order(s)'; type.className='chip'; }
  else if(valid.length===0){ type.textContent='unknown prefix'; type.className='chip bad'; }
  else { type.textContent=valid.length+' order'+(valid.length>1?'s':'')+(bad.length?' (+'+bad.length+' unknown)':''); type.className='chip ok'; }
  const ok = valid.length>0;
  $('btnPush').disabled=!ok; $('btnPost').disabled=!ok;
}
order.addEventListener('input',refresh);
function line(text,cls){ const el=document.createElement('span'); el.className='ln '+(cls||''); el.textContent=text; log.appendChild(el); log.scrollTop=log.scrollHeight; }
function classify(t){ if(/error|fatal|❌|failed/i.test(t))return'err'; if(/warn|⚠|skip/i.test(t))return'warn'; if(/✅|posted|ok\\b|accepted|completed|HTTP 20/i.test(t))return'ok'; return ''; }
function run(mode){
  const list=parseOrders(order.value); if(!list.length)return;
  const label=mode==='push'?'PUSH → Deposco':'SHIP/RECEIVE → BC';
  line('\\n════════ '+list.length+' order(s)  '+label+'  '+new Date().toLocaleTimeString()+' ════════','run');
  $('btnPush').disabled=true; $('btnPost').disabled=true;
  const es=new EventSource('/sync?orders='+encodeURIComponent(list.join(','))+'&mode='+mode);
  es.onmessage=(e)=>line(e.data, classify(e.data));
  es.addEventListener('done',(e)=>{ line('▸ batch done (exit '+e.data+')','dim'); es.close(); refresh(); });
  es.onerror=()=>{ line('▸ stream closed','dim'); es.close(); refresh(); };
}
$('btnPush').onclick=()=>run('push');
$('btnPost').onclick=()=>run('post');
function runInvPull(dir){
  line('\\n──────── INVENTORY '+(dir==='retry-dead'?'RETRY DEAD-LETTERED':'PULL')+' (Deposco → BC)  '+new Date().toLocaleTimeString()+' ────────','run');
  $('btnInvPull').disabled=true; $('btnInvRetryDead').disabled=true;
  const es=new EventSource('/inv?dir='+dir);
  es.onmessage=(e)=>line(e.data, classify(e.data));
  const stop=()=>{ $('btnInvPull').disabled=false; $('btnInvRetryDead').disabled=false; es.close(); };
  es.addEventListener('done',(e)=>{ line('▸ exit '+e.data,'dim'); stop(); });
  es.onerror=()=>{ line('▸ stream closed','dim'); stop(); };
}
$('btnInvPull').onclick=()=>runInvPull('pull');
$('btnInvRetryDead').onclick=()=>{ if(confirm('Replay every dead-lettered inventory adjustment into BC? Anything someone already entered in BC by hand will be posted a second time.')) runInvPull('retry-dead'); };
function retryChronic(){
  const b=$('btnRetryChronic'); b.disabled=true;
  line('\\n──────── RETRY CHRONIC  '+new Date().toLocaleTimeString()+' ────────','run');
  fetch('/retry-chronic',{method:'POST'}).then(r=>r.json()).then(d=>{
    if(d.error){ line('error: '+d.error,'err'); return; }
    line('▸ flush requested — every chronic order gets a fresh BC attempt on its worker\\'s next scheduled tick (≤5 min)','ok');
    line('  sales orders ('+d.co.length+'): '+(d.co.join(', ')||'none'));
    line('  transfer orders ('+d.to.length+'): '+(d.to.join(', ')||'none'));
  }).catch(e=>line('error: '+e.message,'err')).finally(()=>{ b.disabled=false; });
}
$('btnRetryChronic').onclick=retryChronic;
$('btnClear').onclick=()=>log.innerHTML='';
order.addEventListener('keydown',(e)=>{ if(e.key==='Enter'&&!$('btnPush').disabled) run('push'); });
refresh(); order.focus();
</script></body></html>`;

// Read-only ops view of the sync logs (sync_runs / sync_events). Polls /logs/data.
const LOGS_PAGE = /* html */ `<!doctype html><html><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Sync Logs — PK ↔ Deposco</title>
<style>
  :root { color-scheme: dark; } * { box-sizing: border-box; }
  body { margin:0; font:13px/1.5 -apple-system,Segoe UI,Roboto,sans-serif; background:#0d1117; color:#c9d1d9; }
  header { padding:14px 20px; border-bottom:1px solid #21262d; display:flex; align-items:center; gap:14px; flex-wrap:wrap; }
  h1 { margin:0; font-size:15px; font-weight:600; } a { color:#58a6ff; text-decoration:none; }
  .sub { color:#8b949e; font-size:12px; }
  .bar { display:flex; gap:8px; align-items:center; padding:12px 20px; flex-wrap:wrap; }
  button { padding:6px 12px; border-radius:6px; border:1px solid #30363d; background:#161b22; color:#c9d1d9; cursor:pointer; font-size:12px; font-weight:600; }
  button.on { background:#1f6feb; border-color:#1f6feb; color:#fff; }
  .runs { display:flex; gap:8px; padding:0 20px 10px; flex-wrap:wrap; }
  .run { border:1px solid #21262d; border-radius:6px; padding:6px 10px; font-size:11px; background:#0f141a; }
  .run b { color:#e6edf3; }
  table { width:calc(100% - 40px); margin:0 20px 24px; border-collapse:collapse; font-size:12.5px; }
  th { text-align:left; color:#8b949e; font-weight:600; border-bottom:1px solid #21262d; padding:6px 8px; position:sticky; top:0; background:#0d1117; }
  td { padding:6px 8px; border-bottom:1px solid #161b22; vertical-align:top; }
  tr.ev { cursor:pointer; } tr.ev:hover { background:#0f141a; }
  .badge { padding:1px 7px; border-radius:10px; font-size:11px; font-weight:700; }
  .s-fail { background:#3d1418; color:#ff7b72; } .s-desync,.s-floor { background:#3a2d10; color:#e3b341; }
  .s-ok { background:#12261a; color:#3fb950; } .s-skip { background:#1a1f26; color:#8b949e; }
  .side { font-size:10px; color:#8b949e; text-transform:uppercase; }
  .detail { display:none; white-space:pre-wrap; font:11px ui-monospace,Menlo,monospace; color:#8b949e; background:#010409; border:1px solid #21262d; border-radius:6px; padding:8px; margin-top:4px; }
  .mono { font:12px ui-monospace,Menlo,monospace; } .dim { color:#6e7681; }
  input[type=search], select { padding:6px 10px; border-radius:6px; border:1px solid #30363d; background:#0d1117; color:#c9d1d9; font-size:12px; }
  input[type=search] { width:300px; }
</style></head><body>
<header><h1>Sync Logs</h1><a href="/">← Console</a> <a href="/alerts" style="color:#d29922">Alerts →</a>
  <span class="sub" id="status">loading…</span>
  <label class="sub" style="margin-left:auto;"><input type="checkbox" id="auto" checked/> auto-refresh 10s</label></header>
<div class="bar">
  <button data-f="issues" class="on">Issues (fail / desync)</button>
  <button data-f="fail">Failures only</button>
  <button data-f="all">All events</button>
  <select id="worker" title="Worker"><option value="">all workers</option></select>
  <input type="search" id="q" placeholder="search order #, message, error text…" autocomplete="off"/>
  <span style="margin-left:auto;"></span>
  <button id="export" title="Download every row matching the current filters (max 10,000) as CSV — opens in Excel">Export CSV</button>
  <button id="prev">← Newer</button>
  <span id="pageind" class="sub"></span>
  <button id="next">Older →</button>
  <button id="refresh">Refresh</button></div>
<div class="runs" id="runs"></div>
<table><thead><tr><th>Time</th><th>Worker</th><th>Entity</th><th>Status</th><th>Message</th></tr></thead><tbody id="rows"></tbody></table>
<script>
var filter='issues', timer=null, page=0, qTimer=null;
function esc(s){ return String(s==null?'':s).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c];}); }
function fmt(ts){ return ts? new Date(ts).toLocaleString():''; }
function badge(s){ return '<span class="badge s-'+esc(s)+'">'+esc(s)+'</span>'; }
function qs(){ return 'filter='+encodeURIComponent(filter)+'&worker='+encodeURIComponent(document.getElementById('worker').value)+'&q='+encodeURIComponent(document.getElementById('q').value.trim()); }
function load(){
  fetch('/logs/data?'+qs()+'&page='+page).then(function(r){return r.json();}).then(function(d){
    var st=document.getElementById('status');
    if(!d.configured){ st.textContent='⚠ logging not configured (no DATABASE_URL on this deploy)'; return; }
    if(d.error){ st.textContent='DB error: '+d.error; return; }
    var q=document.getElementById('q').value.trim();
    st.textContent='updated '+new Date().toLocaleTimeString()+' · '+d.events.length+' event(s) shown'+(q?' · matching "'+q+'"':'');
    var sel=document.getElementById('worker'), cur=sel.value;
    if(d.workers){ sel.innerHTML='<option value="">all workers</option>'+d.workers.map(function(w){ return '<option value="'+esc(w)+'">'+esc(w)+'</option>'; }).join(''); sel.value=cur; }
    document.getElementById('pageind').textContent='page '+((d.page||0)+1);
    document.getElementById('prev').disabled=(d.page||0)<=0;
    document.getElementById('next').disabled=!d.hasMore;
    document.getElementById('runs').innerHTML=d.runs.map(function(r){ var c=r.counts||{}; return '<div class="run"><b>'+esc(r.worker)+'</b> '+esc(r.trigger)+' · '+esc(r.status||'…')+' <span class="dim">'+fmt(r.finished_at||r.started_at)+'</span><br>'+(c.posted||0)+' posted · '+(c.failed||0)+' fail · '+(c.floored||0)+' floor · '+(c.skipped||0)+' skip'+((c.deferred||c.shipDeferred)?' · '+(c.deferred||c.shipDeferred)+' chronic deferred':'')+'</div>'; }).join('');
    document.getElementById('rows').innerHTML=d.events.map(function(e){
      var detail=e.detail? JSON.stringify(e.detail,null,1):'';
      return '<tr class="ev"><td class="dim mono">'+fmt(e.ts)+'</td><td>'+esc(e.worker)+'</td><td class="mono">'+esc(e.entity_id||'')+(e.side?' <span class="side">'+esc(e.side)+'</span>':'')+'</td><td>'+badge(e.status)+'</td><td>'+esc(e.message||'')+(e.hits>1?' <span class="dim">×'+esc(e.hits)+' · last '+fmt(e.last_ts)+'</span>':'')+'</td></tr>'
        +'<tr><td colspan="5" style="padding:0 8px 6px;"><div class="detail">'+esc(detail)+'</div></td></tr>';
    }).join('')||'<tr><td colspan="5" class="dim">no events</td></tr>';
  }).catch(function(e){ document.getElementById('status').textContent='fetch error: '+e.message; });
}
document.getElementById('rows').addEventListener('click',function(e){ var tr=e.target.closest('tr.ev'); if(!tr)return; var det=tr.nextElementSibling.querySelector('.detail'); if(det) det.style.display=det.style.display==='block'?'none':'block'; });
Array.prototype.forEach.call(document.querySelectorAll('button[data-f]'),function(b){ b.onclick=function(){ filter=b.getAttribute('data-f'); page=0; Array.prototype.forEach.call(document.querySelectorAll('button[data-f]'),function(x){x.className=x===b?'on':'';}); load(); }; });
document.getElementById('prev').onclick=function(){ if(page>0){ page--; load(); } };
document.getElementById('next').onclick=function(){ page++; load(); };
document.getElementById('refresh').onclick=load;
document.getElementById('worker').onchange=function(){ page=0; load(); };
document.getElementById('q').addEventListener('input',function(){ clearTimeout(qTimer); qTimer=setTimeout(function(){ page=0; load(); },400); });
document.getElementById('q').addEventListener('keydown',function(e){ if(e.key==='Enter'){ clearTimeout(qTimer); page=0; load(); } });
document.getElementById('export').onclick=function(){ window.location='/logs/export.csv?'+qs(); };
function schedule(){ if(timer)clearInterval(timer); if(document.getElementById('auto').checked) timer=setInterval(load,10000); }
document.getElementById('auto').onchange=schedule;
load(); schedule();
</script></body></html>`;

// ── Permanent-failure alerts ────────────────────────────────────────────────
// The sweep (src/sync/alerts.ts) turns dead-lettered / stuck inventory adjustments and chronic
// order post-backs into sync_alerts rows and delivers each NEW one via webhook/email. Runs
// in-process (it only needs the DB + HTTP), staggered after the workers so a tick's fresh
// failures are picked up the same cycle. ALERT_SCHEDULE_MS=0 disables.
const ALERT_SCHEDULE_MS = parseInt(process.env.ALERT_SCHEDULE_MS ?? '300000', 10);
let alertsBusy = false;
async function runScheduledAlerts() {
  if (alertsBusy) return;
  alertsBusy = true;
  try {
    const r = await sweepAlerts();
    if (r.delivered > 0 || r.skipped) console.log(`[schedule] alerts sweep: scanned=${r.scanned} alerts=${r.alerts} new=${r.delivered}${r.skipped ? ` (${r.skipped})` : ''}`);
  } finally { alertsBusy = false; }
}

const ALERTS_PAGE = /* html */ `<!doctype html><html><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Alerts — PK ↔ Deposco</title>
<style>
  :root { color-scheme: dark; } * { box-sizing: border-box; }
  body { margin:0; font:13px/1.5 -apple-system,Segoe UI,Roboto,sans-serif; background:#0d1117; color:#c9d1d9; }
  header { padding:14px 20px; border-bottom:1px solid #21262d; display:flex; align-items:center; gap:14px; flex-wrap:wrap; }
  h1 { margin:0; font-size:15px; font-weight:600; } a { color:#58a6ff; text-decoration:none; }
  .sub { color:#8b949e; font-size:12px; }
  .bar { display:flex; gap:8px; align-items:center; padding:12px 20px; flex-wrap:wrap; }
  button { padding:6px 12px; border-radius:6px; border:1px solid #30363d; background:#161b22; color:#c9d1d9; cursor:pointer; font-size:12px; font-weight:600; }
  table { width:calc(100% - 40px); margin:0 20px 20px; border-collapse:collapse; font-size:12.5px; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid #21262d; vertical-align:top; }
  th { color:#8b949e; font-weight:600; position:sticky; top:0; background:#0d1117; }
  .k { font-family:ui-monospace,Menlo,monospace; font-size:11.5px; padding:2px 6px; border-radius:10px; border:1px solid #30363d; white-space:nowrap; }
  .k.dead { color:#f85149; border-color:#8b2b25; } .k.stuck { color:#d29922; border-color:#9e6a03; } .k.chronic { color:#8957e5; border-color:#8957e5; }
  .dim { color:#6e7681; } .err { color:#f85149; } .ok { color:#3fb950; }
  pre { margin:4px 0 0; white-space:pre-wrap; color:#8b949e; font-size:11.5px; }
</style></head><body>
<header><h1>Alerts</h1><a href="/">← Console</a> <a href="/logs">Sync Logs</a>
<span class="sub" id="chan"></span></header>
<div class="bar"><button id="sweep">Run sweep now</button><span class="sub" id="status"></span></div>
<table><thead><tr><th>When</th><th>Kind</th><th>Worker</th><th>Entity</th><th>Message</th><th>Delivered</th></tr></thead><tbody id="rows"></tbody></table>
<script>
const $=(id)=>document.getElementById(id);
const cls=(k)=>k==='inv-dead-letter'?'dead':k==='inv-stuck'?'stuck':'chronic';
function esc(s){ return String(s??'').replace(/[&<>]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }
function load(){
  fetch('/alerts/data').then(r=>r.json()).then(d=>{
    $('chan').textContent = d.configured ? ('delivery: '+(d.channels.length?d.channels.join(', '):'console only — set ALERT_WEBHOOK_URL or ALERT_EMAIL_TO')) : 'logging not configured (DATABASE_URL)';
    $('rows').innerHTML = (d.alerts||[]).map(a=>'<tr><td class="dim">'+new Date(a.ts).toLocaleString()+'</td><td><span class="k '+cls(a.kind)+'">'+esc(a.kind)+'</span></td><td>'+esc(a.worker)+'</td><td>'+esc(a.entity_id)+'</td><td>'+esc(a.message)+(a.detail?'<pre>'+esc(JSON.stringify(a.detail))+'</pre>':'')+'</td><td class="'+(a.error?'err':'ok')+'">'+esc(a.delivered_via||'—')+(a.error?'<pre>'+esc(a.error)+'</pre>':'')+'</td></tr>').join('') || '<tr><td colspan="6" class="dim">no alerts</td></tr>';
  }).catch(e=>{ $('status').textContent='error: '+e.message; });
}
$('sweep').onclick=()=>{ $('sweep').disabled=true; $('status').textContent='sweeping…'; fetch('/alerts/sweep',{method:'POST'}).then(r=>r.json()).then(r=>{ $('status').textContent='scanned '+r.scanned+' failure row(s), '+r.alerts+' alert condition(s), '+r.delivered+' new'; load(); }).catch(e=>$('status').textContent='error: '+e.message).finally(()=>{ $('sweep').disabled=false; }); };
load(); setInterval(load, 15000);
</script></body></html>`;

const server = createServer((req, res) => {
  if (!authOk(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="PK Deposco Console"' });
    res.end('auth required');
    return;
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  if (url.pathname === '/logs') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(LOGS_PAGE);
    return;
  }
  if (url.pathname === '/alerts') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(ALERTS_PAGE); return;
  }
  if (url.pathname === '/alerts/data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!db()) { res.end(JSON.stringify({ configured: false, alerts: [], channels: [] })); return; }
    recentAlerts(100).then((alerts) => res.end(JSON.stringify({ configured: true, alerts, channels: channelsConfigured() })))
      .catch((e) => res.end(JSON.stringify({ configured: true, error: e.message, alerts: [], channels: channelsConfigured() })));
    return;
  }
  if (url.pathname === '/alerts/sweep' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    sweepAlerts().then((r) => res.end(JSON.stringify(r))).catch((e) => res.end(JSON.stringify({ error: e.message })));
    return;
  }
  if (url.pathname === '/logs/data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const p = db();
    if (!p) { res.end(JSON.stringify({ configured: false })); return; }
    const PAGE_SIZE = 100;
    const page = Math.max(0, parseInt(url.searchParams.get('page') || '0', 10) || 0);
    const { where, params } = logsFilter(url);
    // fetch PAGE_SIZE+1 to know if there's a next page without a count query
    p.query(`select * from sync_events ${where} order by id desc limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, PAGE_SIZE + 1, page * PAGE_SIZE])
      .then((ev) => {
        const hasMore = ev.rows.length > PAGE_SIZE;
        const events = ev.rows.slice(0, PAGE_SIZE);
        return Promise.all([
          p.query('select id,worker,trigger,started_at,finished_at,status,counts from sync_runs order by id desc limit 15'),
          p.query('select distinct worker from sync_events order by worker'),
        ]).then(([runs, workers]) => res.end(JSON.stringify({
          configured: true, events, runs: runs.rows, page, hasMore, workers: workers.rows.map((w) => w.worker),
        })));
      })
      .catch((e) => res.end(JSON.stringify({ configured: true, error: e.message })));
    return;
  }
  // Same filters as the page, every matching row (capped), as a file. CSV rather than XLSX on
  // purpose: Excel opens it directly and it needs no dependency — the BOM up front is what stops
  // Excel from mangling the ✓/⚠/→ characters the workers put in messages.
  if (url.pathname === '/logs/export.csv') {
    const p = db();
    if (!p) { res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('logging DB not configured (no DATABASE_URL)'); return; }
    const { where, params } = logsFilter(url);
    const EXPORT_CAP = 10_000;
    p.query(`select ts,worker,entity_type,entity_id,side,action,status,message,hits,last_ts,detail,run_id from sync_events ${where} order by id desc limit $${params.length + 1}`,
      [...params, EXPORT_CAP])
      .then((r) => {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="sync-events-${stamp}.csv"`,
        });
        const cols = ['ts', 'worker', 'entity_type', 'entity_id', 'side', 'action', 'status', 'message', 'hits', 'last_ts', 'detail', 'run_id'];
        const cell = (v) => {
          if (v == null) return '';
          const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        res.write('﻿' + cols.join(',') + '\r\n');
        for (const row of r.rows) res.write(cols.map((c) => cell(row[c])).join(',') + '\r\n');
        if (r.rows.length === EXPORT_CAP) res.write(`# truncated at ${EXPORT_CAP} rows — narrow the filter or search to export the rest\r\n`);
        res.end();
      })
      .catch((e) => { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(`export failed: ${e.message}`); });
    return;
  }
  // "Retry chronic now": stamp a flush for both workers that pace chronic retries. Each worker
  // compares the stamp against a chronic order's last attempt (chronicDue) — anything attempted
  // before the stamp gets one fresh BC attempt on its next scheduled tick, then goes back to hourly.
  if (url.pathname === '/retry-chronic' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const p = db();
    if (!p) { res.end(JSON.stringify({ error: 'logging DB not configured (no DATABASE_URL)' })); return; }
    const stamp = (worker) => p.query(
      `insert into sync_cursors(worker,key,last_synced,updated_at)
       values($1,'chronic-flush',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),now())
       on conflict (worker,key) do update set last_synced=excluded.last_synced, updated_at=now()`, [worker]);
    // Same definition as chronicFailures() in db-log.ts: failing on 2+ distinct days in the last week.
    const list = (worker, action) => p.query(
      `select entity_id from sync_events
        where worker=$1 and action=$2 and status='fail' and entity_id is not null and ts > now() - interval '7 days'
        group by entity_id having count(distinct (ts at time zone 'UTC')::date) >= 2 order by entity_id`, [worker, action])
      .then((r) => r.rows.map((x) => x.entity_id));
    Promise.all([stamp('co'), stamp('to'), list('co', 'pull'), list('to', 'post')])
      .then(([, , co, to]) => { console.log(`[web] retry-chronic flush: ${co.length} SO, ${to.length} TO`); res.end(JSON.stringify({ ok: true, co, to })); })
      .catch((e) => res.end(JSON.stringify({ error: e.message })));
    return;
  }
  if (url.pathname === '/sync') {
    // Accepts one or many orders (?orders=A,B,C — or legacy ?order=A). Mixed types are fine;
    // each routes to its own worker and runs SEQUENTIALLY (readable logs, no concurrent posts).
    // "Sequential" only holds WITHIN one request — see inFlightOrders for the cross-request lock.
    const raw = url.searchParams.get('orders') || url.searchParams.get('order') || '';
    const mode = url.searchParams.get('mode') === 'post' ? 'post' : 'push';
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (data) => res.write(`data: ${String(data).replace(/\n/g, '\ndata: ')}\n\n`);
    const done = (code) => { res.write(`event: done\ndata: ${code}\n\n`); res.end(); };

    const requested = [...new Set(raw.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 50);
    if (requested.length === 0) { send('no order numbers provided'); return done(1); }

    // Claim each order for the life of this request. A double-fired button (or a second tab)
    // gets "already syncing" instead of a second child process racing the first one's
    // existence check — which is how duplicate Deposco documents get created.
    const orders = requested.filter((o) => !inFlightOrders.has(o));
    for (const o of requested) {
      if (orders.includes(o)) inFlightOrders.add(o);
      else send(`⚠ ${o}: already syncing right now — skipped (no duplicate push)`);
    }
    if (orders.length === 0) { send('nothing to do — all requested orders are already syncing'); return done(0); }
    const release = () => { for (const o of orders) inFlightOrders.delete(o); };

    const flag = mode === 'push' ? '--push-only' : '--post-only';
    let currentChild = null;
    let aborted = false;
    req.on('close', () => { aborted = true; if (currentChild) currentChild.kill(); });

    const runOne = (order) => new Promise((resolveRun) => {
      if (!/^[A-Za-z0-9._-]+$/.test(order)) { send(`⚠ ${order}: invalid order number — skipped`); return resolveRun({ order, skipped: true }); }
      const w = workerFor(order);
      if (!w) { send(`⚠ ${order}: unknown order prefix — skipped`); return resolveRun({ order, skipped: true }); }
      send(`\n──────── ${order}  (${w.kind})  ${flag} ────────`);
      const child = spawn('node', [resolve(ROOT, w.script), '--order', order, flag], { cwd: ROOT, env: process.env });
      currentChild = child;
      const worker = w.script.split('/')[1]; // co | po | to
      let buf = '', lastErr = '', lastLine = '';
      const onData = (chunk) => {
        buf += chunk.toString();
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        for (const l of parts) { send(l); const t = l.trim(); if (t) lastLine = t; if (/error|fatal|failed|❌|not subscribed|not found|HTTP [45]\d\d/i.test(l)) lastErr = t; }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('close', (code) => { if (buf) { send(buf); const t = buf.trim(); if (t) lastLine = t; if (/error|fatal|failed|❌/i.test(buf)) lastErr = t; } send(`▸ ${order} exit ${code ?? 0}`); currentChild = null; resolveRun({ order, worker, code: code ?? 0, lastErr, lastLine }); });
      child.on('error', (err) => { send(`▸ ${order} spawn error: ${err.message}`); currentChild = null; resolveRun({ order, worker, code: 1, lastErr: `spawn error: ${err.message}`, lastLine: '' }); });
    });

    (async () => {
      try {
        send(`▸ ${orders.length} order(s) [${mode}]: ${orders.join(', ')}`);
        const runId = await logRunStart('orders', 'manual');
        const direction = mode === 'push' ? 'bc->deposco' : 'deposco->bc';
        let ok = 0, fail = 0;
        for (const order of orders) {
          if (aborted) break;
          const r = await runOne(order);
          if (r.skipped) continue;
          // exit 3 = push attempted but nothing pushable (data problem) → desync warning, not a hard fail.
          const status = r.code === 0 ? 'ok' : r.code === 3 ? 'desync' : 'fail';
          if (status === 'ok') ok++; else fail++;
          const side = /EOM|not subscribed|deposco/i.test(r.lastErr) ? 'deposco' : (status === 'ok' ? undefined : 'bc');
          await logOrderEvent({ runId, worker: r.worker, direction, action: mode, entityId: order, status, side, message: status === 'ok' ? 'ok' : (r.lastErr || r.lastLine || `exit ${r.code}`) });
        }
        await logRunFinish(runId, fail > 0 ? 'partial' : 'ok', { ok, fail });
        if (!aborted) done(0);
      } finally {
        // Always unlock — an abort (browser closed mid-stream) or a logging failure must not
        // leave an order permanently stuck as "already syncing".
        release();
      }
    })();
    return;
  }
  // Dead-lettered inventory adjustments, netted per SKU, shaped for a BC item journal.
  if (url.pathname === '/inv/dead-letters.csv') {
    (async () => {
      const dead = await deadLetteredInvAdjustments();
      const cfg = loadBcConfig(); const token = await getBcToken(cfg);
      const bySku = new Map();
      for (const d of dead) { const r = bySku.get(d.sku) ?? { qty: 0, ids: [] }; r.qty += d.quantity; r.ids.push(d.id); bySku.set(d.sku, r); }
      const cell = (v) => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const out = ['item_no,variant_code,webshop_variant_code,quantity,deposco_adjustment_ids'];
      // ~4 s per BC lookup, so not one at a time. Blank item/variant = no BC variant for this SKU.
      out.push(...await mapWithConcurrency([...bySku], 8, async ([sku, r]) => {
        const ref = await resolveByWebshopCode(cfg, token, sku).catch(() => null);
        return [ref?.itemNo, ref?.variantCode, sku, r.qty, r.ids.join(' ')].map(cell).join(',');
      }));
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="inv-dead-letters-${new Date().toISOString().slice(0, 10)}.csv"` });
      res.end('\uFEFF' + out.join('\r\n') + '\r\n');
    })().catch((e) => { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(`export failed: ${e.message}`); });
    return;
  }
  // Inventory-adjustment sync — one batch PULL tick (Deposco → BC). Not order-scoped.
  // Push (BC → Deposco) is intentionally not exposed: Deposco's inventoryAdjustments endpoint
  // is read-only and the write path needs the DISCRETE_INVENTORY_API subscription (off on HIVE).
  if (url.pathname === '/inv') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (data) => res.write(`data: ${String(data).replace(/\n/g, '\ndata: ')}\n\n`);

    // Share the scheduler's run-lock so a manual click can't overlap a scheduled tick.
    if (invBusy) { send('⚠ a scheduled/previous inventory sync is still running — try again in a moment'); res.write('event: done\ndata: 1\n\n'); res.end(); return; }
    invBusy = true;
    const args = [resolve(ROOT, 'dist/inv/sync-inv.js'), ...(url.searchParams.get('dir') === 'retry-dead' ? ['--retry-dead'] : ['--once', '--pull-only'])];
    send(`▸ inventory: node dist/inv/sync-inv.js ${args.slice(1).join(' ')}`);
    const child = spawn('node', args, { cwd: ROOT, env: { ...process.env, SYNC_TRIGGER: 'manual' } });

    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString();
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const l of parts) send(l);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => { invBusy = false; if (buf) send(buf); res.write(`event: done\ndata: ${code ?? 0}\n\n`); res.end(); });
    child.on('error', (err) => { invBusy = false; send(`spawn error: ${err.message}`); res.write('event: done\ndata: 1\n\n'); res.end(); });
    req.on('close', () => { child.kill(); });
    return;
  }
  res.writeHead(404); res.end('not found');
});

server.listen(PORT, () => {
  console.log(`[web] PK ↔ Deposco sync console → http://localhost:${PORT}`);
  console.log(`[web] basic auth: ${AUTH_ON ? 'ON' : 'OFF (set WEB_USER + WEB_PASS to enable)'}`);
  // Stagger the four workers so they don't all hit Deposco at once (each is its own process
  // with its own ~2.8/s throttle; overlapping them would blow past Deposco's 4/s). First run at
  // the offset, then every interval — offsets keep them spread across the 5-min cycle.
  const startScheduler = (name, fn, intervalMs, offsetMs) => {
    if (intervalMs <= 0) { console.log(`[schedule] ${name} DISABLED`); return; }
    console.log(`[schedule] ${name} every ${intervalMs / 1000}s (first run +${offsetMs / 1000}s)`);
    setTimeout(() => { fn(); setInterval(fn, intervalMs); }, offsetMs);
  };
  startScheduler('inventory pull', runScheduledInvPull, INV_SCHEDULE_MS, 5_000);
  startScheduler('order push (Released SOs)', runScheduledOrderPush, ORDER_SCHEDULE_MS, 50_000);
  startScheduler('PO sync', runScheduledPoSync, PO_SCHEDULE_MS, 95_000);
  startScheduler('TO sync', runScheduledToSync, TO_SCHEDULE_MS, 140_000);
  startScheduler('RO sync (returns)', runScheduledRoSync, RO_SCHEDULE_MS, 185_000);
  startScheduler('PRO sync (vendor returns)', runScheduledProSync, PRO_SCHEDULE_MS, 215_000);
  startScheduler('alerts sweep', runScheduledAlerts, ALERT_SCHEDULE_MS, 230_000);
});
