// 单项处理：走平台官方入口打开题目 → 自动作答 → 提交并确认 → 等待提交回执并核对平台目录
const fs = require('fs');
const path = require('path');
const cdp = require('./cdp');
const abort = require('./abort');
const answerBank = require('./bank');
const { cfg, catalogUrl, dataFile, SHOTS } = require('./config');
const { log } = require('./logger');

const sleep = abort.sleep;
const confirmation = require('./confirmation');

async function runItem(opts) {
  const sco = opts.sco;
  const dwell = Number(opts.dwell || cfg.dwellSeconds);
  const settle = Number(opts.settle == null ? cfg.settleSeconds : opts.settle);
  const dry = !!opts.dry;
  const resub = !!opts.resubmit;
  // v1.8 自然停留模式（防查作答时间，用户自选）：音视频按原速 1x 播完，提交前随机停留
  const natural = opts.natural != null ? !!opts.natural : !!cfg.naturalMode;
  const rate = natural ? 1 : Number(opts.rate || cfg.playbackRate);
  const randDwell = () => {
    const lo = Math.max(1, Math.round(cfg.naturalMinSec || 15));
    const hi = Math.max(lo, Math.round(cfg.naturalMaxSec || lo));
    return Math.round(lo + Math.random() * (hi - lo));
  };
  // 作答模式：objective 只做客观题；both 连问答题一起做
  const mode = (opts.mode || cfg.answerMode) === 'objective' ? 'objective' : 'both';
  const CAT = catalogUrl();
  const BASE = cdp.base();
  // 题名形如 "U2 A. Communicate" —— 用于答案库按单元/小节定位
  const nameStr = String(opts.name || '');
  const nm = nameStr.match(/^U(\d+)\s*(.*)$/);
  const unit = nm ? Number(nm[1]) : null;
  const section = nm ? nm[2].trim() : '';

  const list = () => cdp.list();
  const out = s => log(s);

  // v1.9 失败现场截图：存到 logs/screenshots/<时间>-U<单元>-<标签>.png，失败不影响主流程
  const shot = async label => {
    try {
      fs.mkdirSync(SHOTS(), { recursive: true });
      const tabs = await list();
      const t = tabs.find(x => /sco=ITEM-/.test(x.url)) || tabs.find(x => /course_info\.aspx/i.test(x.url));
      if (!t) return;
      const ts = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '');
      const file = path.join(SHOTS(), ts + '-U' + (unit == null ? 'x' : unit) + '-' + label + '.png');
      const ok = await cdp.screenshotPage(t.webSocketDebuggerUrl, file);
      if (ok) out('SCREENSHOT ' + label + ' → ' + path.basename(file));
    } catch (e) { }
  };

  // 1) 目录页点击该行（走官方启动路径，才会正确上报）
  const loader = require('./catalog-load');
  const catTab = await cdp.ensureTab(cdp.catalogMatch(CAT), CAT);
  const catalogSession = await cdp.connect(catTab.webSocketDebuggerUrl);
  let launch;
  try {
    launch = await loader.load({ c: catalogSession, url: CAT, sco, sleep, log: out });
  } finally { catalogSession.close(); }
  if (!launch.launched) {
    out('LAUNCH_FAIL ' + launch.reason);
    await shot('launch_fail');
    return { status: 'launch_fail', reason: launch.reason };
  }
  if (launch.uncertain) out('入口点击无回执，核对目标页，不重复点击');
  const tab = await loader.destination({ list, id: catTab.id, url: CAT, sco, sleep });
  if (!tab) {
    out('SCO_LOAD_FAIL 未检测到匹配的题目页面');
    await shot('load_fail');
    return { status: 'load_fail' };
  }
  await sleep(3500);
  const c = await cdp.connect(tab.webSocketDebuggerUrl);
  let FRAME = `const f=document.querySelector('iframe[name=contentFrame]');const d=f?f.contentDocument:document;`;
  const js = c.js;

  const netLog = [];
  if (opts.net) {
    await c.cmd('Network.enable', {}, 3000);
    c.ws.addEventListener('message', ev => {
      const d = JSON.parse(ev.data);
      if (d.method === 'Network.requestWillBeSent') {
        const u = d.params.request.url;
        if (/\.(png|jpg|jpeg|gif|css|js|woff2?|svg|ico|mp3|mp4|html)(\?|$)/i.test(u)) return;
        if (/google-analytics|googletagmanager/i.test(u)) return;
        netLog.push('REQ ' + d.params.request.method + ' ' + u.slice(0, 130));
      }
    });
  }

  // 轮询读取页面信息：内容帧渲染慢时多等几轮，避免误判「无题目」
  // v1.7：补充 et-blank 计数、页面内自定义标签清单、嵌套 iframe 探测
  const INFO_EXPR = `(()=>{${FRAME}
    const read=doc=>{
      const t=doc.body.innerText.replace(/\\s+/g,' ');
      const am=t.match(/正确率[：:]\\s*([0-9.]+)%/);
      return {title:(doc.querySelector('h2,h1')||{}).textContent||'',acc:am?parseFloat(am[1]):null,
        hasSubmit:[...doc.querySelectorAll('button')].some(x=>x.textContent.trim()==='Submit'&&x.offsetParent!==null),
        hasReset:[...doc.querySelectorAll('button')].some(x=>x.textContent.trim()==='Reset'&&x.offsetParent!==null),
        areas:doc.querySelectorAll('textarea.blank').length,ch:doc.querySelectorAll('et-choice').length,
        tof:doc.querySelectorAll('et-tof').length,bl:doc.querySelectorAll('span.blank').length,
        eb:doc.querySelectorAll('et-blank').length,mt:doc.querySelectorAll('et-matching').length,
        sl:doc.querySelectorAll('et-select').length,tk:doc.querySelectorAll('et-talk').length,
        etTags:[...new Set([...doc.querySelectorAll('*')].map(e=>e.tagName).filter(t=>/^et-/i.test(t)))].join(',')};
    };
    let r=read(d);
    // 主帧没有识别出任何题型时，探测嵌套 iframe（个别课件把题目再包一层）
    if(!r.areas&&!r.ch&&!r.tof&&!r.bl&&!r.eb&&!r.mt&&!r.sl){
      r.nf=d.querySelectorAll('iframe').length;
      for(const [nestedIndex,nf] of [...d.querySelectorAll('iframe')].slice(0,3).entries()){
        try{const nd=nf.contentDocument;if(nd&&nd.body){const s=read(nd);
          if(s.areas||s.ch||s.tof||s.bl||s.eb||s.mt||s.sl){r=Object.assign(s,{nested:true,nestedIndex,nestedSrc:String(nf.src||'').slice(-50)});break}}}catch(e){}
      }
    }
    return JSON.stringify(r)})()`;
  let info = {};
  // 最多约 35 秒；题面元素一旦识别到就提前结束。
  // 若一直只有标题、无任何题型元素，再补 3 次慢轮询确认稳定后才下「无题目」结论。
  let stableZero = 0;
  for (let i = 0; i < 14; i++) {
    if (i) await sleep(2500);
    try { info = JSON.parse(await js(INFO_EXPR, 15000) || '{}'); } catch (e) { info = {}; }
    const empty = !info.areas && !info.ch && !info.tof && !info.bl && !info.eb && !info.mt && !info.sl && info.acc === null && !info.hasSubmit && !info.hasReset;
    const loaded = info.err !== 'no-body' && !empty;
    if (loaded) break;
    if (info.err !== 'no-body' && info.title) {
      stableZero++;
      out('INFO_WAIT 第' + (i + 1) + '次只读到标题，未见题型元素' + (info.etTags ? '（et标签:' + info.etTags + '）' : ''));
      if (stableZero >= 4) { out('INFO_STABLE_ZERO 连续 4 次无题型元素，按无题目页处理'); break; }
    } else {
      out('INFO_WAIT 第' + (i + 1) + '次读取内容为空，继续等待…');
    }
  }
  if (info.nested && Number.isInteger(info.nestedIndex) && (info.eb || info.areas)) {
    FRAME = `const outer=document.querySelector('iframe[name=contentFrame]');const host=outer?outer.contentDocument:document;const f=host.querySelectorAll('iframe')[${info.nestedIndex}];const d=f.contentDocument;`;
  }
  out('INFO ' + JSON.stringify(info));

  const navigate = async () => {
    const r = await c.cmd('Page.navigate', { url: CAT }, 8000);
    return !!(r && r.result && !r.result.errorText);
  };
  const backToCat = async () => {
    try { await navigate(); await sleep(2000); } finally { c.close(); }
  };
  const verifySuccess = async (status, locked = true, score = null) => {
    try {
      const result = await confirmation.verify({
        navigate, sleep, status, locked, score,
        read: () => js(confirmation.iconExpression(CAT, sco), 3000)
      });
      out('PLATFORM_RESULT ' + result.status);
      return result;
    } finally { c.close(); }
  };

  if (info.err) { out('SKIP:no-body'); await shot('no_body'); await backToCat(); return { status: 'no_body' }; }

  const mixed = require('./mixed-forms');
  const scored = !!(info.ch || info.tof || info.bl || info.eb || info.mt || info.sl);
  const areaMode = mixed.policy(mode, info.areas);
  const answered = info.acc !== null && info.acc > 0;
  const suspiciousSubmit = !scored && !info.areas && (info.hasSubmit || info.hasReset);
  const suspiciousEt = !scored && !info.areas && !!(info.etTags || '').trim() && info.acc === null;
  const incompleteArea = async () => {
    out('AREA_INCOMPLETE 问答框内容或数量发生变化，未提交');
    await backToCat();
    return { status: 'incomplete' };
  };
  if (areaMode === 'invalid') return incompleteArea();
  if (areaMode === 'skip') {
    out('SKIP:objective-only 问答框 ' + info.areas + ' 个，整页跳过');
    await backToCat();
    return { status: 'subjective_skip', areas: info.areas };
  }
  if (areaMode === 'fill' && !info.hasSubmit && !resub && (answered || info.hasReset)) {
    return verifySuccess('locked', true, info.acc);
  }

  let expectedAreas = [];
  const readAreas = () => js(`(()=>{${FRAME}return [...d.querySelectorAll('textarea.blank')].map(t=>t.value)})()`, 5000);
  const fillAreas = async () => {
    const rows = await js(`(()=>{${FRAME}
      const clean=s=>String(s||'').replace(/\\s+/g,' ').trim();
      const qs=(clean(d.body.innerText).match(/[^.?!]{6,240}\\?/g)||[]).map(clean);
      return [...d.querySelectorAll('textarea.blank')].map((t,i)=>{
        let el=t,key='';
        for(let k=0;k<6&&el;k++,el=el.parentElement){
          if(el.querySelectorAll('textarea.blank').length>1 ||
             el.querySelector('et-choice,et-blank,et-select,et-tof,et-matching,span.blank')) break;
          const kk=el.querySelector('.key');
          if(kk){key=clean(kk.textContent);break}
        }
        const blk=t.closest('li,tr,p,div');let before='';
        if(blk){
          const cp=blk.cloneNode(true);
          cp.querySelectorAll('.key,textarea,et-choice,et-blank,et-select,et-tof,et-matching,span.blank').forEach(x=>x.remove());
          before=clean(cp.textContent).slice(0,300)
        }
        return {i:i+1,key,before,q:${scored ? "''" : "qs[i]||''"},cur:t.value};
      });
    })()`, 8000);
    const plan = mixed.prepare(rows, info.areas, r => {
      if (expectedAreas.length) return {ans: expectedAreas[r.i - 1]};
      const prompt = r.before && (scored || r.before.length > 12) ? r.before : r.q;
      const hit = answerBank.lookup({ prompt, unit, section, idx: r.i });
      if (hit?.match === 'conflict') {
        out('答案库冲突：问答框 ' + r.i + ' 有多个不同答案，需人工核对');
        return {ans:null};
      }
      return {ans: (hit && hit.answer) || answerBank.deriveAnswer(r.key)};
    });
    if (plan.status === 'changed') return incompleteArea();
    if (plan.status === 'missing') {
      const file = dataFile('pending.json');
      let pend;
      try {
        pend = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : [];
        if (!Array.isArray(pend)) throw new Error('invalid pending list');
      } catch {
        out('待补清单无法读取，保留原文件，未提交');
        return incompleteArea();
      }
      for (const m of plan.missing) {
        if (pend.some(x => x && x.sco === sco && x.idx === m.i)) continue;
        pend.push({ sco, name: nameStr, unit, section, idx:m.i, prompt:m.before || m.q, modelKey:m.key,
          at:new Date().toISOString().slice(0,19).replace('T',' ') });
      }
      fs.writeFileSync(file, JSON.stringify(pend,null,1));
      out('NEED_ANSWER 缺 ' + plan.missing.length + ' 个答案，已记入待补清单，未提交');
      await backToCat();
      return {status:'need_answer', missing:plan.missing.length};
    }
    if (!expectedAreas.length) expectedAreas = plan.expected;
    if (!mixed.matches(expectedAreas, plan.expected)) return incompleteArea();
    for (const entry of plan.writes) {
      const ok = await js(`(()=>{${FRAME}
        const fields=[...d.querySelectorAll('textarea.blank')];
        const t=fields[${entry.i-1}];
        if(fields.length!==${info.areas} || !t || t.readOnly || t.matches(':disabled'))return false;
        if(t.value.trim())return true;
        t.focus();
        if(!t.isConnected || d.activeElement!==t || t.value.trim())return false;
        const w=d.defaultView;
        Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(entry.text)});
        t.dispatchEvent(new w.Event('input',{bubbles:true}));
        t.dispatchEvent(new w.Event('change',{bubbles:true}));
        t.blur();
        return true;
      })()`,5000);
      if (!ok) return incompleteArea();
      await sleep(200);
    }
    return null;
  };

  if (areaMode === 'fill') {
    out('QUIZ_AREA n=' + info.areas + (scored ? '（混合题）' : '（问答题）'));
    const stop = await fillAreas();
    if (stop) return stop;
  }

  if (!scored && areaMode === 'none') {
    if (/et-talk/i.test(info.etTags || '')) {
      // 口语跟读组件（录音题）：程序无法代做，归类为需人工，不再重试
      out('SPEAKING 页面包含口语录音组件（et-talk），无法自动作答，需人工朗读');
      await sleep(1200);
      await backToCat();
      return { status: 'writing' };
    }
    if (suspiciousSubmit || suspiciousEt) {
      // 有 Submit（或页面里有一堆 et-* 自定义元素）却识别不出题型：
      // 结构特殊或尚未渲染完，记入重试队列而不是「无题目」
      out('UNKNOWN_STRUCTURE 探测=' + JSON.stringify({ etTags: info.etTags || '', eb: info.eb || 0, hasSubmit: !!info.hasSubmit, nested: info.nested || false, nf: info.nf || 0 }));
      if (info.nf) out('提示：内容帧里还有 ' + info.nf + ' 个嵌套 iframe，题型可能在其内部，已记录待适配');
      await shot('unknown_structure');
      await sleep(1500);
      await backToCat();
      return { status: 'unknown_structure' };
    }
    // 真正的「无题目」页：纯视频/纯文本。有媒体就播放并等它结束，否则短停留
    const pd = Math.min(dwell, cfg.passiveDwellSeconds || 8);
    const media = JSON.parse(await js(`(async()=>{${FRAME}const ms=[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3);const out=[];for(const m of ms){m.muted=true;try{m.playbackRate=${rate}}catch(e){}try{await m.play();out.push({dur:Math.round(m.duration)})}catch(e){out.push({err:e.name})}}return JSON.stringify(out)})()`, 20000) || '[]');
    const maxDur = Math.max(0, ...media.filter(p => p.dur).map(p => p.dur));
    if (maxDur > 0) {
      // 自然模式：媒体按原速播完，等待上限放宽到真实时长；快进模式保持原来的 2 分钟上限
      const cap = natural ? Math.ceil(maxDur / rate * 1000) + 90000 : 120000;
      out('PASSIVE_MEDIA 播放 ' + media.length + ' 个媒体（总时长 ' + maxDur + 's，' + (natural ? '原速' : '倍速 ' + rate + 'x') + '）');
      const deadline = Date.now() + Math.min(Math.ceil(maxDur / rate * 1000) + 30000, cap);
      while (Date.now() < deadline) {
        await sleep(1500);
        const st = JSON.parse(await js(`(()=>{${FRAME}const ms=[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3);return JSON.stringify({n:ms.length,allDone:ms.every(m=>m.ended||m.currentTime>=m.duration-1)})})()`, 8000) || '{}');
        if (!st.n || st.allDone) { out('MEDIA_DONE'); break; }
        await js(`(()=>{${FRAME}[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3).forEach(m=>{try{m.playbackRate=${rate}}catch(e){};if(m.paused)m.play().catch(()=>{})})})()`, 8000);
      }
    } else {
      out('PASSIVE dwell=' + pd + ' (areas=' + info.areas + ')');
      await sleep(pd * 1000);
    }
    if (natural) {
      const rd = randDwell();
      out('NATURAL_DWELL 无题目页随机停留 ' + rd + 's（区间 ' + cfg.naturalMinSec + '~' + cfg.naturalMaxSec + 's）');
      await sleep(rd * 1000);
    }
    out('DONE passive');
    return verifySuccess('passive');
  }
  if (answered && !info.hasSubmit && !resub) {
    out('SKIP:locked acc=' + info.acc + ' -> 已锁定，' + settle + 's 后继续');
    await sleep(settle * 1000);
    return verifySuccess('locked', true, info.acc);
  }
  if (answered && info.hasSubmit) out('RESUME:saved acc=' + info.acc + ' but Submit still available -> re-fill and submit');

  // ---- 自动播放音视频 ----
  await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: 800, y: 120, button: 'left', clickCount: 1 }, 2000);
  await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 800, y: 120, button: 'left', clickCount: 1 }, 2000);
  await sleep(200);
  const played = JSON.parse(await js(`(async()=>{${FRAME}const ms=[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3);const out=[];for(const m of ms){m.muted=true;try{m.playbackRate=${rate}}catch(e){}try{await m.play();out.push({dur:Math.round(m.duration)})}catch(e){out.push({err:e.name})}}return JSON.stringify(out)})()`, 20000) || '[]');
  const maxDur = Math.max(0, ...played.filter(p => p.dur).map(p => p.dur));
  out('PLAY ' + JSON.stringify(played));
  if (maxDur > 0) {
    // 自然模式：按真实时长等待（媒体原速播完）；快进模式保持 2 分钟上限
    const cap = natural ? Math.ceil(maxDur / rate * 1000) + 90000 : 120000;
    out('MEDIA_WAIT 等待 ' + Math.ceil(maxDur / rate) + 's（' + (natural ? '自然停留：原速播完' : '倍速 ' + rate + 'x') + '）');
    const deadline = Date.now() + Math.min(Math.ceil(maxDur / rate * 1000) + 30000, cap);
    while (Date.now() < deadline) {
      await sleep(1500);
      const st = JSON.parse(await js(`(()=>{${FRAME}const ms=[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3);return JSON.stringify({n:ms.length,allDone:ms.every(m=>m.ended||m.currentTime>=m.duration-1),list:ms.map(m=>Math.round(m.currentTime))})})()`, 8000) || '{}');
      if (!st.n || st.allDone) { out('MEDIA ' + JSON.stringify(st.list || [])); break; }
      await js(`(()=>{${FRAME}[...d.querySelectorAll('audio,video')].filter(m=>m.duration>3).forEach(m=>{try{m.playbackRate=${rate}}catch(e){};if(m.paused)m.play().catch(()=>{})})})()`, 8000);
    }
  }

  let pool = [];
  // 点 Key 显示答案，并读取每个空的正确答案
  await js(`(()=>{${FRAME}const kb=[...d.querySelectorAll('button')].find(b=>/^Key$/i.test(b.textContent.trim()));if(kb)kb.click();})()`, 8000);
  await sleep(800);
  const blanks = require('./blank-input');
  const BLANK_FRAME = FRAME + blanks.fields;
  const bmeta = await js(blanks.inspect(FRAME), 8000) || [];
  const expectedCount = Math.max(info.eb || 0, info.bl || 0, bmeta.length);
  const written = new Map();
  const typeBlank = async (index, text) => {
    const result = await blanks.fill({ frame: FRAME, js, sleep, index, text });
    if (result === 'verified' || result === 'mismatch') written.set(index, blanks.normalize(text));
    out('BLANK ' + (index + 1) + ' ' + result);
    return result;
  };
  // 答案文字浮在空上会挡住点击，读到 key 后禁用它
  await js(`(()=>{${FRAME}let s=d.getElementById('wb-hide-keys');if(!s){s=d.createElement('style');s.id='wb-hide-keys';s.textContent='et-blank .key{pointer-events:none !important;opacity:0.15 !important;}';d.head.appendChild(s)}})()`, 8000);

  // ---- v1.7 配对题（et-matching）：平台把答案写在 key 属性里，格式 "a-b,..."（a/b 为 1 起始的左/右列序号）----
  // 左右两列是 svg 圆点：cx<100 为左列，否则右列；点击左点再点右点即画出一条连线
  let matchedAny = false;
  const mrows = JSON.parse(await js(`(()=>{${FRAME}return JSON.stringify([...d.querySelectorAll('et-matching')].map((m,mi)=>({mi:mi,key:m.getAttribute('key')||''})))})()`, 12000) || '[]');
  if (mrows.length) out('MATCHING n=' + mrows.length + ' keys=' + JSON.stringify(mrows.map(m => m.key)));
  for (const mr of mrows) {
    if (!mr.key) { out('MATCHING ' + mr.mi + ' 无 key 属性，跳过'); continue; }
    const pairs = mr.key.split(',').map(s => s.trim().split('-').map(Number)).filter(p => p.length === 2 && p.every(n => n > 0));
    if (!pairs.length) { out('MATCHING ' + mr.mi + ' key 无法解析：' + mr.key); continue; }
    for (const [a, b] of pairs) {
      const rc = JSON.parse(await js(`(()=>{${FRAME}const m=[...d.querySelectorAll('et-matching')][${mr.mi}];if(!m)return 'null';
        const svg=m.querySelector('svg');if(!svg)return 'null';
        const cs=[...svg.querySelectorAll('g.circles circle')].filter(x=>x.getAttribute('cx')!==null&&x.getAttribute('cy')!==null);
        if(!cs.length)return 'null';
        const A=cs.filter(x=>parseFloat(x.getAttribute('cx'))<100),B=cs.filter(x=>parseFloat(x.getAttribute('cx'))>=100);
        const ca=A[${a - 1}],cb=B[${b - 1}];if(!ca||!cb)return 'null';
        const r=svg.getBoundingClientRect();const fr=f.getBoundingClientRect();
        return JSON.stringify({p1:{x:r.left+fr.left+parseFloat(ca.getAttribute('cx')),y:r.top+fr.top+parseFloat(ca.getAttribute('cy'))},p2:{x:r.left+fr.left+parseFloat(cb.getAttribute('cx')),y:r.top+fr.top+parseFloat(cb.getAttribute('cy'))}})})()`, 8000) || 'null');
      if (!rc) { out('MATCHING ' + mr.mi + ' pair ' + a + '-' + b + ' 找不到圆点'); continue; }
      await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.p1.x, y: rc.p1.y, button: 'left', clickCount: 1 }, 2000);
      await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.p1.x, y: rc.p1.y, button: 'left', clickCount: 1 }, 2000);
      await sleep(450);
      await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.p2.x, y: rc.p2.y, button: 'left', clickCount: 1 }, 2000);
      await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.p2.x, y: rc.p2.y, button: 'left', clickCount: 1 }, 2000);
      await sleep(550);
      out('MATCHING ' + mr.mi + ' pair ' + a + '-' + b + ' clicked');
    }
    const lines = await js(`(()=>{${FRAME}const m=[...d.querySelectorAll('et-matching')][${mr.mi}];if(!m)return -1;const g=m.querySelector('svg g.answers');if(!g)return -1;return [...g.querySelectorAll('line')].filter(l=>l.getAttribute('x1')).length})()`, 8000);
    out('MATCHING ' + mr.mi + ' 已画连线 ' + lines + ' / ' + pairs.length);
    if (lines >= pairs.length) matchedAny = true;
  }

  // ---- v1.7 下拉选择题（et-select）：原生 <select>，带 key 类的 option 即正确项，直接设值并触发 change ----
  const selRows = JSON.parse(await js(`(()=>{${FRAME}return JSON.stringify([...d.querySelectorAll('et-select select')].map((s,si)=>{const o=[...s.options].find(x=>x.classList.contains('key'));return {si:si,key:o?(o.value||''):'',keyIdx:o?o.index:-1,sel:s.selectedIndex,cur:s.value||''}}))})()`, 12000) || '[]');
  if (selRows.length) out('SELECT n=' + selRows.length);
  for (const sr of selRows) {
    if (sr.keyIdx < 0) { out('SELECT ' + sr.si + ' 无 key option，跳过'); continue; }
    if (sr.sel === sr.keyIdx) { out('SELECT ' + sr.si + ' already'); continue; }
    // v2.1：按 index 选中而不是只按 value（有的选项 value 为空，旧写法设不进去）
    const ok = await js(`(()=>{${FRAME}const s=[...d.querySelectorAll('et-select select')][${sr.si}];if(!s)return 'no';const o=s.options[${sr.keyIdx}];if(!o)return 'nokey';s.selectedIndex=o.index;try{s.value=o.value}catch(e){}s.dispatchEvent(new Event('change',{bubbles:true}));s.dispatchEvent(new Event('input',{bubbles:true}));return s.selectedIndex===o.index?'yes':'no'})()`, 8000);
    out('SELECT ' + sr.si + ' -> ' + JSON.stringify(sr.key) + ' ' + ok);
  }

  // ---- 隐藏词库模式：<et-options><li>，顺序为「先点空，再点词」----
  const bank = JSON.parse(await js(`(()=>{${FRAME}return JSON.stringify([...d.querySelectorAll('et-options li')].map((l,i)=>({txt:l.textContent.trim(),i:i})))})()`, 12000) || '[]');
  if (bank.length) {
    out('BANK n=' + bank.length);
    const nb = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    for (let i = 1; i <= bmeta.length; i++) {
      const key = bmeta[i - 1].key;
      let curv = bmeta[i - 1].cur;
      if (curv || !key) continue;
      if (bmeta[i - 1].editable) {
        await typeBlank(i - 1, key);
        continue;
      }
      const cand = bank.filter(b => b.txt);
      const hit = cand.find(b => nb(b.txt) === nb(key)) || cand.find(b => nb(b.txt).includes(nb(key)) || nb(key).includes(nb(b.txt)));
      if (!hit) { out('BANK ' + i + ' NO_MATCH ' + JSON.stringify(key)); continue; }
        const idx = hit.i;
        for (let a = 0; a < 4; a++) {
          // 收起可能残留的选项面板
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await sleep(120);
          // 点空槽中心打开选项面板
          const rc = JSON.parse(await js(`(()=>{${BLANK_FRAME}const b=slots.map(s=>s.ui)[${i - 1}];if(!b)return 'null';b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();const fr=f?f.getBoundingClientRect():{left:0,top:0};return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
          if (!rc) break;
          await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2500);
          await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2500);
          await sleep(450);
          // 立即在可见选项面板里点匹配项；面板结构特殊时退回 et-options li 直点
          const pk = await js(`(()=>{${FRAME}const pn=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!pn)return 'nopicker';const t=${JSON.stringify(String(key).toLowerCase())};const o=[...pn.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim().toLowerCase()===t);if(!o)return 'nooption';o.click();return 'ok'})()`, 8000);
          if (pk !== 'ok') {
            const orc = JSON.parse(await js(`(()=>{${FRAME}const pn=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!pn)return 'null';const t=${JSON.stringify(String(key).toLowerCase())};const o=[...pn.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim().toLowerCase()===t);if(!o)return 'null';const r=o.getBoundingClientRect();const fr=f.getBoundingClientRect();return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
            if (orc) {
              await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
              await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
            } else {
              await js(`(()=>{${FRAME}const li=[...d.querySelectorAll('et-options li')][${idx}];if(li)li.click()})()`, 8000);
            }
          }
          await sleep(400);
          curv = await js(`(()=>{${BLANK_FRAME}return slots[${i - 1}]?.value() || ''})()`, 8000);
          if (curv && nb(curv) === nb(key)) break;
        }
      out('BANK ' + i + ' ' + JSON.stringify(curv) + ' ' + (curv && nb(curv) === nb(key) ? 'OK' : 'MISMATCH'));
    }
  }

  if (!bank.length) {
    // 选择题（两种 DOM：<li> 列表 或 行内 span[ng-click]）
    // v2.1 tick 题适配：平台有些选择题不在 li 上挂 .key，而是把答案写在 p.key /
    // et-direction 的文本里，或藏在选项的 title/aria-label/子元素上。旧版只认 li.key，
    // 认不出就返回 manual（永久跳过）。这里做多级兜底：类名 → 属性/子元素 → 答案文本匹配。
    const cplan = JSON.parse(await js(`(()=>{${FRAME}
      const clean=s=>String(s||'').replace(/\\s+/g,' ').trim();
      const norm=s=>clean(s).toLowerCase();
      const words=s=>norm(s).split(/[^a-z0-9%]+/).filter(w=>w.length>1);
      const overlap=(a,b)=>{const A=words(a),B=words(b);if(!A.length||!B.length)return 0;let h=0;for(const w of A)if(B.includes(w))h++;return h/Math.max(A.length,B.length)};
      const keyTexts=[...d.querySelectorAll('p.key,et-direction .key,et-stem .key,et-choice .key')].map(k=>clean(k.textContent)).filter(Boolean);
      return JSON.stringify([...d.querySelectorAll('et-choice')].map((el,ci)=>{
        const lis=[...el.querySelectorAll('li')];const sp=[...el.querySelectorAll('.wrapper span[ng-click]')];const use=lis.length?lis:sp;
        const max=parseInt(el.getAttribute('max')||'1',10)||1;
        let keyIdx=use.map((l,i)=>{
          const cls=l.getAttribute('class')||'';
          return (/key|correct|right/i.test(cls)||l.querySelector('.key')||
            /key|correct|right/i.test(l.getAttribute('title')||'')||
            /key|correct|right/i.test(l.getAttribute('aria-label')||''))?i:-1;
        }).filter(i=>i>=0);
        let via='class';
        if(!keyIdx.length&&keyTexts.length){
          const cand=use.map((l,i)=>{const t=norm(l.textContent);let s=0;
            for(const k of keyTexts){const kk=norm(k);if(!t||!kk)continue;
              s=Math.max(s,t===kk?1:(t.includes(kk)||kk.includes(t)?0.9:overlap(t,kk)));}
            return {i:i,s:s};});
          cand.sort((a,b)=>b.s-a.s);
          keyIdx=cand.filter(c=>c.s>=0.55).slice(0,max).map(c=>c.i).sort((a,b)=>a-b);
          if(keyIdx.length)via='keytxt';
        }
        return {ci:ci,max:String(max),n:use.length,keyIdx:keyIdx,via:via};
      }))
    })()`, 12000) || '[]');
    out('CHOICES ' + JSON.stringify(cplan).slice(0, 500));
    for (const cp of cplan) {
    if (!cp.keyIdx.length) continue;
      await js(`(()=>{${FRAME}const el=[...d.querySelectorAll('et-choice')][${cp.ci}];const lis=[...el.querySelectorAll('li')];const use=lis.length?lis:[...el.querySelectorAll('.wrapper span[ng-click]')];const keys=${JSON.stringify(cp.keyIdx)};use.forEach((l,i)=>{const k=keys.includes(i),ch=l.classList.contains('chosen');if(k&&!ch)l.click();else if(!k&&ch)l.click()})})()`, 12000);
      await sleep(140);
    }
    // 判断题
    const tplan = JSON.parse(await js(`(()=>{${FRAME}return JSON.stringify([...d.querySelectorAll('et-tof')].map((el,ti)=>{const sp=[...el.querySelectorAll('.controls span')];return {ti:ti,keyIdx:sp.map((s,i)=>s.classList.contains('key')?i:-1).filter(i=>i>=0)}}))})()`, 12000) || '[]');
    if (cplan.length && cplan.every(cp => !cp.keyIdx.length) && !bmeta.length && !tplan.length && !matchedAny && !selRows.length) {
      out('MANUAL:no key in DOM (tick-style)');
      await shot('manual'); await backToCat();
      return { status: 'manual' };
    }
    out('TOF ' + JSON.stringify(tplan).slice(0, 400));
    for (const tp of tplan) {
      if (!tp.keyIdx.length) continue;
      await js(`(()=>{${FRAME}const el=[...d.querySelectorAll('et-tof')][${tp.ti}];const sp=[...el.querySelectorAll('.controls span')];const ki=${tp.keyIdx[0]};sp.forEach((s,i)=>{const k=i===ki,ch=s.classList.contains('chosen');if(k&&!ch)s.click();else if(!k&&ch)s.click()})})()`, 12000);
      await sleep(140);
    }

    // 收集可选词池
    const needPicker = bmeta.filter(m => !m.editable && !m.cur);
    pool = [];
    for (const m of needPicker) {
      const rect = JSON.parse(await js(`(()=>{${BLANK_FRAME}const bl=slots.map(s=>s.ui)[${m.i - 1}];if(!bl)return 'null';bl.scrollIntoView({block:'center'});const r=bl.getBoundingClientRect();const fr=f?f.getBoundingClientRect():{left:0,top:0};return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
      if (!rect) continue;
      await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, 2000);
      await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, 2000);
      await sleep(450);
      const opts = JSON.parse(await js(`(()=>{${FRAME}const p=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!p)return '[]';const lv=[...p.querySelectorAll('*')].filter(e=>e.children.length===0&&e.textContent.trim());const out=[];for(const e of lv){const t=e.textContent.trim();if(!out.includes(t))out.push(t)}return JSON.stringify(out)})()`, 8000) || '[]');
      opts.forEach(o => { if (!pool.includes(o)) pool.push(o); });
      await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
      await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
      await sleep(200);
    }
    out('POOL ' + JSON.stringify(pool).slice(0, 400));

    const norm = s => s.toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
    const skel = w => w.replace(/[^a-z0-9%]/g, '').replace(/[aeiou]/g, '');
    const tokf = (a, b) => { if (a === b) return 1; if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return 0.92; if (a.length >= 3 && b.length >= 3 && skel(a) === skel(b)) return 0.95; return 0; };
    const sc = (key, opt) => {
      const ka = norm(key).split(' ').filter(Boolean), oa = norm(opt).split(' ').filter(Boolean);
      if (!ka.length || !oa.length) return 0;
      if (norm(key) === norm(opt)) return 1;
      let hit = 0;
      for (const k of ka) { let b = 0; for (const o of oa) b = Math.max(b, tokf(k, o)); if (b > 0) hit += b; }
      const cov = hit / ka.length;
      const len = Math.min(1, 2 * Math.min(norm(key).length, norm(opt).length) / Math.max(norm(key).length, norm(opt).length));
      return cov * 0.85 + len * 0.15;
    };
    const plan = []; const used = new Set();
    for (const m of bmeta) {
      if (m.cur) { plan.push({ i: m.i, key: m.key, mode: 'keep', cur: m.cur }); continue; }
      if (m.editable) { plan.push({ i: m.i, key: m.key, mode: 'type' }); continue; }
      let best = { opt: null, s: 0 };
      for (const o of pool) { if (used.has(o)) continue; const s = sc(m.key, o); if (s > best.s) best = { opt: o, s }; }
      plan.push({ i: m.i, key: m.key, mode: 'pick', opt: best.opt, s: +best.s.toFixed(2) });
      if (best.opt) used.add(best.opt);
    }
    const leftovers = pool.filter(o => !used.has(o));
    const weakSlots = plan.filter(p => p.mode === 'pick' && (!p.opt || p.s < 0.6));
    if (leftovers.length && leftovers.length === weakSlots.length) {
      for (const w of weakSlots) {
        let best = { opt: null, s: 0 };
        for (const o of leftovers) { const s = sc(w.key, o); if (s > best.s) best = { opt: o, s }; }
        if (best.opt) { w.opt = best.opt; w.s = +best.s.toFixed(2); leftovers.splice(leftovers.indexOf(best.opt), 1); }
      }
    }
    if (plan.length) out('PLAN ' + JSON.stringify(plan).slice(0, 700));
    if (!pool.length) {
      let n = 0;
      plan.forEach(p => { if (p.mode === 'pick') { p.mode = 'type'; n++; } });
      if (n) out('TYPE_FALLBACK n=' + n + ' (no picker on page)');
    }
    const bad = plan.filter(p => p.mode === 'pick' && (!p.opt || p.s < 0.45));
    if (bad.length) { out('MAP_FAIL ' + JSON.stringify(bad).slice(0, 400)); await shot('map_fail'); await backToCat(); return { status: 'map_fail' }; }
    if (dry) { out('DRY_OK'); await backToCat(); return { status: 'dry' }; }

    for (const p of plan) {
      if (p.mode === 'keep') { out('FILL ' + p.i + ' kept ' + JSON.stringify(p.cur)); continue; }
      if (p.mode === 'type') {
        await typeBlank(p.i - 1, p.key);
      } else {
        const curv = await js(`(()=>{${BLANK_FRAME}return slots[${p.i - 1}]?.value() || ''})()`, 8000);
        if (curv && curv.toLowerCase() === String(p.opt).toLowerCase()) { out('FILL ' + p.i + ' already'); continue; }
        const rect = JSON.parse(await js(`(()=>{${BLANK_FRAME}const b=slots.map(s=>s.ui)[${p.i - 1}];if(!b)return 'null';b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();const fr=f?f.getBoundingClientRect():{left:0,top:0};return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
        if (!rect) continue;
        await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
        await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
        await sleep(180);
        await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, 2000);
        await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, 2000);
        await sleep(450);
        let now = '';
        for (let attempt = 0; attempt < 3; attempt++) {
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await sleep(180);
          if (attempt > 0) {
            const rc = JSON.parse(await js(`(()=>{${BLANK_FRAME}const b=slots.map(s=>s.ui)[${p.i - 1}];if(!b)return 'null';b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();const fr=f?f.getBoundingClientRect():{left:0,top:0};return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
            if (rc) {
              await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2000);
              await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2000);
              await sleep(600);
            }
          }
          await js(`(()=>{${FRAME}const pn=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!pn)return 'nopicker';const t=${JSON.stringify(String(p.opt).toLowerCase())};const o=[...pn.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim().toLowerCase()===t);if(!o)return 'nooption';o.click();return 'ok'})()`, 8000);
          await sleep(350);
          now = await js(`(()=>{${BLANK_FRAME}return slots[${p.i - 1}]?.value() || ''})()`, 8000);
          if (now && now.toLowerCase() === String(p.opt).toLowerCase()) break;
          const orc = JSON.parse(await js(`(()=>{${FRAME}const pn=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!pn)return 'null';const t=${JSON.stringify(String(p.opt).toLowerCase())};const o=[...pn.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim().toLowerCase()===t);if(!o)return 'null';const r=o.getBoundingClientRect();const fr=f.getBoundingClientRect();return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
          if (orc) {
            await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
            await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
            await sleep(350);
            now = await js(`(()=>{${BLANK_FRAME}return slots[${p.i - 1}]?.value() || ''})()`, 8000);
            if (now && now.toLowerCase() === String(p.opt).toLowerCase()) break;
          }
          await typeBlank(p.i - 1, p.opt);
          now = await js(`(()=>{${BLANK_FRAME}return slots[${p.i - 1}]?.value() || ''})()`, 8000);
          if (now) break;
        }
        await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
        await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
        const okFill = now && now.toLowerCase() === String(p.opt).toLowerCase() ? 'OK' : 'MISMATCH';
        out('FILL ' + p.i + ' ' + JSON.stringify(p.opt) + ' => ' + JSON.stringify(now) + ' ' + okFill);
      }
    }
  }

  // ---- 补漏 + 校验（v1.7 改为最多两轮）：第一轮没填满的空，稍候再补一遍再决定是否放弃 ----
  let st = {}; let incomplete = 0;
  for (let round = 1; round <= 2; round++) {
    const emptyIdx = JSON.parse(await js(`(()=>{${BLANK_FRAME}const out=[];slots.forEach((s,i)=>{if(!s.editable&&!s.value())out.push(i)});return JSON.stringify(out)})()`, 8000) || '[]');
    if (emptyIdx.length && pool.length) {
      const vals = JSON.parse(await js(`(()=>{${BLANK_FRAME}return JSON.stringify(slots.map(s=>s.value()))})()`, 8000) || '[]');
      const free = pool.filter(o => !vals.some(v => v && v.toLowerCase() === o.toLowerCase()));
      out('REPAIR need=' + emptyIdx.length + ' free=' + free.length + ' ' + JSON.stringify(free).slice(0, 200));
      for (const i0 of emptyIdx) {
        if (!free.length) break;
        const opt = free.shift();
        for (let a = 0; a < 2; a++) {
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await c.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 2000);
          await sleep(150);
          const rc = JSON.parse(await js(`(()=>{${BLANK_FRAME}const b=slots.map(s=>s.ui)[${i0}];if(!b)return 'null';b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();const fr=f?f.getBoundingClientRect():{left:0,top:0};return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
          if (!rc) break;
          await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2000);
          await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.x, y: rc.y, button: 'left', clickCount: 1 }, 2000);
          await sleep(550);
          const orc = JSON.parse(await js(`(()=>{${FRAME}const pn=[...d.querySelectorAll('.optionsPicker')].find(e=>e.offsetParent!==null);if(!pn)return 'null';const t=${JSON.stringify(String(opt).toLowerCase())};const o=[...pn.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim().toLowerCase()===t);if(!o)return 'null';const r=o.getBoundingClientRect();const fr=f.getBoundingClientRect();return JSON.stringify({x:r.left+fr.left+r.width/2,y:r.top+fr.top+r.height/2})})()`, 8000) || 'null');
          if (!orc) continue;
          await c.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
          await c.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: orc.x, y: orc.y, button: 'left', clickCount: 1 }, 2000);
          await sleep(350);
          const nv = await js(`(()=>{${BLANK_FRAME}return slots[${i0}]?.value() || ''})()`, 8000);
          out('REPAIR ' + (i0 + 1) + ' ' + JSON.stringify(opt) + ' => ' + JSON.stringify(nv));
          if (nv) break;
        }
      }
    }
    // 仅重试仍可编辑且为空的同一控件
    const current = await js(blanks.inspect(FRAME), 8000);
    if (current && current.length === bmeta.length) {
      for (const field of current) {
        const saved = bmeta[field.i - 1];
        if (!field.cur && field.editable && saved.key && field.key === saved.key) {
          await typeBlank(field.i - 1, saved.key);
        }
      }
    }
    st = JSON.parse(await js(`(()=>{${BLANK_FRAME}return JSON.stringify({empty:slots.filter(s=>!s.value()).length+Math.max(0,${expectedCount}-slots.length),noPick:[...d.querySelectorAll('et-choice')].filter(c=>!c.querySelector('.chosen')).length,tofNoPick:[...d.querySelectorAll('et-tof')].filter(t=>![...t.querySelectorAll('.controls span')].some(s=>s.classList.contains('chosen'))).length,areas:[...d.querySelectorAll('textarea.blank')].filter(t=>!t.value.trim()).length,selNoPick:[...d.querySelectorAll('et-select select')].filter(s=>{const o=[...s.options].find(x=>x.classList.contains('key'));return o&&s.selectedIndex!==o.index}).length,mtMiss:[...d.querySelectorAll('et-matching')].reduce((n,m)=>{const k=(m.getAttribute('key')||'').split(',').filter(s=>s.trim());const g=m.querySelector('svg g.answers');const drawn=g?[...g.querySelectorAll('line')].filter(l=>l.getAttribute('x1')).length:0;return n+Math.max(0,k.length-drawn)},0)})})()`, 12000) || '{}');
    incomplete = (Number.isInteger(st.empty) ? st.empty : 1) + (st.noPick || 0) + (st.tofNoPick || 0) + (st.areas || 0) + (st.selNoPick || 0) + (st.mtMiss || 0);
    out('STATE ' + JSON.stringify(st) + ' incomplete=' + incomplete + (round > 1 ? ' (重试后)' : ''));
    if (incomplete === 0) break;
    if (round === 1) {
      out('REFILL 第1轮未填满，等待后补填重试…');
      if ((st.areas || 0) > 0 && areaMode === 'fill') {
        const stop = await fillAreas();
        if (stop) return stop;
      }
      await sleep(1200);
    }
  }
  if (incomplete > 0) { out('ABORT:incomplete (not submitting)'); await shot('incomplete'); await backToCat(); return { status: 'incomplete' }; }
  const canSubmit = await js(`(()=>{${FRAME}return [...d.querySelectorAll('button')].some(x=>x.textContent.trim()==='Submit'&&x.offsetParent!==null)?'yes':'no'})()`, 8000);
  if (canSubmit !== 'yes') { out('NO_SUBMIT_BUTTON (locked) -> ' + settle + 's'); await sleep(settle * 1000); await backToCat(); return { status: 'no_submit' }; }
  // v1.8 自然停留：提交前在配置区间内随机停一段再 Submit（模拟真人作答时间）
  if (natural) {
    const rd = randDwell();
    out('NATURAL_DWELL 随机停留 ' + rd + 's（区间 ' + cfg.naturalMinSec + '~' + cfg.naturalMaxSec + 's）后再提交');
    await sleep(rd * 1000);
  } else if (cfg.humanize) {
    // v1.9 节律随机化：不开自然停留时也加一小段随机停顿（默认 2~8s），作答节奏不至于整齐划一
    const lo = Math.max(0, Math.round(cfg.answerDelayMinSec));
    const hi = Math.max(lo, Math.round(cfg.answerDelayMaxSec));
    const rd = lo + Math.round(Math.random() * (hi - lo));
    if (rd > 0) {
      out('HUMANIZE 提交前随机停顿 ' + rd + 's（区间 ' + lo + '~' + hi + 's）');
      await sleep(rd * 1000);
    }
  }
  // The page can replace an editor during the pre-submit delay.
  if (expectedCount) {
    const latest = await js(blanks.inspect(FRAME), 5000);
    const invalid = !Array.isArray(latest) || latest.length !== expectedCount ||
      latest.some((slot, i) => !slot.cur || (written.has(i) && slot.cur !== written.get(i)));
    if (invalid) {
      out('ABORT:blank changed before submit');
      await shot('incomplete');
      await backToCat();
      return { status: 'incomplete' };
    }
  }
  if (!mixed.matches(expectedAreas, await readAreas())) return incompleteArea();
  out('SUBMITTING');

  let dialogHit = 0;
  c.ws.addEventListener('message', ev => {
    const d = JSON.parse(ev.data);
    if (d.method === 'Page.javascriptDialogOpening') {
      dialogHit++;
      out('DIALOG_OPEN type=' + d.params.type + ' msg=' + String(d.params.message).slice(0, 40));
      c.cmd('Page.handleJavaScriptDialog', { accept: true }, 3000);
    }
  });
  await c.cmd('Page.enable', {}, 3000);
  await js(`(()=>{${FRAME}const b=[...d.querySelectorAll('button')].find(x=>x.textContent.trim()==='Submit'&&x.offsetParent!==null);if(b){b.scrollIntoView({block:'center'});b.click()}})()`, 8000);
  await sleep(1200);
  out('SUBMIT dialogHit=' + dialogHit);

  // 迟到的确认框可能出现在旧版的 20 秒超时之后。等待期间不再次点击。
  try {
    const lock = await confirmation.waitLock(async () => {
      return js(`(()=>{${FRAME}
        if (!d || !d.body) return null;
        const names = [...d.querySelectorAll('button')].filter(b => b.offsetParent !== null).map(b => b.textContent.trim());
        const text = d.body.innerText || '';
        return {sub:names.includes('Submit'), res:names.includes('Reset'), done:/已提交|^Submitted$/im.test(text)};
      })()`, 3000);
    }, sleep);
    out('RESET_DETECTED=' + lock.ok + ' 用时 ' + Math.round(lock.ms / 1000) + 's');
    if (netLog.length) out('NET_AT_SUBMIT ' + JSON.stringify(netLog));
    if (settle > 0) await sleep(settle * 1000);
    let score = null;
    if (lock.ok) {
      score = await js(`(()=>{${FRAME}const m=d.body.innerText.match(/正确率[：:]\\s*([0-9]+(?:\\.[0-9]+)?)%/);return m?Number(m[1]):null})()`, 3000);
    }
    return verifySuccess('submitted', lock.ok, score);
  } catch (e) { c.close(); throw e; }
}

module.exports = { runItem };
