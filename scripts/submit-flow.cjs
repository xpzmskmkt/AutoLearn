// Run the actual submission and return-to-catalog blocks against synthetic DOMs.
const fs = require('node:fs')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const test = require('node:test')
const confirmation = require('../src/confirmation')
const source = fs.readFileSync(require.resolve('../src/item'), 'utf8')
function block(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a)
  assert.ok(a >= 0 && b > a)
  return source.slice(a, b)
}
const code = '(async()=>{' + block('const navigate =', 'if (info.err) { out(') +
  block("out('SUBMITTING')", '}\n\nmodule.exports'.replaceAll('\n',source.includes('\r')?'\r\n':'\n')) + '})()'
async function simulate(delay, icons) {
  let time = 0, clicks = 0, nav = 0, closed = 0, dialogs = 0, handler
  const CAT = 'https://example.invalid/list?cid=1', sco = 'ITEM-abc'
  const document = {
    body: { get innerText() { return time >= delay ? '正确率：98.75%' : '正确率：100%' } },
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'button') return [{textContent: time >= delay ? 'Reset' : 'Submit',
        offsetParent: {}, scrollIntoView(){}, click(){clicks++}}]
      if (!icons[nav-1]) return []
      return [{getAttribute:()=>sco,querySelector:()=>({className:icons[nav-1],getAttribute:()=>null})}]
    }
  }
  const c = {
    ws:{addEventListener(_, fn){handler=fn}},
    async cmd(method) {
      if (method === 'Page.navigate') { assert.ok(time >= Math.min(delay,45000)); nav++ }
      if (method === 'Page.handleJavaScriptDialog') dialogs++
      return {result:{}}
    },
    close(){closed++}
  }
  const result = await vm.runInNewContext(code, { c, CAT, sco, FRAME:'const d=document;', settle:1, netLog:[],
    out(){}, js:expr=>vm.runInNewContext(expr,{document,location:{href:CAT},URL}),
    confirmation:{...confirmation, waitLock:(probe,sleep)=>confirmation.waitLock(probe,sleep,()=>time)},
    sleep:async ms=>{
      if(time<delay && time+ms>=delay) handler({data:JSON.stringify({method:'Page.javascriptDialogOpening',params:{type:'confirm'}})})
      time+=ms
    }
  })
  assert.equal(clicks,1)
  assert.equal(closed,1)
  assert.equal(dialogs,Number(delay < 45000))
  return result
}
test('late dialog then delayed tick: no duplicate click, decimal retained',async()=>{
  assert.deepEqual(await simulate(25000,['fa fa-circle','fa fa-check-circle-o']),{status:'submitted',acc:98.75})
})
test('stale 100% with no receipt or no tick is not a result',async()=>{
  assert.deepEqual(await simulate(Infinity,['fa fa-circle','fa fa-circle']),{status:'not_recorded',acc:null})
  assert.deepEqual(await simulate(2000,[]),{status:'unverified',acc:null})
  assert.deepEqual(await simulate(Infinity,['fa fa-check-circle-o']),{status:'locked',acc:null})
})
