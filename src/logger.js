// 统一日志：控制台（如有）+ logs/run-<日期>.log + 界面事件流
// v1.9：日志带级别（info/warn/error）；启动时自动清理超过保留期的旧日志
const fs = require('fs');
const path = require('path');
const { LOGS, cfg, scope } = require('./config');
const bus = require('./bus');

function logFile() {
  const dir = path.join(LOGS,scope());
  fs.mkdirSync(dir,{recursive:true});
  const stamp = require('./progress-state').day().replace(/-/g,'');
  return path.join(dir,'run-' + stamp + '.log');
}

// 日志轮转：删除超过 logKeepDays 天的 run-*.log（只删自己的日志文件）
function rotate() {
  try {
    const keep = Math.max(1, Number(cfg.logKeepDays) || 14);
    const cutoff = Date.now() - keep * 24 * 3600 * 1000;
    const dir = path.dirname(logFile());
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^run-(\d{8})\.log$/);
      if (!m) continue;
      const d = new Date(m[1].slice(0, 4) + '-' + m[1].slice(4, 6) + '-' + m[1].slice(6, 8));
      if (d.getTime() < cutoff) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { } }
    }
  } catch (e) { }
}
rotate();

// 无控制台（GUI 版 exe 双击启动）时 stdout 无效：用 fstat 探测一次并缓存
let consoleOk = null;
function stdoutUsable() {
  if (consoleOk !== null) return consoleOk;
  try { fs.fstatSync(1); consoleOk = true; } catch (e) { consoleOk = false; }
  return consoleOk;
}
function toConsole(line) {
  if (!stdoutUsable()) return;
  try { process.stdout.write(line + '\n'); } catch (e) { consoleOk = false; }
}
// 万一句柄中途失效，别把异常抛到进程上
try { if (process.stdout && process.stdout.on) process.stdout.on('error', () => { consoleOk = false; }); } catch (e) { }

// level: 'info' | 'warn' | 'error'（界面按级别着色；文件里以 [级别] 前缀标注 warn/error）
function log(msg, level) {
  const lv = level === 'error' || level === 'warn' ? level : 'info';
  const tag = lv === 'info' ? '' : '[' + lv.toUpperCase() + '] ';
  const line = `[${new Date().toTimeString().slice(0, 8)}] ${tag}${msg}`;
  toConsole(line);
  try { fs.appendFileSync(logFile(), line + '\n'); } catch (e) { }
  try { bus.pushLine(line, lv); } catch (e) { }
}

module.exports = { log, logFile, rotate };
