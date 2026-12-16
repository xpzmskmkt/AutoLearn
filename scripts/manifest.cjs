const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..')
const out = path.join(root, 'dist')
const file = path.join(out, 'build-manifest.json')
function hashes(dir, names) {
  return Object.fromEntries(names.sort().map(name => [
    name, createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')
  ]))
}
function inputs(src = path.join(root, 'src')) {
  return {
    source: hashes(src, fs.readdirSync(src).filter(name => name.endsWith('.js'))),
    build: hashes(root, ['package.json','package-lock.json','scripts/build.cjs','scripts/manifest.cjs'])
  }
}
function outputs() {
  return hashes(out, ['AutoLearn.exe','AutoLearn-cli.exe'])
}
module.exports = { file, inputs, outputs }
