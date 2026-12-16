// A score on the page can belong to a previous attempt.
function checked(icon) {
  return /(?:^|[\s|/])(?:fa-check(?:-circle(?:-o)?)?|(?:icon-)?check-circle|(?:icon-)?checked)(?=$|[\s|?#]|\.(?:png|svg|gif)(?:$|[?#]))/i.test(icon || '')
}

// Executed inside the catalog tab. Keep this function self-contained.
function iconExpression(catalog, sco) {
  return `((doc, href, catalog, sco) => {
  const here = new URL(href)
  const target = new URL(catalog)
  if (here.origin !== target.origin || here.pathname.toLowerCase() !== target.pathname.toLowerCase() ||
      here.searchParams.get('cid') !== target.searchParams.get('cid')) return ''
  const rows = [...doc.querySelectorAll('li[onclick]')].filter(li =>
    ((li.getAttribute('onclick') || '').match(/ITEM-[0-9a-f-]+/ig) || []).includes(sco))
  if (rows.length !== 1) return ''
  const icon = rows[0].querySelector('i,span[class*=icon],img')
  return icon ? [icon.className, icon.getAttribute('src')].filter(Boolean).join('|') : ''
  })(document, location.href, ${JSON.stringify(catalog)}, ${JSON.stringify(sco)})`
}

async function waitLock(probe, sleep, clock = Date.now) {
  const start = clock()
  while (clock() - start < 45000) {
    const state = await probe()
    if (state && !state.sub && (state.res || state.done)) {
      return { ok: true, ms: clock() - start }
    }
    await sleep(600)
  }
  return { ok: false, ms: clock() - start }
}

async function verify({ navigate, read, sleep, status, locked = true, score = null }) {
  let icon = ''
  for (let round = 0; round < 2; round++) {
    if (!await navigate()) continue
    for (let i = 0; i < 4; i++) {
      await sleep(1500)
      const current = await read()
      if (!current) continue
      icon = current
      if (checked(icon)) {
        if (!locked) return { status: 'locked', acc: null }
        const acc = Number.isFinite(score) && score >= 0 && score <= 100 ? score : null
        return { status, acc }
      }
    }
  }
  return { status: icon ? 'not_recorded' : 'unverified', acc: null }
}
module.exports = { checked, iconExpression, waitLock, verify }
