const test = require('node:test')
const assert = require('node:assert/strict')
const {day,recordDay,nextAttempt,skip,reconcile} = require('../src/progress-state')
const before = Date.parse('2026-12-15T15:59:59Z')
const midnight = before + 1000
test('Beijing day changes at midnight, not 08:00',()=>{
  assert.equal(day(before),'2026-12-15')
  assert.equal(day(midnight),'2026-12-16')
  assert.equal(day(midnight+8*3600000),day(midnight))
  assert.equal(recordDay({at:'2026-12-15 16:00:00'}),day(midnight))
})
test('third failure stops same day and first attempt tomorrow starts at one',()=>{
  let note
  for(let i=1;i<=3;i++){
    note=nextAttempt(note,{status:'error'},before)
    assert.equal(skip(note,'both',before),i===3)
  }
  assert.equal(skip(note,'both',midnight),false)
  const saved=JSON.parse(JSON.stringify(note))
  assert.equal(nextAttempt(saved,{status:'error'},midnight).tries,1)
  assert.equal(skip({status:'subjective_skip'},'objective',midnight),true)
  assert.equal(skip({status:'subjective_skip'},'both',midnight),false)
})
test('reconcile every failure category and keep original diagnostic',()=>{
  for(const status of ['error','unknown_structure','manual','writing','incomplete','need_answer','not_recorded']){
    const notes={a:{status,tries:2}}
    const apply=(n,state)=>reconcile([{sco:'a',state}],n,r=>r.state)
    const verified=apply(notes,'done')
    assert.equal(verified.a.status,'platform_done')
    assert.equal(verified.a.localStatus,status)
    assert.equal(verified.a.tries,2)
    assert.equal(apply(verified,'open').a.status,status)
    assert.equal(apply(verified,'blocked').a.status,'platform_blocked')
  }
})
test('missing or duplicate evidence cannot create success',()=>{
  const notes={a:{status:'submitted',acc:100}}
  const result=reconcile([{sco:'a'},{sco:'a'}],notes,()=> 'done')
  assert.equal(result.a.status,'unverified')
  assert.equal(result.a.acc,null)
  assert.equal(reconcile([{sco:'a'}],notes,()=> 'open').a.status,'not_recorded')
  assert.equal(reconcile([{sco:'a'}],notes,()=> 'blocked').a.status,'platform_blocked')
  assert.deepEqual(reconcile([],notes,()=> 'done'),notes)
})
