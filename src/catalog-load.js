// Evaluate in the browser so course validation and selection use the same DOM.
function expression(url, sco, click = false) {
  return `(() => {
    const expected = new URL(${JSON.stringify(url)})
    const here = new URL(location.href)
    if (here.origin !== expected.origin || here.pathname.toLowerCase() !== expected.pathname.toLowerCase() ||
        here.searchParams.get('cid') !== expected.searchParams.get('cid')) return { reason: 'wrong-course' }
    if (document.readyState === 'loading') return { reason: 'loading' }
    const target = ${JSON.stringify(sco)}
    const rows = [], hits = []
    let pending = false, targetBusy = false
    for (const h of document.querySelectorAll('h4.panel-title')) {
      const m = h.textContent.match(/Unit\\s*(\\d+)/i)
      if (!m) continue
      const a = h.querySelector('a[href^="#collapse"]')
      if (!a) continue
      const p = document.getElementById(a.getAttribute('href').slice(1))
      if (!p) { pending = true; continue }
      const moving = p.classList.contains('collapsing')
      const open = p.classList.contains('in') || p.classList.contains('show') || a.getAttribute('aria-expanded') === 'true'
      if (!open && !moving && !p.hasAttribute('data-al-expanded') && !${click}) {
        p.setAttribute('data-al-expanded', '1')
        a.click()
      }
      let count = 0
      const lines = p.querySelectorAll('li[onclick]')
      lines.forEach((li, idx) => {
        const match = (li.getAttribute('onclick') || '').match(/ITEM-[0-9a-f-]+/i)
        const id = match ? match[0] : ''
        if (id) count++
        if (target && id === target) {
          hits.push(li)
          if (moving || p.getAttribute('aria-busy') === 'true') targetBusy = true
        }
        if (target) return
        const icon = li.querySelector('i,span[class*=icon],img')
        rows.push({ unit: Number(m[1]), idx, sco: id,
          icon: icon ? (icon.className || '') + '|' + (icon.getAttribute('src') || '') : '',
          text: li.textContent.replace(/\\s+/g,' ').trim().slice(0,120) })
      })
      if (!count || moving || p.getAttribute('aria-busy') === 'true') pending = true
    }
    if (target) {
      if (hits.length > 1) return {reason:'duplicate'}
      if (targetBusy) return {reason:'loading'}
      if (!hits.length) return {reason:'missing'}
      if (${click}) hits[0].click()
      return {ready:true}
    }
    if (pending || !rows.length || document.readyState !== 'complete') return {reason:'incomplete'}
    return {ready:true, rows}
  })()`
}

async function load({ c, url, sco = '', sleep, log, clock = Date.now }) {
  let reason = 'loading'
  for (let round = 0; round < 2; round++) {
    const start = clock()
    let previous, stable = 0
    while (clock() - start < 15000) {
      const result = await c.js(expression(url, sco), 2500)
      reason = result?.reason || (result?.ready ? 'unstable' : 'no-response')
      if (result?.ready) {
        const key = JSON.stringify(result.rows || true)
        stable = key === previous ? stable + 1 : 1
        previous = key
        if (stable >= (sco ? 2 : 4)) {
          if (!sco) return { rows: result.rows }
          // Navigation may destroy the execution context before the click returns.
          // Never issue another click in that case.
          const clicked = await c.js(expression(url, sco, true), 3000)
          if (clicked?.reason) return {reason:clicked.reason}
          return { launched: true, uncertain: !clicked?.ready }
        }
      } else stable = 0
      await sleep(500)
    }
    if (round || reason === 'duplicate') break
    const href = await c.js('location.href', 2000)
    if (!sameCourse(href, url)) break
    log('目录尚未就绪（' + reason + '），重新加载一次')
    const r = await c.cmd('Page.reload', {}, 5000)
    if (!r?.result) break
  }
  return {reason}
}

function sameCourse(href, url) {
  try {
    const actual = new URL(href), target = new URL(url)
    return actual.origin === target.origin && actual.pathname.toLowerCase() === target.pathname.toLowerCase() &&
      actual.searchParams.get('cid') === target.searchParams.get('cid')
  } catch { return false }
}

async function destination({ list, id, url, sco, sleep, clock = Date.now }) {
  const expected = new URL(url)
  const start = clock()
  while (clock() - start < 30000) {
    await sleep(500)
    let tabs
    try { tabs = await list() } catch (e) {
      if (e.aborted) throw e
      continue
    }
    const tab = tabs.find(t => t.id === id)
    if (!tab || !URL.canParse(tab.url)) continue
    const current = new URL(tab.url)
    if (current.origin === expected.origin && current.searchParams.get('sco') === sco &&
        (!current.searchParams.has('cid') || current.searchParams.get('cid') === expected.searchParams.get('cid'))) return tab
  }
  return null
}

module.exports = { load, destination, sameCourse }
