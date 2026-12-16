// 课程目录：打开目录页、抓取条目状态、计算进度、生成待办队列
const fs = require('fs');
const cdp = require('./cdp');
const { cfg, catalogUrl, dataFile } = require('./config');
const { log } = require('./logger');

const sleep = cdp.sleep;

const loader = require('./catalog-load');

async function ensureCatalogTab() {
  const url = catalogUrl();
  return cdp.ensureTab(cdp.catalogMatch(url), url);
}

async function loggedIn() {
  const tab = (await cdp.list()).find(t => loader.sameCourse(t.url, catalogUrl()));
  if (!tab) return false;
  const c = await cdp.connect(tab.webSocketDebuggerUrl);
  try {
    const r = await c.js(`(()=>{const t=document.body?document.body.innerText:'';if(/\\u767b\\u5f55|\\u5bc6\\u7801|Sign in|Log in/i.test(location.href))return 'no';if(/\\u9000\\u51fa|\\u5b66\\u4e60\\u8fdb\\u5ea6|\\u8bfe\\u7a0b/i.test(t))return 'yes';if(document.querySelector('li[onclick]'))return 'yes';return 'no'})()`, 8000);
    return r === 'yes';
  } finally { c.close(); }
}

// 展开所有单元并抓取每条学习项的状态
async function dumpRows(wait = sleep) {
  if (!cfg.courseId) { log('请先扫描并选择课程', 'warn'); return []; }
  const url = catalogUrl();
  const tab = await ensureCatalogTab();
  const c = await cdp.connect(tab.webSocketDebuggerUrl);
  try {
    const result = await loader.load({ c, url, sleep: wait, log });
    if (!Array.isArray(result.rows) || !result.rows.some(row => row?.sco != null && row.sco !== '')) {
      log('目录未完整加载（' + result.reason + '），保留上次进度快照', 'error');
      return [];
    }
    const rows = progressState.normalizeRows(result.rows).map(r => ({ ...r, courseId:String(cfg.courseId) }));
    if (!rows.length) return [];
    const seen = new Set(), duplicates = new Set();
    for (const row of rows) {
      if (row.sco && seen.has(row.sco)) duplicates.add(row.sco);
      seen.add(row.sco);
    }
    if (duplicates.size) {
      log('目录含重复条目，保留上次快照，请刷新后再试', 'error');
      return [];
    }
    const notes = readDone();
    const updated = progressState.reconcile(rows, notes, classify);
    if (JSON.stringify(notes) !== JSON.stringify(updated)) saveJson(doneFile(), updated);
    saveJson(dataFile('status-rows.json'), rows);
    return rows;
  } finally { c.close(); }
}

const progressState = require('./progress-state');
const { checked } = require('./confirmation');
function classify(row) {
  const icon = row?.icon || '';
  if (/(?:^|[\s|])fa-(?:ban|lock)(?:$|[\s|])/i.test(icon)) return 'blocked';
  if (checked(icon)) return 'done';
  return /(?:^|[\s|/])(?:fa-circle(?:-o)?|unchecked)(?:$|[\s|.])/i.test(icon) ? 'open' : 'unknown';
}
const isDone = r => classify(r) === 'done';
const isLocked = r => classify(r) === 'blocked';

function progress(rows, units) {
  const out = [];
  for (const u of units) {
    // v2.2：只统计真正可点的学习项。目录里的分组标题（Listening / Speaking 等）
    // 没有 sco，网站本来就不算完成项，旧版把它们计入分母和已完成，进度虚高。
    const rs = rows.filter(r => r?.unit === u && r.sco);
    if (!rs.length) continue;
    out.push({ unit: u, done: rs.filter(isDone).length, total: rs.length });
  }
  return out;
}

function buildQueue(rows, units, skip, mode) {
  const items = rows
    .filter(r => r.sco && classify(r) === 'open' && units.includes(r.unit) && !shouldSkip(skip[r.sco], mode, r))
    .map(r => ({
      sco: r.sco,
      unit: r.unit,
      name: ('U' + r.unit + ' ' + String(r.text).replace(/开始学习.*/, '').replace(/\s+/g, ' ').trim()).slice(0, 40)
    }));
  const q = { items, cursor: 0, built: new Date().toISOString() };
  fs.writeFileSync(dataFile('queue.json'), JSON.stringify(q, null, 1));
  return q;
}

const FINAL = new Set(['submitted', 'passive', 'writing', 'locked', 'manual','platform_done']);
function shouldSkip(note, mode, row, now) {
  if (row && classify(row) !== 'open') return true;
  return progressState.skip(note, mode, now);
}

function readQueue() { try { return JSON.parse(fs.readFileSync(dataFile('queue.json'), 'utf8')); } catch (e) { return null; } }
function writeQueue(q) { fs.writeFileSync(dataFile('queue.json'), JSON.stringify(q, null, 1)); }

const doneFile = () => dataFile('done.json');
function saveJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}
function readDone() {
  const file = doneFile();
  if (!fs.existsSync(file)) return {};
  const records = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw Error('done.json 格式错误，已停止写入');
  return records;
}
function markDone(sco, note, now) {
  const d = readDone();
  const entry = typeof note === 'string' ? { status:'legacy', note } : note;
  d[sco] = progressState.nextAttempt(d[sco], entry, now);
  saveJson(doneFile(), d);
}

// ---------- v1.9 课程扫描：从学生首页抓取账号下全部课程（cid/classId/名称） ----------
async function scanCourses() {
  const idxUrl = 'https://welearn.sflep.com/student/index.aspx';
  let tab = (await cdp.list()).find(t => /student\/(index|course_info)\.aspx/i.test(t.url));
  if (!tab) { tab = await cdp.newTab(idxUrl); await sleep(3500); }
  const c = await cdp.connect(tab.webSocketDebuggerUrl);
  try {
    const cur = await c.js('location.href', 5000);
    if (!/student\/index\.aspx/i.test(cur || '')) {
      await c.cmd('Page.navigate', { url: idxUrl }, 10000);
      await sleep(4500);
    }
    const expr = `(()=>{const out=[];const seen={};
      [...document.querySelectorAll('a')].forEach(a=>{
        const href=a.getAttribute('href')||'';const cm=href.match(/cid=(\\d+)/);if(!cm)return;
        const km=href.match(/classid=(\\d+)/);
        const name=(a.textContent||'').replace(/\\s+/g,' ').trim();
        if(!name||name.length<2)return;
        const key=cm[1]+'-'+(km?km[1]:'');
        if(seen[key])return;seen[key]=1;
        out.push({cid:cm[1],classId:km?km[1]:'',name:name.slice(0,60)});
      });
      return JSON.stringify(out)})()`;
    const raw = await c.js(expr, 15000);
    let list = [];
    try { list = JSON.parse(raw || '[]'); } catch (e) { }
    return list;
  } finally {
    try { c.close(); } catch (e) { }
  }
}

module.exports = { classify, ensureCatalogTab, loggedIn, dumpRows, progress, buildQueue, readQueue, writeQueue, readDone, markDone, isDone, isLocked, shouldSkip, FINAL, scanCourses };
