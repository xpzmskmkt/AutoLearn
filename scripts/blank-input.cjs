const assert = require('node:assert/strict')
const test = require('node:test')
const { fill } = require('../src/blank-input')
function mock(sequence) {
  let writes = 0
  return {
    run: text => fill({ frame:'const d=document;', index:0, text, sleep:async()=>{},
      js:async expr=>{
        if (expr.includes('el.focus()')) writes++
        return sequence.shift()
      } }),
    count:()=>writes
  }
}
test('rerender clears the first edit and a retry sticks',async()=>{
  const form = mock(['attempted','word','','attempted','word','word'])
  assert.equal(await form.run('word'),'verified')
  assert.equal(form.count(),2)
})
test('existing value is preserved',async()=>{
  const form = mock(['occupied'])
  assert.equal(await form.run('new'),'kept')
  assert.equal(form.count(),1)
})
test('never overwrites a mismatched nonempty readback',async()=>{
  const form = mock(['attempted','different'])
  assert.equal(await form.run('word'),'mismatch')
  assert.equal(form.count(),1)
})
test('empty readonly input is unavailable without retry',async()=>{
  const form = mock(['unavailable'])
  assert.equal(await form.run('word'),'unavailable')
  assert.equal(form.count(),1)
})
test('missing input cannot pass verification',async()=>{
  const form = mock(['missing','missing'])
  assert.equal(await form.run('word'),'missing')
  assert.equal(form.count(),2)
})
test('focus change respects text supplied on focus',async()=>{
  const form = mock(['focus-changed','occupied'])
  assert.equal(await form.run('word'),'kept')
})
test('missing node remounts before retry',async()=>{
  const form = mock(['missing','attempted','word','word'])
  assert.equal(await form.run('word'),'verified')
})
test('invisible formatting is ignored consistently',async()=>{
  const form = mock(['attempted','word','word'])
  assert.equal(await form.run(' wo\u200br\ufeffd '),'verified')
  assert.equal(await form.run('\u200b'),'no-text')
  assert.equal(form.count(),1)
})
