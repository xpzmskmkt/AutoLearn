// Synthetic pages only. Execute the actual form handlers up to the submit boundary.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = fs.readFileSync(require.resolve('../src/item'), 'utf8')
function section(start,end) {
  const a = source.indexOf(start), b = source.indexOf(end,a)
  assert.ok(a>=0 && b>a)
  return source.slice(a,b)
}
const handlers = section("  const mixed = require", "  if (!scored && areaMode") +
  section("  let pool = [];", "  out('SUBMITTING');")

async function run() {
  const browser = await chromium.launch({channel:'msedge',headless:true})
  try {
    const page = await browser.newPage({offline:true})
    await page.setContent('<iframe></iframe>')
    const frame = 'const d=document.querySelector("iframe").contentDocument;'
    async function exercise({ mode='both', missing=false, redraw=false, late=false, pure=false, locked=false }={}) {
      await page.evaluate(pure=>{
        const d=document.querySelector('iframe').contentDocument
        d.body.innerHTML=(pure?'':'<et-blank><span class="blank"><input></span><span class="key">sample</span></et-blank>')+
          '<div>Short prompt<textarea class="blank">OK</textarea></div>'+
          '<div>Another long prompt<textarea class="blank"></textarea></div><button>Submit</button>'
        window.edits=0
        d.addEventListener('input',()=>window.edits++)
      },pure)
      let pending=[], lookups=0, cleared=false
      const js=expr=>page.evaluate(expr)
      const context={
        FRAME:frame,mode,js,resub:false,info:{areas:2,eb:pure?0:1,bl:pure?0:1,acc:locked?100:null,hasSubmit:!locked},
        nameStr:'fixture',unit:1,section:'sample',sco:'fixture',natural:true,cfg:{},dry:false,
        out(){},shot:async()=>{},backToCat:async()=>{},verifySuccess:async status=>({status}),
        require:key=>{ assert.ok(['./mixed-forms','./blank-input'].includes(key));return require('../src/'+key.slice(2)) },
        fs:{existsSync:()=>false,writeFileSync:(_,data)=>{pending=JSON.parse(data)}}, dataFile:()=>null,
        answerBank:{lookup:q=>{lookups++;assert.equal(q.idx,2);return missing?null:{answer:'stored'}},
          deriveAnswer:key=>{assert.equal(key,'');return null}},
        randDwell:()=>2,
        sleep:async ms=>{
          if (!cleared && ((redraw && ms===800) || (late && ms===2000))) {
            cleared=true
            await page.evaluate(()=>{document.querySelector('iframe').contentDocument.querySelectorAll('textarea')[1].value=''})
          }
        }
      }
      const result=await vm.runInNewContext('(async()=>{'+handlers+'return {status:"ready"}})()',context)
      const values=await js('(()=>{'+frame+'return [...d.querySelectorAll("textarea")].map(t=>t.value)})()')
      assert.equal(values[0],'OK')
      return {status:result.status,pending,lookups,values,edits:await page.evaluate(()=>window.edits)}
    }
    const skip=await exercise({mode:'objective'})
    assert.equal(skip.status,'subjective_skip')
    assert.equal(skip.lookups+skip.edits,0)
    const absent=await exercise({missing:true})
    assert.equal(absent.status,'need_answer')
    assert.equal(absent.edits,0)
    assert.deepEqual(absent.pending.map(p=>p.idx),[2])
    const locked=await exercise({locked:true})
    assert.equal(locked.status,'locked')
    assert.equal(locked.edits+locked.lookups,0)
    for (const options of [{},{pure:true},{redraw:true}]) {
      const full=await exercise(options)
      assert.equal(full.status,'ready')
      assert.deepEqual(full.values,['OK','stored'])
      assert.equal(full.lookups,1)
    }
    assert.equal((await exercise({late:true})).status,'incomplete')
    console.log('Edge mixed forms: skip, missing, locked, mixed, pure, refill, late clear OK')
  } finally { await browser.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1})
