// Shared harness for the tasks-clone tests: a real tasks server on a temporary database serving
// TasksCloneApp/web, plus Playwright (chromium). Paths are overridable because the server lives in
// the assistant repo, not this one:
//   TASKS_SERVER  path to tasks-clone/server.mjs (default ~/coding/assistant/tasks-clone/server.mjs)
//   TASKS_PW      path to a playwright index.mjs (default ~/node_modules/playwright/index.mjs)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../TasksCloneApp/web');
export const SERVER = process.env.TASKS_SERVER || path.join(os.homedir(), 'coding/assistant/tasks-clone/server.mjs');
export const PW = process.env.TASKS_PW || path.join(os.homedir(), 'node_modules/playwright/index.mjs');
export const CAN_RUN = fs.existsSync(SERVER) && fs.existsSync(PW);
export const PORT = Number(process.env.TASKS_TEST_PORT || 18349);
export const BASE = `http://127.0.0.1:${PORT}`;
export const SECRET = 'test-secret';

export async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-clone-test-'));
  fs.writeFileSync(path.join(dir, 'secret'), SECRET + '\n');
  const proc = spawn('node', [SERVER], { stdio: 'ignore',
    env: { ...process.env, TASKS_PORT: String(PORT), TASKS_SECRET_FILE: path.join(dir, 'secret'), TASKS_STATE_DIR: path.join(dir, 'state'), TASKS_WEB_DIR: WEB } });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!(await fetch(BASE + '/health')).ok) throw new Error('tasks server did not start');
  return { dir, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

export async function launch() {
  const { chromium } = await import(PW);
  return chromium.launch();
}

const auth = { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' };
export async function serverState() {
  const r = await (await fetch(BASE + '/api/changes?since=0', { headers: auth })).json();
  return { lists: r.lists.filter((l) => !l.deleted), tasks: r.tasks.filter((t) => !t.deleted), all: r };
}
export async function serverOps(ops) {
  return (await fetch(BASE + '/api/sync', { method: 'POST', headers: auth, body: JSON.stringify({ since: 0, ops }) })).json();
}
export async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 100));
  }
}
