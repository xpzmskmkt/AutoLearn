// Keep the short-answer part of a mixed form independent of its other controls.
function policy(mode, count) {
  if (!Number.isInteger(count) || count < 0) return 'invalid'
  if (!count) return 'none'
  return mode === 'both' ? 'fill' : 'skip'
}

function clean(value) {
  return typeof value === 'string' ? value.replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim() : ''
}

// Resolve all required fields before allowing the caller to write any of them.
function prepare(rows, count, resolve) {
  if (!Number.isInteger(count) || count < 1 || !Array.isArray(rows) || rows.length !== count)
    return { status: 'changed' }
  const expected = [], missing = [], writes = []
  for (let index = 0; index < count; index++) {
    const row = rows[index]
    if (!row || row.i !== index + 1 || typeof row.cur !== 'string') return { status: 'changed' }
    const existing = clean(row.cur)
    if (existing) {
      expected.push(existing)
      continue
    }
    const answer = resolve(row)
    const value = clean(answer?.ans)
    if (!value) missing.push(row)
    else {
      expected.push(value)
      writes.push({ i: row.i, text: answer.ans })
    }
  }
  if (missing.length) return { status: 'missing', missing, writes: [] }
  return { status: 'ready', expected, writes }
}

function matches(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual) || actual.length !== expected.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (!clean(expected[i]) || clean(actual[i]) !== clean(expected[i])) return false
  }
  return true
}
module.exports = { policy, prepare, matches }
