const path = require('node:path')
const crypto = require('node:crypto')
const fs = require('node:fs')

function hash(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32)
}
function instanceId(root) {
  const location = fs.realpathSync(root)
  return hash([process.platform === 'win32' ? location.toLowerCase() : location])
}
function courseKey(cfg) {
  const scope = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {}
  const ids = [scope.courseId, scope.classId, scope.bookVersion]
  if (ids.some(x=>x != null && typeof x !== 'string' && !Number.isFinite(x))) return hash(['','',''])
  return hash(ids.map(x=>String(x ?? '').trim()))
}
const perCourse = new Set(['done.json','queue.json','pending.json','harvest.json','status-rows.json'])
function dataPath(base, cfg, name) {
  if (typeof name !== 'string' || !/^[a-z0-9-]+\.json$/i.test(name)) throw Error('Invalid data file name')
  const file = name.toLowerCase()
  if (!perCourse.has(file)) return path.join(base,file)
  const dir = path.join(base,'courses',courseKey(cfg))
  fs.mkdirSync(dir,{recursive:true})
  return path.join(dir,file)
}
module.exports = { instanceId, courseKey, dataPath }
