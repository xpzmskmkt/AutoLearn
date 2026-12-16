const { checked, iconExpression, waitLock, verify } = require('../src/confirmation')
const assert = require('node:assert/strict')
const test = require('node:test')
function readIcon(document, href, catalog, sco) {
  return require('node:vm').runInNewContext(iconExpression(catalog, sco), { document, location:{href}, URL })
}
test('exact row and course, no prefix collisions', () => {
  const url = 'https://example.invalid/list?cid=1'
  const row = id => ({ getAttribute: () => "open('" + id + "')", querySelector: () => ({className:'fa fa-check-circle',getAttribute:()=>null}) })
  const doc = { querySelectorAll: () => [row('ITEM-ab1'),row('ITEM-ab')] }
  assert.equal(readIcon(doc,url,url,'ITEM-a'),'')
  assert.equal(readIcon(doc,url+'2',url,'ITEM-ab'),'')
  assert.ok(checked(readIcon(doc,url,url,'ITEM-ab')))
  assert.equal(readIcon({ querySelectorAll: () => [row('ITEM-ab'), row('ITEM-ab')] }, url, url, 'ITEM-ab'), '')
  for (const value of ['unchecked','not-checked','fa-circle','/unchecked.png','']) assert.ok(!checked(value))
})
test('confirmation arrives after old 20 second limit', async () => {
  let t = 0
  const result = await waitLock(async () => ({sub:t<25000,res:t>=25000}), async ms=>{ t+=ms }, ()=>t)
  assert.ok(result.ok && result.ms >= 25000)
})
test('timeout is not a receipt', async () => {
  let t = 0
  const result = await waitLock(async () => ({sub:true}),async ms=>{ t+=ms },()=>t)
  assert.equal(result.ok,false)
})
test('verified result only, including delayed catalog refresh', async () => {
  async function run(icons, locked = true, score = 100) {
    let n = -1
    return verify({ navigate:async()=>{ n++; return true }, read:async()=>icons[n], sleep:async()=>{}, status:'submitted', locked, score })
  }
  assert.deepEqual(await run([]), {status:'unverified',acc:null})
  assert.deepEqual(await run(['unchecked','unchecked']), {status:'not_recorded',acc:null})
  assert.deepEqual(await run(['unchecked','fa-check'],true,99.75), {status:'submitted',acc:99.75})
  assert.deepEqual(await run(['fa-check'],false), {status:'locked',acc:null})
  assert.deepEqual(await run(['fa-check']), {status:'submitted',acc:100})
})
