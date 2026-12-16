const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {normalizeRows,reconcile,nextAttempt} = require('../src/progress-state')
const {instanceId,courseKey,dataPath} = require('../src/workspace')
test('numeric ids and malformed rows',()=>{
  const input=[null,undefined,{}, {sco:1,unit:1},{sco:'  ',unit:2},{sco:0,unit:12}]
  assert.deepEqual(normalizeRows(input).map(r=>r.sco),['1','0'])
  const result=reconcile(input,{'1':{status:'error'}},()=> 'done')
  assert.equal(result['1'].status,'platform_done')
})
test('score is historical after downgrade and never republished as current',()=>{
  for(const acc of [0,83.75,100]){
    const orig={a:{status:'submitted',acc,at:'sample'}}
    const saved=reconcile([{sco:'a'}],orig,()=> 'open')
    assert.equal(saved.a.status,'not_recorded')
    assert.equal(saved.a.acc,null)
    assert.equal(saved.a.lastScore,acc)
    assert.equal(saved.a.lastScoreAt,'sample')
    assert.equal(reconcile([{sco:'a'}],saved,()=> 'done').a.acc,null)
    assert.equal(nextAttempt(saved.a,{status:'error'}).lastScore,acc)
  }
})
test('distinct roots and course scopes never overwrite previous files',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'al-scope-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const cfg={courseId:1,classId:2,bookVersion:'A'}
  fs.writeFileSync(path.join(dir,'done.json'),'legacy')
  const old=dataPath(dir,cfg,'done.json')
  fs.writeFileSync(old,'one')
  for(const change of [{classId:3},{courseId:2},{bookVersion:'B'}]){
    const other=dataPath(dir,{...cfg,...change},'done.json')
    assert.ok(!fs.existsSync(other))
    fs.writeFileSync(other,'other')
  }
  assert.notEqual(instanceId(dir),instanceId(path.dirname(old)))
  assert.equal(courseKey(cfg),courseKey({...cfg,courseId:'1'}))
  assert.equal(fs.readFileSync(old,'utf8'),'one')
  assert.equal(fs.readFileSync(path.join(dir,'done.json'),'utf8'),'legacy')
  assert.throws(()=>dataPath(dir,cfg,'../done.json'))
})
test('lowercase routing and invalid course config fallback',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'al-cfg-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const cfg={courseId:1,classId:2,bookVersion:'A'}
  for(const name of ['DONE.JSON','Queue.json','PENDING.json','Harvest.JSON','Status-Rows.json']){
    assert.equal(dataPath(dir,cfg,name),path.join(dir,'courses',courseKey(cfg),name.toLowerCase()))
  }
  assert.equal(dataPath(dir,cfg,'Global-State.JSON'),path.join(dir,'global-state.json'))
  const emptyKey=courseKey({})
  for(const bad of [undefined,null,'bad',42,[],{courseId:{toString:null}},{classId:[1]}]){
    assert.equal(courseKey(bad),emptyKey)
    assert.equal(dataPath(dir,bad,'DONE.json'),path.join(dir,'courses',emptyKey,'done.json'))
  }
})
test('reconcile handles invalid notes without mutating valid maps',()=>{
  const rows=[{sco:'a'},{sco:'b'},{sco:'c'},{sco:'d'}]
  for(const bad of [null,undefined,'bad',42,true,[{status:'error'}]]){
    assert.deepEqual(reconcile(rows,bad,()=> 'done'),{})
  }
  const notes={a:{status:'error'},b:null,c:'bad',d:[]}
  const result=reconcile(rows,notes,()=> 'done')
  assert.equal(notes.a.status,'error')
  assert.equal(result.a.status,'platform_done')
  assert.equal(result.b,null)
  assert.equal(result.c,'bad')
  assert.deepEqual(result.d,[])
})
