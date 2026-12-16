// 本地界面服务：127.0.0.1 上的极简控制台，双击 exe 时自动打开为独立应用窗口
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const bus = require('./bus');
const { log, logFile } = require('./logger');
const { cfg, dataFile, saveConfig, VERSION, instance, scope } = require('./config');
const HTML = require('./ui-html');

const PREFERRED_PORT = 17380;
const PORT_TRIES = 12;

let server = null;
let port = 0;
let busy = false;          // 同一时刻只允许一个动作（跑批/扫描/采集）
const clients = new Set();

function json(res, obj, code) {
  const body = JSON.stringify(obj);
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(resolve => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 65536) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function currentState() {
  const state = require('./driver').getState();
  if (!state.running && !state.unitsProgress.length) {
    const rows = cachedRows();
    const units = [...new Set(rows.map(r=>r.unit))].sort((a,b)=>a-b);
    state.unitsProgress = require('./catalog').progress(rows,units);
  }
  return state;
}
function snapshot() {
  let bank = null;
  try {
    const b = require('./bank');
    const st = b.stats();
    bank = { conflicts:st.conflicts, legacy:st.legacy, total: st.total, manual: st.manual, auto: st.auto, updatedAt: st.updatedAt };
  } catch (e) { bank = {error:e.message}; }
  return {
    version: VERSION, instance, scope: scope(),
    state: currentState(),
    cfg: {
      units: cfg.units,
      available: cachedUnits(),
      classId: cfg.classId,
      bookVersion: cfg.bookVersion,
      minutes: cfg.sessionMinutes,
      settle: cfg.settleSeconds,
      dwell: cfg.dwellSeconds,
      mode: cfg.answerMode,
      courseId: cfg.courseId,
      natural: cfg.naturalMode,
      naturalMin: cfg.naturalMinSec,
      naturalMax: cfg.naturalMaxSec,
      maxItems: cfg.maxItemsPerDay,
      stopAtPct: cfg.stopAtPercent
    },
    bank: bank,
    busy: busy,
    log: bus.lines(200)
  };
}

function broadcast(type, payload) {
  const msg = 'data: ' + JSON.stringify(Object.assign({ type: type }, payload)) + '\n\n';
  for (const res of clients) {
    try { res.write(msg); } catch (e) { clients.delete(res); }
  }
}

// 引擎状态 → 界面
function hookEvents() {
  const driver = require('./driver');
  bus.on('state', st => broadcast('state', { state: st }));
  bus.on('log', (line,level) => broadcast('log', {line,level}));
  driver.setState({});   // 触发一次，保证界面拿到初始快照
}

// ---------- 动作 ----------
async function actStart(body) {
  if (!cfg.courseId) return {ok:false,error:'请先扫描并选择课程'};
  const driver = require('./driver');
  const units = (Array.isArray(body.units) ? body.units : String(body.units || '').split(','))
    .map(Number).filter(n => n > 0);
  if (!units.length) return { ok: false, error: '未选择单元' };
  const opts = {
    units: units,
    minutes: Number(body.minutes) || cfg.sessionMinutes,
    mode: body.mode === 'objective' ? 'objective' : 'both'
  };
  for (const [key, limit] of [['maxItems', 500], ['stopAtPct', 100]]) {
    if (body[key] == null || body[key] === '') continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < 0 || value > limit) return {ok:false, error:'停止条件超出范围'};
    opts[key] = Math.round(value);
  }
  if (body.settle != null && body.settle !== '') opts.settle = Number(body.settle);
  if (body.dwell != null && body.dwell !== '') opts.dwell = Number(body.dwell);
  // v1.8 自然停留开关（用户自选是否启用）
  if (body.natural != null) opts.natural = !!body.natural;
  if (body.naturalMin != null && Number(body.naturalMin) > 0) opts.naturalMin = Number(body.naturalMin);
  if (body.naturalMax != null && Number(body.naturalMax) > 0) opts.naturalMax = Number(body.naturalMax);

  busy = true;
  // 不 await：立刻把控制权交回界面，进度通过事件流推送
  driver.runBatch(opts)
    .catch(e => {
      driver.setState({running:false, phase:'idle', endedAt:Date.now()});
      log('运行异常：' + ((e && e.message) || e), 'error');
    })
    .finally(() => { busy = false; });
  return { ok: true };
}

async function actProgress() {
  if (!cfg.courseId) return {ok:false,error:'请先扫描并选择课程'};
  const driver = require('./driver');
  busy = true;
  try {
    if (await driver.showProgress()) return {ok:false,error:'进度读取失败，保留上次快照'};
  } catch (e) {
    driver.setState({phase:'idle'});
    log('读取进度失败：' + e.message, 'error');
    return {ok:false,error:e.message};
  }
  finally { busy = false; }
  return { ok: true };
}

async function actLogin() {
  const edge = require('./edge');
  const driver = require('./driver');
  busy = true;
  try {
    if (await edge.ensure()) await driver.ensureLogin();
    else log('浏览器未能启动');
  } catch (e) { log('登录失败：' + ((e && e.message) || e)); }
  finally { busy = false; }
  return { ok: true };
}

function actBank() {
  const bank = require('./bank');
  const st = bank.stats();
  log('答案库：' + bank.FILE());
  log('共 ' + st.total + ' 条（人工 ' + st.manual + ' / 采集 ' + st.auto + '）  更新于 ' + (st.updatedAt || '-'));
  log('其中独立人工库 ' + st.manualExt + ' 条，未标注课程 ' + st.legacy + ' 条，同一位置及题干的冲突组 ' + st.conflicts);
  log('按单元：' + Object.keys(st.byUnit).sort().map(k => 'U' + k + ' ' + st.byUnit[k]).join('  '));
  return { ok: true, stats: st };
}

function actReset() {
  for (const f of ['done.json', 'queue.json']) {
    try { fs.unlinkSync(dataFile(f)); } catch (e) { }
  }
  require('./driver').setState({items:[],tally:{},total:0,index:0,current:null,stopReason:''});
  log('已清空当前课程本地处理记录，下次开始会重新扫描全部条目');
  return { ok: true };
}

// ---------- v1.9 课程扫描 / 切换 ----------
async function actScanCourses() {
  const edge = require('./edge');
  const catalog = require('./catalog');
  busy = true;
  try {
    if (!(await edge.ensure())) return { ok: false, error: '浏览器未能启动' };
    const list = await catalog.scanCourses();
    if (!list.length) log('课程扫描：未在学生首页识别到课程链接（请确认已登录后重试）', 'warn');
    else log('课程扫描：共识别到 ' + list.length + ' 门课程');
    return { ok: true, courses: list };
  } catch (e) {
    log('课程扫描失败：' + ((e && e.message) || e), 'error');
    return { ok: false, error: (e && e.message) || String(e) };
  } finally { busy = false; }
}

function actUseCourse(body) {
  const cid = String(body.cid || '').trim();
  const classId = String(body.classId || '').trim();
  if (classId && !/^\d+$/.test(classId)) return {ok:false,error:'班级编号无效'};
  if (!/^\d+$/.test(cid)) return { ok: false, error: 'cid 无效' };
  const changed = cid !== String(cfg.courseId) || classId !== String(cfg.classId);
  const versions = {...cfg.courseVersions};
  if (cfg.courseId) versions[cfg.courseId + ':' + cfg.classId] = cfg.bookVersion || '';
  saveConfig({courseId:cid, classId, courseVersions:versions, bookVersion:versions[cid+':'+classId] || ''});
  if (changed) bus.clearLines();
  if (changed) require('./driver').setState({items:[],tally:{},unitsProgress:[],total:0,index:0,current:null,stopReason:''});
  log('已切换课程：cid=' + cid + '，classId=' + classId + (body.name ? '（' + body.name + '）' : '') + '，下次「开始」即对新课程生效');
  return { ok: true };
}

// ---------- v1.9 进度热力图数据：目录行 × 本地状态 ----------
function cachedRows() {
  let rows = [];
  try { rows = JSON.parse(fs.readFileSync(dataFile('status-rows.json'), 'utf8')); } catch {}
  return require('./progress-state').normalizeRows(rows).filter(r => r.courseId === String(cfg.courseId));
}
function cachedUnits() {
  return [...new Set(cachedRows().map(r=>r.unit))].sort((a,b)=>a-b);
}
function heatmapData() {
  const rows = cachedRows();
  const catalog = require('./catalog');
  const done = catalog.readDone();
  const units = {};
  for (const r of rows) {

    const u = units[r.unit] || (units[r.unit] = { unit: r.unit, cells: [] });
    const note = done[r.sco];
    let st = 'new';
    if (catalog.isDone(r)) st = 'done';
    else if (catalog.isLocked(r)) st = 'platform_blocked';
    else if (catalog.classify(r) === 'unknown') st = 'unverified';
    else if (note && note.status) st = note.status;
    u.cells.push({ id:r.sco, idx: u.cells.length+1, name:String(r.text || '').replace(/开始学习.*/, '').trim(),
      state:st, platform:catalog.classify(r), local:note?.localStatus || note?.status,
      acc:note?.acc, lastScore:note?.lastScore, lastScoreAt:note?.lastScoreAt,
      tries:note?.tries, at:note?.at, day:note?.day });
  }
  return Object.values(units).sort((a, b) => a.unit - b.unit);
}

function actExit() {
  log('界面请求退出程序');
  setTimeout(async () => {
    try { if (server) server.close(); } catch (e) { }
    try { for (const res of clients) res.end(); } catch (e) { }
    // v1.7：按配置决定退出时是否顺带关闭调试浏览器（保留登录态时可在 config.json 设 true 保持原样）
    if (cfg.closeBrowserOnExit) {
      try { const edge = require('./edge'); await edge.shutdown(); } catch (e) { }
    }
    process.exit(0);
  }, 250);
  return { ok: true };
}

// ---------- 路由 ----------
async function handle(req, res) {
  const url = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(HTML);
    return;
  }
  if (url === '/favicon.ico') { res.writeHead(204); res.end(); return; }

  if (req.method === 'GET' && url === '/api/instance') return json(res,{instance});
  if (req.method === 'GET' && url === '/api/state') return json(res, snapshot());

  // v1.9 进度热力图
  if (req.method === 'GET' && url === '/api/heatmap') {
    try { return json(res, {ok:true, units:heatmapData()}); }
    catch (e) { return json(res, {ok:false,error:e.message},500); }
  }

  if (req.method === 'GET' && url === '/api/logs') {
    let lines = [];
    try { lines = fs.readFileSync(logFile(), 'utf8').trim().split(/\r?\n/).slice(-400); } catch (e) { }
    return json(res, { file: logFile(), lines: lines });
  }

  if (req.method === 'GET' && url === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 1500\n\n');
    clients.add(res);
    // 先补一份当前状态，避免刚连上时空白
    const snap = snapshot();
    res.write('data: ' + JSON.stringify({ type: 'state', state: snap.state }) + '\n\n');
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (e) { } }, 15000);
    req.on('close', () => { clearInterval(ka); clients.delete(res); });
    return;
  }

  if (req.method === 'POST' && url.startsWith('/api/')) {
    const name = url.slice(5);
    const body = await readBody(req);
    try {
      if (name === 'start') {
        if (busy) return json(res, { ok: false, error: '有任务正在运行，请先终止或等待完成' }, 409);
        return json(res, await actStart(body));
      }
      if (name === 'stop') {
        const abort = require('./abort');
        abort.stop('界面终止');
        log('界面请求终止，正在收尾……');
        return json(res, { ok: true });
      }
      if (name === 'progress') {
        if (busy) return json(res, { ok: false, error: '有任务正在运行' }, 409);
        return json(res, await actProgress());
      }
      if (name === 'login') {
        if (busy) return json(res, { ok: false, error: '有任务正在运行' }, 409);
        return json(res, await actLogin());
      }
      if (name === 'bank') return json(res, actBank());
      if (name === 'reset') return json(res, busy ? {ok:false,error:'请等待任务结束'} : actReset());
      if (name === 'exit') return json(res, actExit());
      // v1.9 课程扫描 / 切换
      if (name === 'scan_courses') {
        if (busy) return json(res, { ok: false, error: '有任务正在运行' }, 409);
        return json(res, await actScanCourses());
      }
      if (name === 'use_course') {
        if (busy) return json(res, { ok: false, error: '有任务正在运行' }, 409);
        return json(res, actUseCourse(body));
      }
      return json(res, { ok: false, error: '未知操作 ' + name }, 404);
    } catch (e) {
      log('操作失败（' + name + '）：' + ((e && e.message) || e));
      return json(res, { ok: false, error: (e && e.message) || String(e) }, 500);
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
}

// ---------- 打开界面窗口（v2.0：独立数据目录 + 会话治理） ----------
// 实测结论（v2.0 排查）：WebView2 运行时 msedgewebview2.exe 必须由宿主程序嵌入才有窗口，
// 直接 --app 启动只会静默退出（进程存活但 hwnd=0），故窗口仍用 Edge 应用模式。
// 防残留的关键改为数据目录治理：独立 webview2-data（不再用 ui-profile），
// 首次生成即写入 Preferences：启动只开应用页、不恢复上次会话——残留标签页从根上杜绝。
function wv2DataDir() {
  const dir = path.join(require('./config').ROOT, 'webview2-data');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const def = path.join(dir, 'Default');
    fs.mkdirSync(def, { recursive: true });
    const pf = path.join(def, 'Preferences');
    if (!fs.existsSync(pf)) {
      // restore_on_startup=5：启动时开新标签页（应用页由 --app 指定，永不恢复旧标签）
      fs.writeFileSync(pf, JSON.stringify({
        session: { restore_on_startup: 5 },
        profile: { exit_type: 'Normal', exited_cleanly: true },
        browser: { has_seen_welcome_page: true }
      }));
    }
  } catch (e) { }
  return dir;
}

function openWindow(url) {
  const edge = require('./edge');
  const exe = edge.findBrowser();
  if (exe) {
    const args = [
      '--app=' + url,
      '--user-data-dir=' + wv2DataDir(),
      '--window-size=1220,840',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      '--disable-features=msEdgeSidebarV2'
    ];
    try {
      const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch (e) { }
  }
  // 兜底：系统默认浏览器
  try {
    const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return true;
  } catch (e) { }
  return false;
}

function listenOn(p) {
  return new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => { handle(req, res); });
    s.once('error', reject);
    s.listen(p, '127.0.0.1', () => resolve(s));
  });
}

// Reuse only a service belonging to this installation, even on a fallback port.
async function sameInstance(p) {
  try {
    const r = await fetch('http://127.0.0.1:' + p + '/api/instance', {signal:AbortSignal.timeout(700),redirect:'error'});
    return r.ok && (await r.json()).instance === instance;
  } catch { return false; }
}

async function start(opts) {
  opts = opts || {};
  const hint = dataFile('ui-port.json');
  let existing;
  try { existing = JSON.parse(fs.readFileSync(hint,'utf8')).port; } catch {}
  if (Number.isInteger(existing) && existing >= PREFERRED_PORT && existing < PREFERRED_PORT+PORT_TRIES && await sameInstance(existing)) {
    if (opts.open !== false) openWindow('http://127.0.0.1:' + existing + '/');
    return 0;
  }
  for (let i = 0; i < PORT_TRIES; i++) {
    const p = PREFERRED_PORT + i;
    try {
      server = await listenOn(p);
      port = p;
      break;
    } catch (e) {
      if (e && e.code === 'EADDRINUSE') {
        if (await sameInstance(p)) {
          log('检测到已有一个 AutoLearn 在运行，直接打开它的界面');
          if (opts.open !== false) openWindow('http://127.0.0.1:' + p + '/');
          return 0;
        }
        continue;
      }
      throw e;
    }
  }
  if (!server) {
    log('本地端口被占用，界面无法启动（可稍后再试或关闭占用端口的程序）');
    return 1;
  }

  fs.writeFileSync(hint, JSON.stringify({port}));
  const url = 'http://127.0.0.1:' + port + '/';
  log('=== 自动学习助手 v' + VERSION + ' 界面已启动 ===');
  log('界面地址：' + url);
  log('界面壳：Edge 应用窗口 + 治理数据目录 webview2-data（启动只开应用页，无会话残留）');
  log('日志文件：' + logFile());
  if (opts.open !== false) openWindow(url);

  process.on('SIGINT', () => { try { server.close(); } catch (e) { } process.exit(0); });
  return new Promise(() => { });   // 常驻
}

module.exports = { start, openWindow, hookEvents, snapshot };
