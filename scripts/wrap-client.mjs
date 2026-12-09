import fs from 'node:fs'
import path from 'node:path'
import { wrapClientBundle } from './wrap-client-core.mjs'

const requestedPackage = process.argv[2]
if (!requestedPackage) {
  console.error('usage: wrap-client.mjs <package-name>')
  process.exit(1)
}
const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).name
if (typeof pkg !== 'string' || (requestedPackage !== pkg && requestedPackage !== pkg.split('/').at(-1))) {
  throw new Error('wrap-client package argument does not match the working directory manifest')
}
const inner = path.resolve('lib/client.inner.cjs')
const alt = path.resolve('lib/client.inner.js')
const srcPath = fs.existsSync(inner) ? inner : alt
if (!fs.existsSync(srcPath)) {
  console.error(`missing ${srcPath}`)
  process.exit(1)
}
const innerSpec = './client.inner.cjs'
const entry = { spec: innerSpec, body: fs.readFileSync(srcPath, 'utf8') }
const chunks = []
for (const file of fs.readdirSync(path.resolve('lib'))) {
  if (!/^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.cjs$/.test(file) || file === 'client.inner.cjs') continue
  chunks.push({ spec: `./${file}`, body: fs.readFileSync(path.resolve('lib', file), 'utf8') })
}
const { files } = wrapClientBundle({ pkg, entry, chunks })
for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.resolve('lib', name), content)
}
for (const file of fs.readdirSync(path.resolve('lib'))) {
  if (/^client\.inner\.(cjs|js)(\.map)?$/.test(file) || (/^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.cjs$/.test(file) && file !== 'client.inner.cjs')) {
    fs.rmSync(path.resolve('lib', file), { force: true })
  }
}
console.log('wrapped', pkg, '->', Object.keys(files).sort().join(', '))
