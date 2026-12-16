const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { inspect, fill } = require('../src/blank-input')
async function run() {
  const browser = await chromium.launch({channel:'msedge',headless:true})
  try {
    const page = await browser.newPage({offline:true})
    await page.setContent('<iframe></iframe>')
    const frame = 'const d=document.querySelector("iframe").contentDocument;'
    await page.evaluate(()=>{
      const doc = document.querySelector('iframe').contentDocument
      doc.body.innerHTML = '<et-blank><span class="blank"><input></span><span class="key">sample</span></et-blank><et-blank><div contenteditable="true"></div></et-blank><et-blank><input readonly value="fixed"></et-blank><span class="blank" contenteditable="false"></span><et-blank><input value="existing"></et-blank>'
      window.events=0
      doc.addEventListener('input',()=>window.events++)
      const first = doc.querySelector('input')
      first.addEventListener('input',()=>{first.outerHTML='<input>'},{once:true})
    })
    const js = expr=>page.evaluate(expr)
    const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms))
    const type = (index,text)=>fill({frame,js,sleep,index,text})
    assert.deepEqual((await js(inspect(frame))).map(s=>s.editable),[true,true,false,false,true])
    assert.equal(await type(0,'one'),'verified')
    assert.equal(await type(1,'two'),'verified')
    assert.equal(await type(2,'no'),'kept')
    assert.equal(await type(3,'no'),'unavailable')
    assert.equal(await type(4,'no'),'kept')
    assert.deepEqual((await js(inspect(frame))).map(s=>s.cur),['one','two','fixed','','existing'])
    assert.equal(await page.evaluate(()=>window.events),3)
    await page.evaluate(()=>{
      const doc = document.querySelector('iframe').contentDocument
      doc.body.innerHTML='<et-blank><input></et-blank><et-blank><input></et-blank>'
      doc.querySelector('input').onfocus=e=>{e.target.value='saved'}
    })
    assert.equal(await type(0,'other'),'kept')
    assert.equal(await type(1,'wo\u200br\ufeffd'),'verified')
    assert.deepEqual((await js(inspect(frame))).map(s=>s.cur),['saved','word'])
    // Execute the application's entry and validation branches, stopping before submission.
    const source = require('node:fs').readFileSync(require.resolve('../src/item'), 'utf8')
    const block = source.slice(source.indexOf('  let pool = [];'),source.indexOf("  out('SUBMITTING');"))
    const exercise = async (bank, clear) => {
      await page.evaluate(bank=>{
        const d = document.querySelector('iframe').contentDocument
        d.body.innerHTML = '<et-blank><span class="blank"><input></span><span class="key">alpha</span></et-blank>' +
          '<et-blank><div contenteditable="true"></div><span class="key">beta</span></et-blank>' +
          (bank?'<et-options><li>alpha</li></et-options>':'') + '<button>Submit</button>'
      },bank)
      const context = {
        FRAME:frame, info:{bl:1,eb:2}, js, cfg:{}, dry:false, natural:true, areaMode:'none',
        expectedAreas:[], mixed:require('../src/mixed-forms'),
        readAreas:()=>js('(()=>{'+frame+'return [...d.querySelectorAll("textarea.blank")].map(t=>t.value)})()'),
        randDwell:()=>2, out(){}, shot:async()=>{}, backToCat:async()=>{},
        require:key=>{assert.equal(key,'./blank-input');return require('../src/blank-input')},
        sleep:async ms=>{
          if (clear && ms===2000) await page.evaluate(()=>{document.querySelector('iframe').contentDocument.querySelector('input').value=''})
          await sleep(5)
        }
      }
      return require('node:vm').runInNewContext('(async()=>{'+block+'return {status:"ready"}})()',context)
    }
    assert.equal((await exercise(true,false)).status,'ready')
    assert.deepEqual((await js(inspect(frame))).map(s=>s.cur),['alpha','beta'])
    assert.equal((await exercise(false,false)).status,'ready')
    assert.equal((await exercise(true,true)).status,'incomplete')
    console.log('Offline Edge iframe, re-render, editor, readonly and preservation OK')
  } finally { await browser.close() }
}
run().catch(e=>{ console.error(e); process.exitCode=1 })
