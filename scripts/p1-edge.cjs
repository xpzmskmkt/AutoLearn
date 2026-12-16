const {chromium} = require('playwright-core')
const assert = require('node:assert/strict')
const html = require('../src/ui-html')

async function testProgress() {
  const browser = await chromium.launch({channel:'msedge',headless:true})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror',e=>errors.push(e.message))
    await page.addInitScript(()=>{window.EventSource=class { constructor(){window.stream=this} }})
    let tick = false
    const state = {running:false,index:1,total:1,items:[{i:1,status:'unknown_structure',name:'fixture'}]}
    await page.route('**/*',async route=>{
      const uri = new URL(route.request().url())
      if (uri.host!=='fixture.invalid') return route.abort()
      if (uri.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
      if (uri.pathname==='/api/state') return route.fulfill({json:{cfg:{units:[1]},state,bank:{total:3,conflicts:1}}})
      if (uri.pathname==='/api/progress') {
        tick=true
        return route.fulfill({json:{ok:true}})
      }
      if (uri.pathname==='/api/heatmap') return route.fulfill({json:{units:[{unit:1,cells:[
        {state:tick?'done':'unknown_structure',name:'example'},{state:'platform_blocked',name:'locked'}
      ]}]}})
      return route.abort()
    })
    await page.goto('https://fixture.invalid/')
    await page.waitForFunction(()=>!!window.stream)
    assert.equal(await page.textContent('#sWarn'),'1')
    assert.match(await page.textContent('#bankTail'),/冲突 1/)
    await page.click('#btnHeat')
    await page.waitForSelector('.hcell.unknown_structure')
    await page.click('[data-act=progress]')
    await page.waitForSelector('.hcell.done')
    assert.equal(await page.locator('.hcell.platform_blocked').count(),1)
    state.items[0].status='platform_done'
    await page.evaluate(state=>window.stream.onmessage({data:JSON.stringify({type:'state',state})}),state)
    assert.equal(await page.textContent('#sOk'),'1')
    assert.equal(await page.textContent('#sWarn'),'0')
    assert.match(await page.textContent('#rows'),/平台已打勾/)
    assert.deepEqual(errors,[])
    console.log('Edge progress refresh, status counts and conflict warning OK')
  } finally { await browser.close() }
}
testProgress().catch(e=>{console.error(e); process.exitCode=1})
