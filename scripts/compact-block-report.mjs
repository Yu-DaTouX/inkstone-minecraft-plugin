import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const [source, destination] = process.argv.slice(2)
const report = JSON.parse(readFileSync(source, 'utf8'))
const registry = Object.fromEntries(Object.entries(report).map(([id, { properties = {}, states }]) => {
  const defaults = states.find(state => state.default)
  if (!defaults || states.length !== Object.values(properties).reduce((n, values) => n * values.length, 1)) throw new Error(`Unexpected state schema: ${id}`)
  return [id, [defaults.properties ?? {}, properties]]
}))
writeFileSync(destination, gzipSync(JSON.stringify(registry)))
console.log(`${Object.keys(registry).length} vanilla block IDs`)
