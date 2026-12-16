// 极简 CDP 客户端（基于 Node 内置 WebSocket / fetch）
const fs = require('fs');
const { cfg, profilePath } = require('./config');
const path = require('path');

const base = () => `http://127.0.0.1:${cfg.debugPort}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function list() {
  const r = await fetch(base() + '/json/list');
  return (await r.json()).filter(t => t.type === 'page');
}

async function newTab(url) {
  const r = await fetch(base() + '/json/new?' + encodeURIComponent(url), { method: 'PUT' });
  return await r.json();
}

async function closeTab(id) { try { await fetch(base() + '/json/close/' + id); } catch (e) { } }

// 目录标签必须属于当前课程。
function catalogMatch(url) {
  const expected = new URL(url);
  return { test(href) {
    try {
      const actual = new URL(href);
      return actual.origin === expected.origin &&
        actual.pathname.toLowerCase() === expected.pathname.toLowerCase() &&
        actual.searchParams.get('cid') === expected.searchParams.get('cid');
    } catch { return false; }
  } };
}

// 取一个可用标签页：已有匹配的直接用，否则把遗留的空白页导航过去，都没有才新建
async function ensureTab(match, url) {
  const tabs = await list();
  const hit = tabs.find(t => match.test(t.url));
  if (hit) return hit;
  const blank = tabs.find(t => /^about:blank/i.test(t.url));
  if (blank) {
    try {
      const c = await connect(blank.webSocketDebuggerUrl);
      await c.cmd('Page.navigate', { url: url }, 10000);
      c.close();
    } catch (e) { }
    await sleep(400);
    return (await list()).find(t => t.id === blank.id) || blank;
  }
  const nt = await newTab(url);
  await sleep(400);
  return nt;
}

// 清掉遗留的空白页与重复的目录页，避免浏览器窗口里堆一串 about:blank
async function tidy() {
  let closed = 0;
  try {
    const tabs = await list();
    let keptCatalog = false;
    for (const t of tabs) {
      if (/^about:blank/i.test(t.url)) { await closeTab(t.id); closed++; continue; }
      if (/course_info\.aspx/i.test(t.url) && !/sco=/i.test(t.url)) {
        if (keptCatalog) { await closeTab(t.id); closed++; }
        else keptCatalog = true;
      }
    }
  } catch (e) { }
  return closed;
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', ev => {
    const d = JSON.parse(ev.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.method) events.push(d);
  });
  const cmd = (method, params, timeoutMs) => new Promise(res => {
    const cid = ++id;
    const timer = setTimeout(() => { pending.delete(cid); res({ timeout: true }); }, timeoutMs || 8000);
    pending.set(cid, d => { clearTimeout(timer); res(d); });
    ws.send(JSON.stringify({ id: cid, method, params: params || {} }));
  });
  const val = r => (r && r.result && r.result.result) ? r.result.result.value : null;
  const js = async (expr, t) => val(await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, t || 15000));
  await cmd('Runtime.enable', {}, 2000);
  return { ws, cmd, js, val, events, close: () => { try { ws.close(); } catch (e) { } } };
}

async function probe() {
  try {
    const [port,id] = fs.readFileSync(path.join(profilePath(),'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !id?.startsWith('/devtools/browser/')) return false;
    const r = await fetch('http://127.0.0.1:' + port + '/json/version', {signal:AbortSignal.timeout(1500),redirect:'error'});
    if (!r.ok || new URL((await r.json()).webSocketDebuggerUrl).pathname !== id) return false;
    cfg.debugPort = Number(port);
    return true;
  } catch { return false; }
}

// v1.9 失败现场截图：对指定标签页截一张 PNG 存到指定路径；失败不抛错（截图只是辅助诊断）
async function screenshotPage(wsUrl, filePath) {
  try {
    const c = await connect(wsUrl);
    const r = await c.cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 8000);
    c.close();
    if (r && r.result && r.result.data) {
      fs.writeFileSync(filePath, Buffer.from(r.result.data, 'base64'));
      return true;
    }
  } catch (e) { }
  return false;
}

module.exports = { catalogMatch, base, list, newTab, closeTab, ensureTab, tidy, connect, probe, screenshotPage, sleep };
