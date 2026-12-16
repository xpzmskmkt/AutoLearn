// 答案库：问答题（长句作答）的题干-答案存储、检索与合并
// 运行数据位于 data 目录，可编辑或用 --import 批量导入
const fs = require('fs');
const path = require('path');
const { dataFile, cfg } = require('./config');

const FILE = () => dataFile('answers.json');
// 独立人工库不自动写入。两个库统一按匹配精度排序。
const MANUAL_FILE = () => dataFile('answers-manual.json');

// ---------- 文本规范化 ----------
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9'\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// 题干里常带题号、指令句，去掉后更容易对上
function stripNoise(s) {
  return String(s || '')
    .replace(/^\s*(?:question|q)\s*\d+\s*[:.、)]?/i, '')
    .replace(/^\s*\d+\s*[.、)]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- 从平台 model key 派生可提交的答案 ----------
// "Answers will vary. (e.g. It represents women seeking the right to vote.)" -> "It represents ..."
function deriveAnswer(modelKey) {
  let k = String(modelKey || '').replace(/\s+/g, ' ').trim();
  if (!k) return '';
  k = k.replace(/^key\s*[:：]\s*/i, '').trim();

  const m = k.match(/\((?:\s*(?:e\.g\.|eg\.|for example|i\.e\.)\s*)?([^()]{3,})\)\s*\.?$/i);
  if (/^answers?\s+will\s+vary/i.test(k)) {
    if (m) return polish(m[1]);
    return '';
  }
  if (m && /^\((?:e\.g\.|for example)/i.test(k.slice(m.index))) {
    return polish(m[1]);
  }
  return polish(k.replace(/^answers?\s*[:：]\s*/i, ''));
}

function polish(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[-,;:.\s]+/, '').replace(/\s+([,.;!?])/g, '$1');
  if (!t) return '';
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?]$/.test(t)) t += '.';
  return t;
}

// ---------- 存取 ----------
function emptyBank() {
  return { version: 2, updatedAt: null, entries: [] };
}

function read(file, manual) {
  if (!fs.existsSync(file)) return emptyBank();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const bank = manual && Array.isArray(raw) ? { entries:raw } : raw;
    if (!Array.isArray(bank?.entries)) throw Error();
    for (const [i,e] of bank.entries.entries()) {
      if (!valid(e) || e.courseid != null || e.bookversion != null) throw Error('第 ' + (i+1) + ' 条字段无效');
    }
    return bank;
  } catch (e) {
    throw Error(path.basename(file) + ' 读取失败，' + (/^第 /.test(e.message) ? e.message : '请检查 JSON 格式与 entries 数组') + '，已保留原文件');
  }
}
function valid(e) {
  const positive = n => (typeof n === 'number' || typeof n === 'string') &&
    /^[1-9]\d*$/.test(String(n)) && Number.isSafeInteger(Number(n));
  return !!(e && typeof e.answer === 'string' && e.answer.trim() &&
    (e.prompt == null || typeof e.prompt === 'string') &&
    (e.section == null || typeof e.section === 'string') &&
    ['unit','idx'].every(k=> e[k] == null || e[k] === '' || positive(e[k])) &&
    ['courseId','bookVersion','courseid','bookversion'].every(k=> e[k] == null || ['string','number'].includes(typeof e[k])) &&
    (promptKey(e.prompt) || (!String(e.prompt || '').trim() && e.unit && norm(e.section) && e.idx)));
}
function load() { return read(FILE(), false); }
function loadManual() { return read(MANUAL_FILE(), true).entries; }

function save(bank) {
  bank.updatedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const f = FILE();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(bank, null, 1));
  fs.renameSync(tmp, f);
  return bank;
}

function scoped(e) {
  return { ...e, courseId:String(e.courseId || cfg.courseId || '').trim(),
    bookVersion:String(e.bookVersion ?? cfg.bookVersion ?? '').trim() };
}
function promptKey(p) {
  return norm(stripNoise(p));
}
function idOf(e) {
  return JSON.stringify([String(e.courseId || ''), String(e.bookVersion || ''), Number(e.unit)||0,
    norm(e.section), Number(e.idx)||0, promptKey(e.prompt)]);
}
function answerKey(e) { return e.answer.trim().replace(/\s+/g,' '); }

// Different answers for one identity remain visible until explicitly resolved.
function merge(b, input) {
  const entry = scoped(input);
  if (!valid(entry)) throw Error('答案条目字段无效，未写入');
  const id = idOf(entry);
  const same = b.entries.find(e => idOf(e) === id && answerKey(e) === answerKey(entry));
  if (same) return same;
  const added = { origin:'harvest', ...entry, at:new Date().toISOString() };
  b.entries.push(added);
  return added;
}
function upsert(entry) {
  const b = load();
  const result = merge(b,entry);
  save(b);
  return result;
}

function similarity(a,b) {
  const A = new Set(a.split(' ')), B = new Set(b.split(' '));
  if (Math.min(A.size,B.size) < 6) return 0;
  const guards = s => s.split(' ').filter(w=>/\d|^(?:no|not|never|except|least|most|without)$|n't$/.test(w)).join(' ');
  if (guards(a) !== guards(b)) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common/(A.size+B.size-common);
}

// Bind untagged legacy records to one course without rewriting the answer files.
function legacyAllowed(courseId) {
  if (!courseId || courseId !== String(cfg.courseId)) return false;
  const file = dataFile('legacy-bank-course.json');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify({courseId}), {flag:'wx'});
  }
  try {
    const scope = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!scope?.courseId) throw Error();
    return scope.courseId === courseId;
  } catch { throw Error('legacy-bank-course.json 读取失败，请检查旧库的课程绑定'); }
}
function lookup(query) {
  const q = scoped(query);
  const p = promptKey(q.prompt);
  const candidates = [];
  for (const [entries,manual] of [[loadManual(),true],[load().entries,false]]) {
    for (const e of entries) {
      const legacy = !e.courseId;
      if (!legacy && String(e.courseId) !== q.courseId) continue;
      if (String(e.bookVersion || '') !== q.bookVersion) continue;
      if (e.unit && Number(e.unit) !== Number(q.unit)) continue;
      if (e.section && norm(e.section) !== norm(q.section)) continue;
      if (e.idx && Number(e.idx) !== Number(q.idx)) continue;
      const samePlace = !!(e.unit && norm(e.section) && e.idx && q.idx);
      const ep = promptKey(e.prompt);
      if (legacy && (!samePlace || !p || p !== ep || !legacyAllowed(q.courseId))) continue;
      let rank = 0;
      if (p && p === ep) rank = 3;
      else if (!legacy && samePlace && p && ep && similarity(p,ep) >= 0.90) rank = 2;
      else if (!legacy && samePlace && !ep) rank = 1;
      if (rank) candidates.push({ e, rank, manual:manual || e.origin === 'manual' });
    }
  }
  if (!candidates.length) return null;
  const best = candidates.reduce((n,x)=>Math.max(n,x.rank),0);
  const top = candidates.filter(x=>x.rank===best);
  if (new Set(top.map(x=>answerKey(x.e))).size > 1) return { match:'conflict', answer:null };
  const pick = top.find(x=>x.manual) || top[0];
  return { ...pick.e, match:(pick.manual?'manual-':'') + ['','position','fuzzy','exact'][best] };
}

function stats() {
  const b = load();
  const byUnit = {};
  const external = loadManual();
  const groups = new Map();
  let manual = 0, auto = 0, legacy = 0;
  for (const e of b.entries.concat(external)) {
    byUnit[e.unit || '?'] = (byUnit[e.unit || '?'] || 0) + 1;
    if (!e.courseId) legacy++;
    if (e.origin === 'manual' || e.origin === 'import' || external.includes(e)) manual++; else auto++;
    const id = idOf(e);
    if (!groups.has(id)) groups.set(id,new Set());
    groups.get(id).add(answerKey(e));
  }
  const conflicts = [...groups.values()].filter(group=>group.size>1).length;
  return { total:manual+auto, manual, auto, conflicts, legacy, manualExt:external.length, byUnit, updatedAt:b.updatedAt };
}

function importList(list, origin) {
  const arr = Array.isArray(list) ? list : list?.entries;
  if (!Array.isArray(arr)) throw Error('导入格式错误，需要数组或 entries 数组');
  const b = load();
  loadManual(); // Validate both files before changing the writable one.
  const before = b.entries.length;
  for (const e of arr) {
    if (!e || typeof e !== 'object' || !valid({...e,prompt:e.prompt || e.question || ''}))
      throw Error('导入条目无效，未写入');
    merge(b, { prompt:e.prompt || e.question || '',answer:e.answer,unit:e.unit || null,
      section:e.section || '',idx:e.idx || null,origin:e.origin || origin || 'import',
      source:e.source || 'import',courseId:e.courseId || e.courseid,bookVersion:e.bookVersion || e.bookversion || undefined });
  }
  if (b.entries.length !== before) save(b);
  return b.entries.length-before;
}

module.exports = { load, save, upsert, lookup, stats, deriveAnswer, norm, importList, emptyBank, FILE, MANUAL_FILE, loadManual };
