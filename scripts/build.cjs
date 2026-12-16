const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const out = path.join(root, 'dist')
fs.mkdirSync(out, { recursive: true })
const stage = fs.mkdtempSync(path.join(out, 'stage-'))
try {
  for (const name of fs.readdirSync(path.join(root, 'src'))) {
    if (!name.endsWith('.js')) continue
    fs.copyFileSync(path.join(root, 'src', name), path.join(stage, name))
  }
  const manifest = require('./manifest.cjs')
  const inputs = manifest.inputs(stage)
  const env = { ...process.env }
  delete env.PKG_SKIP_HASH_CHECK
  execFileSync(process.execPath, [
    path.join(root, 'node_modules/@yao-pkg/pkg/lib-es5/bin.js'),
    'main.js', '--targets', 'node22-win-x64', '--output', 'raw.exe'
  ], { cwd: stage, env, stdio: 'inherit' })
  const buf = fs.readFileSync(path.join(stage, 'raw.exe'))
  const pe = buf.readUInt32LE(60)
  if (buf.readUInt32LE(pe) !== 0x4550 || buf.readUInt16LE(pe + 4) !== 0x8664) throw Error('Expected x64 PE')
  for (const [file, subsystem] of [['AutoLearn.exe', 2], ['AutoLearn-cli.exe', 3]]) {
    buf.writeUInt16LE(subsystem, pe + 92)
    fs.writeFileSync(path.join(out, file), buf)
  }
  fs.writeFileSync(manifest.file, JSON.stringify({...inputs, outputs:manifest.outputs()}, null, 2) + '\n')
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}
