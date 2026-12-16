// 批次调度：确保浏览器与登录 → 刷新目录 → 生成队列 → 逐项处理（同进程，不派生子进程）
// 运行状态通过 bus 推给界面；界面/命令行都用同一套逻辑
const fs = require('fs');
const path = require('path');
const cdp = require('./cdp');
const abort = require('./abort');
const edge = require('./edge');
const catalog = require('./catalog');
const { runItem } = require('./item');
const { cfg, dataFile, catalogUrl, SHOTS, VERSION } = require('./config');
const { log, logFile } = require('./logger');
const bus = require('./bus');

const sleep = abort.sleep;
const { day, reconcile } = require('./progress-state');
const INTERACTIVE = !!process.stdin.isTTY;

// 单题结果 → 中文说明
const STATUS_TEXT = {
  platform_done: '平台已打勾',
  platform_blocked: '平台暂未开放',
  submitted: '已提交',
  passive: '仅学习（该页无题目）',
  not_recorded: '平台暂未打勾（成绩未确认）',
  unverified: '未能核实平台进度，请刷新目录',
  writing: '写作/口语题（需人工作答）',
  need_answer: '问答题缺答案',
  subjective_skip: '问答页（只做客观题时跳过）',
  locked: '平台显示已完成，跳过',
  manual: '需人工（题型无法自动作答）',
  incomplete: '未完成（有空未填，未提交）',
  map_fail: '未完成（答案未匹配到选项）',
  no_submit: '已填写但页面无提交按钮',
  unknown_structure: '未知题型结构（下一轮自动重试）',
  aborted: '已终止（该题未完成）',
  launch_fail: '打开失败（题目入口异常）',
  load_fail: '页面加载失败',
  no_body: '页面结构异常',
  error: '处理异常'
};

// 结果好坏：用于界面着色
const GOOD = new Set(['submitted', 'passive']);
const BAD = new Set(['error', 'launch_fail', 'load_fail', 'no_body', 'incomplete', 'map_fail', 'no_submit', 'unknown_structure', 'not_recorded', 'unverified']);

// ---------------- 运行状态 ----------------
const state = {
  running: false,
  phase: 'idle',        // idle | preparing | running | finishing
  mode: 'both',
  units: [],
  total: 0,
  index: 0,
  current: null,        // {name, sco, i}
  items: [],            // {i, name, status, text, acc, sec}
  tally: {},
  unitsProgress: [],    // {unit, done, total}
  startedAt: null,
  endedAt: null,
  stopReason: ''
};

function snapshot() {
  return {
    running: state.running,
    phase: state.phase,
    mode: state.mode,
    units: state.units.slice(),
    total: state.total,
    index: state.index,
    current: state.current,
    items: state.items.slice(),
    tally: Object.assign({}, state.tally),
    unitsProgress: state.unitsProgress.slice(),
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    stopReason: state.stopReason
  };
}
function setState(patch) {
  Object.assign(state, patch || {});
  try { bus.emit('state', snapshot()); } catch (e) { }
}
function getState() { return snapshot(); }

async function waitEnter(tip) {
  return new Promise(res => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(tip, () => { rl.close(); res(); });
  });
}

async function ensureLogin() {
  if (!cfg.courseId) { log('请登录后扫描并选择课程'); return false; }
  await catalog.ensureCatalogTab();
  if (await catalog.loggedIn()) { log('登录状态有效'); return true; }
  log('未检测到登录状态，请在弹出的浏览器窗口中完成登录');
  try { await cdp.newTab(catalogUrl()); } catch (e) { }
  // v1.7：不再一次性放弃——后台轮询 90 秒等登录，登录成功自动继续
  const pollMs = 5000, maxWait = 90000;
  const t0 = Date.now();
  while (Date.now() - t0 < maxWait) {
    await sleep(pollMs);
    if (abort.isStopped()) return false;
    if (await catalog.loggedIn()) {
      log('检测到登录成功（等待 ' + Math.round((Date.now() - t0) / 1000) + 's），继续任务');
      return true;
    }
    const left = Math.round((maxWait - (Date.now() - t0)) / 1000);
    if (left % 15 === 0) log('等待登录中…（剩余 ' + left + 's，登录后自动继续）');
  }
  log('等待登录超时。完成登录后重新点「开始」或「平台进度」即可');
  return false;
}

// 同一进程内处理一题：异常不会中断整批
async function runItemSafe(it, opts) {
  try {
    const r = await runItem({ sco: it.sco, name: it.name, dwell: opts.dwell, settle: opts.settle, mode: opts.mode });
    return r || { status: 'error' };
  } catch (e) {
    if (e && e.aborted) { log('   已终止当前题目'); return { status: 'aborted' }; }
    log('   异常：' + ((e && e.message) || e), 'error');
    // v1.9 异常现场截图，便于排查
    try {
      const tabs = await cdp.list();
      const t = tabs.find(x => /sco=ITEM-/.test(x.url));
      if (t) {
        fs.mkdirSync(SHOTS(), { recursive: true });
        const ts = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '');
        const um = String(it.name).match(/^U(\d+)/);
        const f = path.join(SHOTS(), ts + '-U' + (um ? um[1] : 'x') + '-exception.png');
        if (await cdp.screenshotPage(t.webSocketDebuggerUrl, f)) log('   异常截图：' + path.basename(f));
      }
    } catch (e2) { }
    try { await catalog.ensureCatalogTab(); } catch (e2) { }
    return { status: 'error', err: String((e && e.message) || e) };
  }
}

// ---------- v1.9 断线自愈 ----------
// 疑似浏览器/调试端口故障的错误特征（fetch failed = CDP HTTP 不通；Target closed = 标签页没了）
const HEALABLE = /fetch failed|ECONNREFUSED|socket hang up|EPIPE|WebSocket|Target closed|Session closed|Navigation error/i;
let healCount = 0;   // 本次批次内自动恢复次数（上限 3，防死循环）

// 心跳：每题开始前确认调试端口存活；失联则自动重启浏览器并继续
async function heartbeat() {
  if (await cdp.probe()) return true;
  log('心跳：调试端口失联（浏览器可能被关闭或崩溃），尝试自动恢复…', 'warn');
  try {
    if (!(await edge.ensure())) return false;
    await ensureLogin();
    return true;
  } catch (e) { return false; }
}

// 出错后判断是否浏览器故障：是则自动恢复并重试本题（最多恢复 3 次），业务性错误照常返回
async function runItemHeal(it, opts) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await runItemSafe(it, opts);
    if (r.status !== 'error') return r;
    const dead = !(await cdp.probe());
    if (!dead && !(r.err && HEALABLE.test(r.err))) return r;   // 题目本身的问题，不重启浏览器
    if (healCount >= 3) { log('   自动恢复已达上限（3 次），按原结果记录', 'warn'); return r; }
    healCount++;
    log('   判定为浏览器/调试端口故障，自动恢复（第 ' + healCount + '/3 次）后重试本题…', 'warn');
    try { await edge.ensure(); await ensureLogin(); } catch (e) { }
  }
  return { status: 'error' };
}

// ---------- v1.9 单日题量计数（达到上限自动停） ----------
function dayTally(now = Date.now()) {
  const file = dataFile('day-tally.json');
  if (!fs.existsSync(file)) return 0;
  const entry = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!entry || !Number.isSafeInteger(entry.count) || entry.count < 0) throw Error('每日计数文件无效');
  return entry.date === day(now) ? entry.count : 0;
}
function bumpDay(now) {
  const file = dataFile('day-tally.json');
  const count = dayTally(now) + 1;
  fs.writeFileSync(file + '.tmp', JSON.stringify({ date: day(now), count, zone:'Asia/Shanghai' }));
  fs.renameSync(file + '.tmp', file);
  return count;
}

function syncItems(rows) {
  const current = Object.fromEntries(state.items.map(item => [item.sco,item]));
  const latest = reconcile(rows, current, catalog.classify);
  const tally = {};
  const items = state.items.map(old => {
    const item = latest[old.sco];
    tally[item.status] = (tally[item.status] || 0) + 1;
    return { ...item, text:STATUS_TEXT[item.status] || item.status };
  });
  setState({items,tally});
}

// 终止后把还停着题目的标签页关掉，浏览器留在干净状态
async function closeItemTabs() {
  try {
    const tabs = await cdp.list();
    for (const t of tabs) {
      if (/sco=ITEM-/.test(t.url)) { try { await cdp.closeTab(t.id); } catch (e) { } }
    }
  } catch (e) { }
}

function pct(a, b) { return b ? Math.floor(a * 10000 / b) / 100 : 0; }

async function runBatch(opts) {
  if (!cfg.courseId) { log('请先扫描并选择课程', 'warn'); return 1; }
  opts = opts || {};
  const units = opts.units && opts.units.length ? opts.units : cfg.units;
  const dwell = opts.dwell || cfg.dwellSeconds;
  const settle = Number(opts.settle == null ? cfg.settleSeconds : opts.settle);
  const mode = (opts.mode || cfg.answerMode) === 'objective' ? 'objective' : 'both';
  const budget = (opts.minutes || cfg.sessionMinutes) * 60;
  // v1.8 自然停留模式：界面/命令行可临时覆盖 config 默认值
  if (opts.natural != null) cfg.naturalMode = !!opts.natural;
  if (opts.naturalMin != null && Number(opts.naturalMin) > 0) cfg.naturalMinSec = Math.max(5, Number(opts.naturalMin));
  if (opts.naturalMax != null && Number(opts.naturalMax) > 0) cfg.naturalMaxSec = Math.max(cfg.naturalMinSec, Number(opts.naturalMax));
  // v1.9 停止条件：单日题量上限 / 进度阈值（0 = 不限制）
  const maxItems = opts.maxItems != null ? Math.max(0, Math.round(Number(opts.maxItems) || 0)) : cfg.maxItemsPerDay;
  const stopPct = opts.stopAtPct != null ? Math.min(100, Math.max(0, Math.round(Number(opts.stopAtPct) || 0))) : cfg.stopAtPercent;
  let dayCount = dayTally();
  healCount = 0;
  const t0 = Date.now();
  abort.reset();

  setState({
    running: true, phase: 'preparing', mode: mode, units: units.slice(),
    total: 0, index: 0, current: null, items: [], tally: {},
    startedAt: t0, endedAt: null, stopReason: ''
  });

  log('=== 自动学习助手 v' + VERSION + ' 启动 ===');
  log('单元=' + units.join(',') + '  提交后停留=' + settle + 's  视频/阅读页停留=' + dwell + 's  本次上限=' + Math.round(budget / 60) + '分钟');
  log('作答模式=' + (mode === 'objective' ? '只做客观题（问答页整页跳过）' : '主客观都做（问答页用答案库/平台答案作答）'));
  log('自然停留=' + (cfg.naturalMode
    ? '开（音视频原速播完不快进，提交前随机停留 ' + cfg.naturalMinSec + '~' + cfg.naturalMaxSec + 's）'
    : '关（音视频 ' + cfg.playbackRate + 'x 快进，提交前不额外停留）'));
  const limitNotes = [];
  if (maxItems) limitNotes.push('单日上限 ' + maxItems + ' 项（今日已处理 ' + dayCount + ' 项）');
  if (stopPct) limitNotes.push('所选单元进度达 ' + stopPct + '% 即停');
  if (limitNotes.length) log('停止条件：' + limitNotes.join('，'));
  if (INTERACTIVE) log('提示：运行中在本窗口按 q（或 Esc、Ctrl+C）可随时终止，进度会保存');

  if (!(await edge.ensure())) {
    log('浏览器未能就绪，已退出');
    setState({ running: false, phase: 'idle', endedAt: Date.now() });
    return 1;
  }
  let rows;
  try {
    if (!(await ensureLogin())) {
      setState({ running: false, phase: 'idle', endedAt: Date.now() });
      return 1;
    }
    rows = await catalog.dumpRows(sleep);
  } catch (e) {
    setState({ running: false, phase: 'idle', endedAt: Date.now() });
    if (e.aborted) return 0;
    throw e;
  }
  if (!rows.length) {
    log('未读取到目录条目，请确认课程页已正常加载、且已登录');
    setState({ running: false, phase: 'idle', endedAt: Date.now() });
    return 1;
  }
  log('目录读取到 ' + rows.length + ' 条学习项');
  const prog = catalog.progress(rows, [...new Set(rows.map(r => r.unit))]);
  setState({ unitsProgress: prog });
  prog.forEach(p => log('  Unit ' + p.unit + '：' + p.done + ' / ' + p.total + '（' + pct(p.done, p.total) + '%）'));

  const done = catalog.readDone();
  const q = catalog.buildQueue(rows, units, done, mode);
  log('本次待处理 ' + q.items.length + ' 项');
  setState({ phase: 'running', total: q.items.length });

  const tally = {};
  let processed = 0;
  let stopReason = '';

  // 终止热键：q / Esc / Ctrl+C（仅交互窗口）；界面用 /api/stop
  const unhook = abort.hook(reason => {
    log('');
    log('>>> 收到终止请求（' + reason + '），正在收尾并保存进度……');
  });

  try {
    // v1.9 进度阈值：开跑前先看一眼平台进度，已达阈值就不动了
    const sumProg = a => a.reduce((s, p) => ({ done: s.done + p.done, total: s.total + p.total }), { done: 0, total: 0 });
    const curPct = () => { const s = sumProg(state.unitsProgress.filter(p => units.includes(p.unit))); return s.total ? s.done * 100 / s.total : 0; };
    if (stopPct && curPct() >= stopPct) {
      log('所选单元当前进度 ' + curPct() + '% 已达到阈值 ' + stopPct + '%，本次不处理任何题目');
    } else if (q.items.length) {
      for (let i = 0; i < q.items.length; i++) {
        if (abort.isStopped()) { stopReason = '已终止（' + abort.state.reason + '）'; break; }
        if ((Date.now() - t0) / 1000 > budget) { stopReason = '达到本次时长上限'; break; }
        dayCount = dayTally();
        if (maxItems && dayCount >= maxItems) { stopReason = '达到单日题量上限（' + maxItems + ' 项）'; break; }
        if (stopPct && curPct() >= stopPct) { stopReason = '达到进度阈值（' + stopPct + '%）'; break; }
        // v1.9 心跳：每题前确认浏览器存活，失联自动重启
        if (!(await heartbeat())) { stopReason = '浏览器无法恢复，已暂停'; log('浏览器未能恢复，本次批次中止（已完成的进度已保存）', 'error'); break; }
        const it = q.items[i];
        processed++;
        log('[' + processed + '/' + q.items.length + '] ' + it.name + '  ' + it.sco);
        setState({ index: processed, current: { name: it.name, sco: it.sco, i: processed } });
        const t1 = Date.now();
        const r = await runItemHeal(it, { dwell, settle, mode });
        if (r.status === 'aborted') {
          processed--;
          stopReason = '已终止（' + abort.state.reason + '）';
          log('   当前题目未完成，已放弃，不计入本次处理');
          setState({ index: state.items.length });
          break;
        }
        const txt = STATUS_TEXT[r.status] || String(r.status);
        const sec = Math.round((Date.now() - t1) / 1000);
        // v1.9 错误分级：失败类结果按 error 级别记录，界面红色高亮
        log('   结果：' + txt + (r.acc != null ? '，正确率 ' + r.acc + '%' : '') + '，用时 ' + sec + 's', BAD.has(r.status) ? 'error' : 'info');
        const finished = Date.now();
        catalog.markDone(it.sco, { status: r.status, acc: r.acc, name: it.name }, finished);
        tally[r.status] = (tally[r.status] || 0) + 1;
        dayCount = bumpDay(finished);
        // v1.9 进度阈值近似估算：完成类结果让进度 +1
        if (['submitted', 'passive', 'locked'].includes(r.status)) {
          const up = state.unitsProgress.map(p => (p.unit === it.unit || String(it.name).startsWith('U' + p.unit + ' ')) ? Object.assign({}, p, { done: Math.min(p.total, p.done + 1) }) : p);
          setState({ unitsProgress: up });
        }
        state.items.push({ sco: it.sco, unit: it.unit, i: processed, name: it.name, status: r.status, text: txt, acc: r.acc == null ? null : r.acc, sec: sec });
        setState({ tally: tally, items: state.items });
        const cur = catalog.readQueue();
        if (cur) { cur.cursor = i + 1; catalog.writeQueue(cur); }
        // v1.9 题间节奏抖动 0.6~2s，避免整齐划一
        await sleep(600 + Math.round(Math.random() * 1400));
      }
    }
  } catch (e) {
    // 终止时 sleep 会抛出 AbortError，这里当作正常收尾，不再向上冒
    if (!(e && e.aborted)) throw e;
    if (!stopReason) stopReason = '已终止（' + abort.state.reason + '）';
  } finally {
    unhook();
  }

  setState({ phase: 'finishing', current: null, stopReason: stopReason });
  if (abort.isStopped()) await closeItemTabs();
  log(abort.isStopped() ? '=== 已终止，本次处理结束 ===' : '=== 本次处理结束 ===');
  if (processed) {
    log('本轮原始处理结果，共 ' + processed + ' 项：' + Object.keys(tally).map(k => (STATUS_TEXT[k] || k) + ' ' + tally[k] + ' 项').join('，'));
    if (healCount) log('本次运行中自动恢复浏览器 ' + healCount + ' 次');
    if (maxItems) log('今日已累计处理 ' + dayTally() + ' 项' + (maxItems ? '（上限 ' + maxItems + '）' : ''));
  } else if (stopReason) {
    log('本次没有完成任何题目（已被终止）');
  } else {
    log('没有需要处理的项');
  }
  if (stopReason) log('停止原因：' + stopReason + '，剩余 ' + (q.items.length - processed) + ' 项下次继续');

  // 被手动终止时不再刷新目录（省得还要等页面加载），直接收尾
  if (abort.isStopped()) {
    log('进度已保存，下次运行会从剩下未打勾的项继续。');
    log('日志文件：' + logFile());
    log('=== 已终止，用时 ' + Math.round((Date.now() - t0) / 1000) + 's ===');
    setState({ running: false, phase: 'idle', endedAt: Date.now() });
    return 0;
  }

  // ---------- 收尾：以平台目录为准，报告仍未打勾的项 ----------
  const after = await catalog.dumpRows().catch(e => { log('刷新失败：' + e.message, 'error'); return null; });
  if (!after || !after.some(row => row.sco)) {
    log('目录刷新失败或为空，保留逐项核验结果，请稍后手动读取平台进度。', 'error');
    setState({ running: false, phase: 'idle', endedAt: Date.now() });
    return 0;
  }


  syncItems(after);
  if (processed) log('平台对账后：' + Object.entries(state.tally).map(([k,v]) => (STATUS_TEXT[k] || k) + ' ' + v + ' 项').join('，'));

  const allUnits = [...new Set(after.map(r => r.unit))].sort((a, b) => a - b);
  log('平台目录现状：');
  const prog2 = catalog.progress(after, allUnits);
  setState({ unitsProgress: prog2 });
  prog2.forEach(p => log('  Unit ' + p.unit + '：' + p.done + ' / ' + p.total + '（' + pct(p.done, p.total) + '%）'));

  const rest = after.filter(r => r.sco && catalog.classify(r) === 'open');
  const unknown = after.filter(r => r.sco && catalog.classify(r) === 'unknown').length;
  if (unknown) log('另有 ' + unknown + ' 项平台状态不明，未计作完成', 'warn');
  const doneNow = catalog.readDone();
  // v1.7：把轮末汇总推给界面（结构化），便于操作盘直接展示剩余项与建议
  try {
    bus.emit('summary', {
      units: prog2,
      rest: rest.map(r => {
        const note = doneNow[r.sco];
        return { name: 'U' + r.unit + ' ' + String(r.text).replace(/开始学习.*/, '').replace(/\s+/g, ' ').trim().slice(0, 40), status: note && note.status ? note.status : 'new' };
      })
    });
  } catch (e) { }
  if (rest.length) {
    log('仍未打勾 ' + rest.length + ' 项：');
    rest.forEach(r => {
      const note = doneNow[r.sco];
      const st = note && note.status ? '（' + (STATUS_TEXT[note.status] || note.status) + '）' : '（尚未尝试）';
      log('  · U' + r.unit + ' ' + String(r.text).replace(/开始学习.*/, '').replace(/\s+/g, ' ').trim().slice(0, 40) + ' ' + st);
    });
    const manual = rest.filter(r => doneNow[r.sco] && ['writing', 'need_answer', 'subjective_skip', 'manual', 'incomplete', 'map_fail', 'no_submit'].includes(doneNow[r.sco].status)).length;
    const skippedQ = rest.filter(r => doneNow[r.sco] && doneNow[r.sco].status === 'subjective_skip').length;
    if (manual) log('提示：上述 ' + manual + ' 项属于写作/口语/问答/特殊题型，程序按当前设置未代做，需要手工完成或切换到"主客观都做"再跑。');
    if (skippedQ) log('      其中 ' + skippedQ + ' 项是问答页被"只做客观题"模式跳过，若答案库已补全可改用"主客观都做"再跑一遍。');
  } else {
    log('当前没有已开放且明确未打勾的项目。');
  }
  log('日志文件：' + logFile());
  log('=== 结束，用时 ' + Math.round((Date.now() - t0) / 1000) + 's ===');
  setState({ running: false, phase: 'idle', endedAt: Date.now() });
  return 0;
}

// 只读扫描：各单元完成情况 + 未完成清单
async function showProgress() {
  if (!cfg.courseId) { log('请先扫描并选择课程', 'warn'); return 1; }
  setState({ phase: 'preparing' });
  if (!(await edge.ensure())) {
    log('浏览器未能就绪');
    setState({ phase: 'idle' });
    return 1;
  }
  await catalog.ensureCatalogTab();
  if (!(await catalog.loggedIn())) log('提示：当前未登录，进度可能为空');
  const rows = await catalog.dumpRows();
  if (!rows.length) {
    setState({ phase: 'idle' });
    return 1;
  }
  syncItems(rows);
  const units = [...new Set(rows.map(r => r.unit))].sort((a, b) => a - b);
  const prog = catalog.progress(rows, units);
  setState({ unitsProgress: prog, phase: 'idle' });
  prog.forEach(p => log('Unit ' + p.unit + '：' + p.done + ' / ' + p.total + '（' + pct(p.done, p.total) + '%）'));
  const rest = rows.filter(r => r.sco && catalog.classify(r) === 'open');
  const unknown = rows.filter(r => r.sco && catalog.classify(r) === 'unknown').length;
  if (unknown) log('平台状态不明 ' + unknown + ' 项', 'warn');
  log('已开放且未完成 ' + rest.length + ' 项：');
  rest.forEach(r => log('  U' + r.unit + '  ' + String(r.text).replace(/开始学习.*/, '').replace(/\s+/g, ' ').trim().slice(0, 46)));

  return 0;
}

module.exports = { runBatch, showProgress, ensureLogin, getState, snapshot, STATUS_TEXT, GOOD, BAD, setState };
