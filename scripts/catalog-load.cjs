const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { load, destination, sameCourse } = require('../src/catalog-load')
const url = 'https://example.invalid/course_info.aspx?cid=1'
const sco = 'ITEM-ab'
function fixture({ href = url, delay = 3000, ids = [sco], uncertain = false, stalled = false } = {}) {
  const stats = { clicks:0, reloads:0, expands:0, time:0 }
  const anchor = { getAttribute:k=>k==='href'?'#collapse1':null, click(){stats.expands++} }
  const h = { textContent:'Unit 1', querySelector:()=>anchor }
  let expanded = false
  const panel = {
    hasAttribute:()=>expanded, setAttribute(){expanded=true}, getAttribute:()=>null,
    classList:{contains:()=>false},
    querySelectorAll:()=>stats.time < delay || (stalled && !stats.reloads) ? [] : ids.map(id=>({
      getAttribute:()=> "open('"+id+"')", textContent:'lesson', querySelector:()=>null,
      click(){ stats.clicks++; stats.id=id }
    }))
  }
  const document = {readyState:'complete',querySelectorAll:()=>stats.time < 1000?[]:[h],getElementById:()=>panel}
  const c = {
    async js(expr){
      const result = vm.runInNewContext(expr,{document,location:{href},URL})
      return uncertain && stats.clicks ? null : result
    },
    async cmd(method){ assert.equal(method,'Page.reload'); stats.reloads++; return {result:{}} }
  }
  const ctx = { c, url, sleep:async ms=>{stats.time+=ms}, clock:()=>stats.time, log(){} }
  return { stats, ctx }
}
test('slow panel: wait for real rows and expand once',async()=>{
  const {stats,ctx} = fixture()
  const result = await load(ctx)
  assert.equal(result.rows[0].sco,sco)
  assert.equal(result.rows[0].unit,1)
  assert.equal(stats.expands,1)
  assert.equal(stats.reloads,0)
})
test('refresh only once before click',async()=>{
  const {stats,ctx} = fixture({stalled:true})
  assert.equal((await load({...ctx,sco})).launched,true)
  assert.equal(stats.reloads,1)
  assert.equal(stats.clicks,1)
})
test('missing and ambiguous rows never click',async()=>{
  for (const ids of [[],[sco,sco],['ITEM-abc']]) {
    const {stats,ctx} = fixture({ids})
    assert.ok((await load({...ctx,sco})).reason)
    assert.equal(stats.clicks,0)
    assert.ok(stats.reloads<=1)
  }
})
test('wrong course is neither expanded nor refreshed',async()=>{
  const {stats,ctx} = fixture({href:url+'2'})
  assert.equal((await load({...ctx,sco})).reason,'wrong-course')
  assert.equal(stats.expands+stats.reloads+stats.clicks,0)
  assert.ok(!sameCourse(url+'2',url))
})
test('lost click response waits for exact destination',async()=>{
  const {stats,ctx} = fixture({ids:['ITEM-abc',sco],uncertain:true})
  assert.equal((await load({...ctx,sco})).uncertain,true)
  let polls = 0
  const list = async()=>[{id:1,url:url+'&sco='+sco+(++polls < 3?'c':'')}]
  assert.equal((await destination({...ctx,list,id:1,sco})).id,1)
  assert.equal(polls,3)
  assert.equal(stats.id,sco)
  assert.equal(stats.clicks,1)
})
test('empty catalog keeps prior snapshot and closes connection', async () => {
  const source = require('node:fs').readFileSync(require.resolve('../src/catalog'), 'utf8')
  const {ctx} = fixture({ids:[]})
  let saved = 'previous', closed = false
  const modules = {
    fs:{writeFileSync(_, data){saved=data}},
    './cdp':{catalogMatch:()=>null, ensureTab:async()=>({}), connect:async()=>({...ctx.c,close(){closed=true}})},
    './logger':{log(){}}, './config':{cfg:{courseId:'sample'},catalogUrl:()=>url,dataFile:()=>''},
    './catalog-load':{load:opts=>load({...opts,clock:ctx.clock})}, './confirmation':{}, './progress-state':require('../src/progress-state')
  }
  const sandbox = {module:{exports:{}},require:key=>modules[key]}
  vm.runInNewContext(source,sandbox)
  assert.equal((await sandbox.module.exports.dumpRows(ctx.sleep)).length,0)
  assert.equal(saved,'previous')
  assert.ok(closed)
})
test('never follows another tab or another course', async () => {
  const {ctx}=fixture()
  const list=async()=>[{id:1,url:url+'2&sco='+sco},{id:2,url:url+'&sco='+sco}]
  assert.equal(await destination({...ctx,list,id:1,sco}),null)
})
