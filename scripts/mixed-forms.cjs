const test = require('node:test')
const assert = require('node:assert/strict')
const { policy, prepare, matches } = require('../src/mixed-forms')
const rows = [{i:1,cur:'OK'}, {i:2,cur:''}]

test('mode depends on required text fields even when other controls exist',()=>{
  assert.equal(policy('objective',2),'skip')
  assert.equal(policy('both',2),'fill')
  assert.equal(policy('both',0),'none')
  assert.equal(policy('objective',0),'none')
})
test('short existing content is preserved and needs no lookup',()=>{
  const plan = prepare(rows,2,row=>{
    assert.equal(row.i,2)
    return {ans:'second'}
  })
  assert.equal(plan.status,'ready')
  assert.deepEqual(plan.writes,[{i:2,text:'second'}])
  assert.ok(matches(plan.expected,['OK','second']))
})
test('missing text prevents partial writes',()=>{
  const plan = prepare([{i:1,cur:''},{i:2,cur:''}],2,r=>({ans:r.i===1?'first':'  '}))
  assert.equal(plan.status,'missing')
  assert.deepEqual(plan.writes,[])
  assert.equal(plan.missing[0].i,2)
})
test('unreadable, reordered, missing or cleared fields fail validation',()=>{
  assert.equal(prepare(null,2,()=>null).status,'changed')
  assert.equal(prepare(rows,3,()=>null).status,'changed')
  assert.equal(prepare([{i:2,cur:''},{i:1,cur:''}],2,()=>null).status,'changed')
  for (const actual of [null,['first'],['second','first'],['first',''],['first','second','third']])
    assert.equal(matches(['first','second'],actual),false)
})
