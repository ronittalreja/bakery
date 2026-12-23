// File: backend/utils/parsePool.js
// Pool of worker_threads that run PDF parsing off the main event loop.
//
// Usage (drop-in replacement for `new XParser().parseFromBuffer(...)`):
//   const { parsePdf } = require('../utils/parsePool');
//   const parsed = await parsePdf({ kind: 'invoice', buffer, fileName });
//   const parsed = await parsePdf({ kind: 'creditNote', filePath });
//   const parsed = await parsePdf({ kind: 'rosReceipt', buffer });
//
// kind: 'invoice' | 'creditNote' | 'rosReceipt'
// mode: 'buffer' (default, pass `buffer`+`fileName`) | 'file' (pass `filePath`)
//
// Env: PARSE_WORKERS (default min(4, cpus-1)), PARSE_JOB_TIMEOUT_MS (default 180000)
const { Worker } = require('worker_threads');
const os = require('os');
const path = require('path');

const WORKER_PATH = path.join(__dirname, 'parseWorker.js');
// Render's small instances (512Mi) OOM with several pdfjs worker threads —
// default to 2 there; PARSE_WORKERS still overrides everywhere.
const DEFAULT_POOL = process.env.RENDER ? 2 : Math.max(1, (os.cpus().length || 2) - 1);
const POOL_SIZE = Math.max(
  1,
  Math.min(4, Number(process.env.PARSE_WORKERS) || DEFAULT_POOL)
);
const JOB_TIMEOUT_MS = Number(process.env.PARSE_JOB_TIMEOUT_MS || 180000);

const workers = [];          // { worker, busy: pendingEntry|null }
const queue = [];            // pending jobs FIFO: { msg, entry }
const pending = new Map();   // jobId -> entry { resolve, reject, timer, slot }
let seq = 0;

function spawnWorker() {
  const worker = new Worker(WORKER_PATH);
  const slot = { worker, busy: null };
  worker.unref(); // don't keep the process alive just for the pool

  worker.on('message', (msg) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (entry.slot) entry.slot.busy = null;
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || 'Parse worker error'));
    pump();
  });

  const failSlotJobs = (err) => {
    for (const [id, entry] of pending) {
      if (entry.slot === slot) {
        pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(err);
      }
    }
  };

  worker.on('error', (err) => {
    console.error('[parsePool] worker error:', err.message);
    failSlotJobs(err);
    slot.busy = null;
    replaceWorker(slot);
  });

  worker.on('exit', (code) => {
    if (code !== 0) {
      console.error(`[parsePool] worker exited with code ${code}`);
      failSlotJobs(new Error(`Parse worker exited (code ${code})`));
      replaceWorker(slot);
    }
  });

  workers.push(slot);
  return slot;
}

function replaceWorker(deadSlot) {
  const idx = workers.indexOf(deadSlot);
  if (idx !== -1) workers.splice(idx, 1);
  try { deadSlot.worker.terminate(); } catch {}
  if (workers.length < POOL_SIZE) spawnWorker();
}

function pump() {
  while (queue.length) {
    const slot = workers.find((w) => !w.busy);
    if (!slot) return;
    const { msg, entry } = queue.shift();
    entry.slot = slot;
    slot.busy = entry;
    slot.worker.postMessage(msg);
  }
}

function parsePdf({ kind, buffer, fileName, filePath, mode }) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const msg = { id, kind, mode: mode || (filePath ? 'file' : 'buffer'), buffer, fileName, filePath };
    const entry = { resolve, reject, timer: null, slot: null };
    entry.timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      entry.reject(new Error(`PDF parse timed out after ${JOB_TIMEOUT_MS}ms (${kind})`));
      // A timed-out worker is likely stuck — kill & respawn it
      if (entry.slot) {
        entry.slot.busy = null;
        replaceWorker(entry.slot);
      }
      pump();
    }, JOB_TIMEOUT_MS);
    pending.set(id, entry);
    queue.push({ msg, entry });
    pump();
  });
}

function stats() {
  return {
    size: workers.length,
    configured: POOL_SIZE,
    busy: workers.filter((w) => w.busy).length,
    queued: queue.length,
    in_flight: pending.size,
  };
}

// Eagerly spawn the pool
for (let i = 0; i < POOL_SIZE; i++) spawnWorker();

module.exports = { parsePdf, stats, POOL_SIZE };
