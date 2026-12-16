// 运行目录与配置读取。打包后以 exe 所在目录为根；开发时以项目根为根。
const fs = require('fs');
const path = require('path');

function rootDir() {
  if (process.pkg) return path.dirname(process.execPath);
  return path.resolve(__dirname, '..');
}

const ROOT = rootDir();
const workspace = require('./workspace');
const instance = workspace.instanceId(ROOT);
const DATA = path.join(ROOT, 'data');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = path.join(ROOT, 'profile');

for (const d of [DATA, LOGS, PROFILE]) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) { } }

const VERSION = '2.2';

const DEFAULTS = {
  courseId: '',
  classId: '',
  bookVersion: '',
  units: [1, 2, 3, 4, 5],
  settleSeconds: 5,
  dwellSeconds: 40,
  // 无题目页（纯视频/纯文本）的最长停留秒数；页面里有音视频时会改为等媒体播完
  passiveDwellSeconds: 8,
  sessionMinutes: 30,
  debugPort: 0,
  browserPath: '',
  playbackRate: 16,
  profileDir: '',
  // 程序退出时是否关闭调试浏览器（关闭后窗口和登录态窗口一起退出；保留则下次免登录）
  closeBrowserOnExit: false,
  // 作答模式：objective = 只做客观题（选择/判断/填空），问答页整页跳过
  //           both      = 客观题 + 问答题（问答页按答案库/平台 key 作答）
  answerMode: 'both',
  // 自然停留模式（防查作答时间，用户自选）：开启后音视频按原速（1x）播完不快进，
  // 并且提交前在 [naturalMinSec, naturalMaxSec] 区间内随机停留一段时间再 Submit
  naturalMode: false,
  naturalMinSec: 15,
  naturalMaxSec: 240,
  // v1.9 节律随机化：提交前再随机停一小段（即使不开自然停留也生效），模拟真人作答节奏
  humanize: true,
  answerDelayMinSec: 2,
  answerDelayMaxSec: 8,
  // v1.9 停止条件：0 = 不限制
  maxItemsPerDay: 0,      // 单日最多处理题数
  stopAtPercent: 0,       // 平台进度达到该百分比后停止（按所选单元合计）
  // v1.9 日志保留天数（按天滚动，超期自动清理）
  logKeepDays: 14
};

function normMode(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  if (/^(objective|obj|object|客观|客观题|只客观|only)$/.test(s)) return 'objective';
  if (/^(both|all|full|主观|主客观|全部|都做|全做)$/.test(s)) return 'both';
  return null;
}

function load() {
  const p = path.join(ROOT, 'config.json');
  let cfg = {};
  try {
    // 记事本另存可能带 BOM，先去掉再解析，否则整份配置会被忽略
    const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
    cfg = JSON.parse(raw);
  } catch (e) { }
  const out = Object.assign({}, DEFAULTS, cfg);
  out.units = (Array.isArray(out.units) ? out.units : String(out.units).split(',')).map(Number).filter(n => n > 0);
  out.dwellSeconds = Math.max(10, Number(out.dwellSeconds) || 40);
  out.passiveDwellSeconds = Math.max(3, Number(out.passiveDwellSeconds) || 8);
  out.settleSeconds = Math.max(0, Number(out.settleSeconds == null ? 5 : out.settleSeconds));
  out.sessionMinutes = Math.max(1, Number(out.sessionMinutes) || 30);
  out.debugPort = 0;
  out.answerMode = normMode(out.answerMode) || 'both';
  out.closeBrowserOnExit = !!out.closeBrowserOnExit;
  // 自然停留：min 至少 5s；max 不小于 min
  out.naturalMode = !!out.naturalMode;
  out.naturalMinSec = Math.max(5, Number(out.naturalMinSec) || 15);
  out.naturalMaxSec = Math.max(out.naturalMinSec, Number(out.naturalMaxSec) || 240);
  // v1.9 节律与停止条件
  out.humanize = out.humanize !== false;   // 默认开
  out.answerDelayMinSec = Math.max(0, Number(out.answerDelayMinSec) || 0);
  out.answerDelayMaxSec = Math.max(out.answerDelayMinSec, Number(out.answerDelayMaxSec) || 0);
  if (out.answerDelayMaxSec === 0) { out.answerDelayMinSec = 2; out.answerDelayMaxSec = 8; }
  out.maxItemsPerDay = Math.max(0, Math.round(Number(out.maxItemsPerDay) || 0));
  out.stopAtPercent = Math.min(100, Math.max(0, Math.round(Number(out.stopAtPercent) || 0)));
  out.logKeepDays = Math.max(1, Math.round(Number(out.logKeepDays) || 14));
  return out;
}

const cfg = load();

// v1.9 失败截图目录：logs/screenshots
const SHOTS = () => path.join(LOGS, workspace.courseKey(cfg), 'screenshots');

// v1.9 把 courseId/classId 等运行期改动写回 config.json（换课程后下次启动仍生效）
function saveConfig(patch) {
  const p = path.join(ROOT, 'config.json');
  const o = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) : {};
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error('config.json 格式错误，保留原文件');
  Object.assign(o, patch || {});
  fs.writeFileSync(p + '.tmp', JSON.stringify(o, null, 2));
  fs.renameSync(p + '.tmp', p);
  Object.assign(cfg, patch || {});
}

module.exports = {
  instance, scope: () => workspace.courseKey(cfg), ROOT, DATA, LOGS, PROFILE, SHOTS, cfg, normMode, saveConfig, VERSION,
  catalogUrl: () => !cfg.courseId ? 'https://welearn.sflep.com/student/index.aspx' : `https://welearn.sflep.com/student/course_info.aspx?cid=${cfg.courseId}`,
  studyUrl: sco => `https://welearn.sflep.com/student/StudyCourse.aspx?cid=${cfg.courseId}&classid=${cfg.classId}&sco=${sco}`,
  loginUrl: () => `https://welearn.sflep.com/student/course_info.aspx?cid=${cfg.courseId}`,
  profilePath: () => cfg.profileDir || PROFILE,
  dataFile: name => workspace.dataPath(DATA, cfg, name)
};
