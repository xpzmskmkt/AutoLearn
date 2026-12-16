// Launch two isolated app copies, never the local installation or a real course.
const {chromium}=require('playwright-core')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const {setTimeout:wait}=require('node:timers/promises')
const root=fs.mkdtempSync(path.join(os.tmpdir(),'al-p2-'))
const children=[]
const base=24000+Math.floor(Math.random()*12000)
const cfg={courseId:'1',classId:'3',bookVersion:'one',units:[1,12]}
function copy(name) {
  const dir=path.join(root,name)
  fs.cpSync(path.join(__dirname,'../src'),path.join(dir,'src'),{recursive:true})
  const ui=path.join(dir,'src/ui.js')
  fs.writeFileSync(ui,fs.readFileSync(ui,'utf8').replace('const PREFERRED_PORT = 17380;', 'const PREFERRED_PORT = '+base+';'))
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(cfg))
  return dir
}
async function start(dir) {
  const child=spawn(process.execPath,['src/main.js','--ui','--no-open'],{cwd:dir,windowsHide:true,stdio:'ignore'})
  children.push(child)
  for(let i=0;i<100;i++){
    await wait(100)
    if(child.exitCode!==null){assert.equal(child.exitCode,0);return null}
    const file=path.join(dir,'data/ui-port.json')
    if(fs.existsSync(file)){
      const port=JSON.parse(fs.readFileSync(file,'utf8')).port
      return 'http://127.0.0.1:'+port
    }
  }
  throw Error('UI did not start')
}
async function run(){
  const a=copy('a'),b=copy('b')
  const {dataFile,instance}=require(path.join(a,'src/config'))
  const rows=Array.from({length:60},(_,i)=>({courseId:'1',unit:i%12+1,sco:'r'+i,text:'Section '+i,icon:i<5?'fa-check':'fa-circle'}))
  fs.writeFileSync(dataFile('status-rows.json'),JSON.stringify([null,...rows]))
  fs.writeFileSync(dataFile('done.json'),JSON.stringify({r12:{status:'not_recorded',lastScore:98.75,tries:2,day:'2026-12-15'}}))
  const cdp=require(path.join(a,'src/cdp'))
  const context=await chromium.launchPersistentContext(path.join(a,'profile'),{
    channel:'msedge',headless:true,offline:true,args:['--remote-debugging-port=0']
  })
  try {
    assert.equal(await cdp.probe(),true)
    assert.equal(await require(path.join(b,'src/cdp')).probe(),false)
    const active=fs.readFileSync(path.join(a,'profile/DevToolsActivePort'),'utf8')
    fs.writeFileSync(path.join(b,'profile/DevToolsActivePort'),active.trim()+'-wrong')
    assert.equal(await require(path.join(b,'src/cdp')).probe(),false)
  } finally {await context.close()}
  fs.appendFileSync(path.join(b,'src/driver.js'),"\nmodule.exports.runBatch=async opts=>require('fs').writeFileSync('opts.json',JSON.stringify(opts))\n")
  const first=await start(a),second=await start(b)
  assert.ok(first && second && first!==second)
  assert.equal((await (await fetch(first+'/api/instance')).json()).instance,instance)
  assert.notEqual((await (await fetch(second+'/api/instance')).json()).instance,instance)
  const startMock=async maxItems=>(await fetch(second+'/api/start',{
    method:'POST',body:JSON.stringify({units:[1],maxItems,stopAtPct:85})
  })).json()
  assert.equal((await startMock(501)).ok,false)
  assert.equal((await startMock(15)).ok,true)
  const opts=JSON.parse(fs.readFileSync(path.join(b,'opts.json')))
  assert.equal(opts.maxItems,15)
  assert.equal(opts.stopAtPct,85)
  const duplicate=spawn(process.execPath,['src/main.js','--ui','--no-open'],{cwd:b,windowsHide:true,stdio:'ignore',timeout:8000})
  children.push(duplicate)
  assert.equal((await once(duplicate,'exit'))[0],0)
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try{
    const page=await browser.newPage({viewport:{width:1220,height:840}})
    page.setDefaultTimeout(6000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(first,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#unitChips button[data-unit="12"]')
    assert.equal(await page.locator('.chip').count(),12)
    await page.click('#uAll')
    assert.equal(await page.locator('.chip[aria-pressed=true]').count(),12)
    await page.click('#uInv')
    assert.equal(await page.locator('.chip[aria-pressed=true]').count(),0)
    await page.click('.chip[data-unit="12"]')
    await page.waitForSelector('#restTitle')
    assert.equal(await page.locator('#restList div').count(),55)
    assert.match(await page.textContent('#courseTotal'),/5 \/ 60 · 8.33%/)
    await page.click('#btnHeat')
    await page.click('.hcell.not_recorded')
    assert.match(await page.textContent('#cellInfo'),/98.75%/)
    await page.selectOption('#logFilter','bad')
    assert.equal(await page.locator('#log .ln:visible').count(),0)
    const switchTo=async id=>{
      const r=await fetch(first+'/api/use_course',{method:'POST',body:JSON.stringify({cid:id,classId:'3'})})
      assert.equal((await r.json()).ok,true)
      await page.reload({waitUntil:'domcontentloaded'})
      await page.waitForSelector('#unitChips button')
    }
    await switchTo('2')
    assert.equal(await page.locator('#restList div').count(),0)
    assert.equal((await (await fetch(first+'/api/heatmap')).json()).units.length,0)
    await switchTo('1')
    assert.equal(await page.locator('.chip[aria-pressed=true]').count(),1)
    assert.match(await page.textContent('#courseTotal'),/8.33%/)
    assert.deepEqual(errors,[])
    console.log('Edge two copies, fallback port, 12 units, 55 remaining, details, log filter, course settings OK')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  for(const child of children) if(child.exitCode===null && !child.signalCode){
    const closed=once(child,'exit');child.kill();await closed
  }
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200})
})
