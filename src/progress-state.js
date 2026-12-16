const completed = new Set(['submitted','passive','locked','platform_done'])
const day = (now = Date.now()) => new Date(Number(now) + 8 * 3600000).toISOString().slice(0,10)

// Older records saved a UTC timestamp without a zone suffix.
function recordDay(note) {
  if (note?.day) return note.day
  const raw = String(note?.at || '').replace(' ', 'T')
  const time = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw + 'Z')
  return Number.isFinite(time) ? day(time) : null
}

function nextAttempt(previous, note, now = Date.now()) {
  const today = day(now)
  const prior = Number(previous?.tries)
  const tries = recordDay(previous) === today && Number.isSafeInteger(prior) && prior > 0 ? prior : 0
  const result = { ...note, at:new Date(now).toISOString(), day:today, tries:tries+(note.status === 'subjective_skip' ? 0 : 1) }
  const priorScore = previous?.acc ?? previous?.lastScore
  if (validScore(priorScore)) {
    result.lastScore = priorScore
    result.lastScoreAt = previous.acc != null ? previous.at || null : previous.lastScoreAt || null
  }
  return result
}

function skip(note, mode, now = Date.now()) {
  if (!note) return false
  const status = note.localStatus || note.status
  if (status === 'subjective_skip' && mode !== 'both') return true
  if (recordDay(note) !== day(now)) return false
  return ['manual','writing'].includes(status) || Number(note.tries) >= 3
}

// Preserve local diagnostics while reflecting the most recent unambiguous snapshot.
function validScore(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

function rowId(row) {
  const id = row?.sco
  if (typeof id === 'string') return id.trim()
  return Number.isSafeInteger(id) && id >= 0 ? String(id) : ''
}

function normalizeRows(rows) {
  if (!Array.isArray(rows)) return []
  const result = []
  for (const row of rows) {
    const sco = rowId(row)
    if (!sco || !Number.isSafeInteger(row.unit) || row.unit < 1) continue
    result.push({...row,sco})
  }
  return result
}

function project(note, platform) {
  const local = note.localStatus || note.status
  let status = local
  if (platform === 'done') status = completed.has(local) ? local : 'platform_done'
  else if (platform === 'blocked') status = 'platform_blocked'
  else if (completed.has(local)) status = platform === 'open' ? 'not_recorded' : 'unverified'
  const acc = status === local && platform === 'done' && validScore(note.acc) ? note.acc : null
  const result = { ...note, localStatus:local, status, acc, platform }
  if (acc === null && validScore(note.acc)) {
    result.lastScore = note.acc
    result.lastScoreAt = note.at || null
  }
  return result
}

function reconcile(rows, notes, classify) {
  const states = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = rowId(row)
    if (!id) continue
    states.set(id, states.has(id) ? 'unknown' : classify({...row,sco:id}))
  }
  const source = notes && typeof notes === 'object' && !Array.isArray(notes) ? notes : {}
  const updated = { ...source }
  for (const [id,note] of Object.entries(source)) {
    if (note && typeof note === 'object' && !Array.isArray(note) && states.has(id))
      updated[id] = project(note, states.get(id))
  }
  return updated
}
module.exports = { normalizeRows, day, recordDay, nextAttempt, skip, project, reconcile }
