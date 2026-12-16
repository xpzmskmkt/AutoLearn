const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')
if (process.argv.includes('--dist')) {
  const manifest = require('./manifest.cjs')
  const recorded = JSON.parse(fs.readFileSync(manifest.file, 'utf8'))
  assert.deepEqual(recorded, {...manifest.inputs(), outputs:manifest.outputs()},
    'Build inputs or binaries have changed. Rebuild before verification.')
  console.log('Build manifest SHA-256 OK')
}
function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 })
}
for (const [name, sub] of [['source', 0], ['AutoLearn.exe', 2], ['AutoLearn-cli.exe', 3]]) {
  if (sub && !process.argv.includes('--dist')) continue
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autolearn-test-'))
  try {
    const cmd = sub ? path.join(dir, name) : process.execPath
    if (sub) {
      fs.copyFileSync(path.join(root, 'dist', name), cmd)
      const buf = fs.readFileSync(cmd)
      const pe = buf.readUInt32LE(60)
      assert.equal(buf.readUInt32LE(pe), 0x4550)
      assert.equal(buf.readUInt16LE(pe + 4), 0x8664)
      assert.equal(buf.readUInt16LE(pe + 92), sub)
    } else {
      fs.mkdirSync(path.join(dir, 'src'))
      for (const file of fs.readdirSync(path.join(root, 'src')).filter(f => f.endsWith('.js'))) {
        fs.copyFileSync(path.join(root, 'src', file), path.join(dir, 'src', file))
        run(cmd, ['--check', path.join('src', file)], dir)
      }
    }
    const args = sub ? [] : ['src/main.js']
    assert.match(run(cmd, [...args, '--help'], dir), /v2\.2\b/)
    assert.match(run(cmd, [...args, '--bank'], dir), /共 0 条/)
    console.log(name, 'OK')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
