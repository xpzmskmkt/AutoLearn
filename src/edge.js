// 浏览器定位与启动：优先 Edge，其次 Chrome；使用独立 profile 目录以保留调试能力
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { cfg, profilePath, catalogUrl } = require('./config');
const { probe, tidy, sleep } = require('./cdp');
const { log } = require('./logger');

function candidates() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const la = process.env['LOCALAPPDATA'] || '';
  const list = [];
  if (cfg.browserPath) list.push(cfg.browserPath);
  list.push(
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    la ? path.join(la, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    la ? path.join(la, 'Google', 'Chrome', 'Application', 'chrome.exe') : ''
  );
  return list.filter(Boolean);
}

function findBrowser() {
  for (const p of candidates()) { if (fs.existsSync(p)) return p; }
  return '';
}

async function ensure() {
  if (await probe()) {
    const n = await tidy();
    if (n) log('清理了 ' + n + ' 个多余标签页');
    log('浏览器已在调试端口上运行，直接复用');
    return true;
  }
  const exe = findBrowser();
  if (!exe) { log('未找到 Edge / Chrome，请安装浏览器或在 config.json 填写 browserPath'); return false; }
  const profile = profilePath();
  fs.mkdirSync(profile, { recursive: true });
  // 启动页直接用课程目录：既省一次跳转，也不会在窗口里留下 about:blank 标签
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeSidebarV2',
    '--start-maximized',
    catalogUrl()
  ];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.unref();
  log('已启动浏览器：' + exe);
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    if (await probe()) {
      log('调试端口就绪（' + (i + 1) + 's）');
      const n = await tidy();
      if (n) log('清理了 ' + n + ' 个多余标签页');
      return true;
    }
  }
  log('调试端口未就绪，启动失败');
  return false;
}

// v1.7：优雅关闭调试浏览器（通过 CDP Browser.close，只关我们启动的那个实例，不影响用户自己的浏览器）
async function shutdown() {
  try {
    if (!(await probe())) return false;
    const r = await fetch(`http://127.0.0.1:${cfg.debugPort}/json/version`);
    const v = await r.json();
    if (!v || !v.webSocketDebuggerUrl) return false;
    const c = await require('./cdp').connect(v.webSocketDebuggerUrl);
    await c.cmd('Browser.close', {}, 5000);
    c.close();
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { ensure, findBrowser, candidates, shutdown };
