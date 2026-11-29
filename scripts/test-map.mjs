import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { crc32, inflateRawSync, inflateSync } from 'node:zlib'
import { readNbt } from '../src/core/dev/nbt.ts'

const box = await mkdtemp(join(tmpdir(), 'mc-map-'))
const workspace = join(box, 'empty')
await mkdir(workspace)
async function session(entry, run) {
  const env = { ...process.env, INKSTONE_MC_DATA: join(box, 'data'), JAVA_HOME: join(box, 'no-java'), GRADLE_USER_HOME: join(box, 'no-gradle'), PATH: '' }
  delete env.INKSTONE_MC_PROJECT
  const child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL(`../mcp/${entry}.ts`, import.meta.url))], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  const rpc = async (method, params = {}) => {
    child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', id: ++id, method, params})}\n`)
    const { value, done } = await lines.next()
    assert(!done, 'MCP exited before replying')
    const response = JSON.parse(value)
    assert.equal(response.id, id)
    assert(!response.error, JSON.stringify(response.error))
    return response.result
  }
  const raw = (name, arguments_) => rpc('tools/call', { name, arguments: arguments_ })
  const call = async (name, args) => {
    const r = await raw(name, args)
    assert(!r.isError, r.content[0].text)
    return r.structuredContent
  }
  try { await run(rpc, call, raw) } finally { child.stdin.end(); await closed }
}

const world = 'gatehouse'
const stair = 'stone_brick_stairs[facing=west,half=bottom,shape=straight]'
const location = [-1, 64, 0]
let exported, png
const started = performance.now()
try {
  await session('server', async (rpc, call, raw) => {
    assert.equal((await rpc('initialize')).serverInfo.name, 'inkstone-minecraft')
    const names = (await rpc('tools/list')).tools.map(t => t.name)
    assert(names.includes('scene_query_structure') && names.includes('mc_world_export') && !names.some(n => ['mc_dev_project', 'mc_run', 'mc_build', 'mc_apply', 'mc_test', 'mc_new_project'].includes(n)))
    assert.deepEqual((await call('mc_block_state', { block: stair })).stair.ascent, [-1, 0, 0])
    assert((await raw('mc_block_state', { block: 'stone_brick_stairs[facing=up]' })).isError)
    assert((await raw('mc_world', { action: 'create', world, version: '26.1.2' })).isError)
    assert((await raw('mc_world', { action: 'create', world: '../other' })).isError)
    assert.equal((await call('mc_world', { action: 'create', world, title: '石砖小门楼', spawn: [2, 64, 7] })).revision, 0)
    assert((await raw('mc_world', { action: 'create', world })).isError)
    assert((await raw('mc_place_blocks', { world, revision: 0, edits: [{ at: location, block: stair }, { at: [0, 64, 0], block: 'missing_block' }] })).isError)
    assert.equal((await call('mc_world', { action: 'info', world })).revision, 0)
    const edits = [
      { from: [-4, 64, -1], to: [-3, 70, 1], block: 'stone_bricks' },
      { from: [3, 64, -1], to: [4, 70, 1], block: 'stone_bricks' },
      { from: [-4, 69, -2], to: [4, 69, 2], block: 'spruce_planks' },
      { from: [-5, 70, -2], to: [5, 70, 2], block: 'deepslate_tiles' },
      { at: location, block: stair }, { at: [-2, 65, 0], block: stair }, { at: [-3, 66, 0], block: stair }
    ]
    assert.equal((await call('mc_place_blocks', { world, revision: 0, edits })).revision, 1)
  })
  await session('server', async (_, call, raw) => {
    assert.deepEqual((await call('mc_world', { action: 'list' })).worlds.map(w => [w.id, w.revision]), [[world, 1]])
    assert((await raw('mc_place_blocks', { world, revision: 0, edits: [{ at: location, block: 'air' }] })).isError)
    assert.equal((await call('mc_place_blocks', { world, revision: 1, edits: [{ at: [3, 68, 1], block: 'lantern' }] })).revision, 2)
    const result = await call('mc_check_blocks', { world, probes: [{ at: location, expect: 'stone_brick_stairs[facing=west]' }, { at: [-2, 65, 0], expect: 'stone_brick_stairs[facing=east]' }] })
    assert.deepEqual(result.mismatches.map(p => p.at), [[-2, 65, 0]])
    const preview = await raw('mc_map_preview', { world, from: [-5, 63, -2], to: [5, 70, 2], view: 'south' })
    png = Buffer.from(preview.content[0].data, 'base64'); assert.equal(png.toString('ascii', 1, 4), 'PNG')
    exported = await call('mc_world_export', { world, revision: 2 })
  })
  const bytes = await readFile(exported.path), files = new Map()
  for (let i = 0; bytes.readUInt32LE(i) === 0x04034b50;) {
    const size = bytes.readUInt32LE(i+18), length = bytes.readUInt16LE(i+26), start = i+30+length
    const contents = inflateRawSync(bytes.subarray(start, start+size))
    assert.equal(crc32(contents), bytes.readUInt32LE(i+14))
    files.set(bytes.toString('utf8', i+30, start), contents)
    i = start+size
  }
  assert.equal(readNbt(files.get(`${world}/level.dat`)).Data.DataVersion, 3955)
  const region = files.get(`${world}/region/r.-1.0.mca`)
  const offset = (region.readUInt32BE(31*4) >>> 8)*4096
  assert.equal(region[offset+4], 2)
  const chunk = readNbt(inflateSync(region.subarray(offset+5, offset+4+region.readUInt32BE(offset))))
  const palette = chunk.sections.find(s => s.Y === 4).block_states.palette
  assert(palette.some(s => s.Name === 'minecraft:stone_brick_stairs' && s.Properties.facing === 'west'))
  const mapMs = Math.round(performance.now() - started)
  const project = join(box, 'fabric')
  await mkdir(project); await writeFile(join(project, 'build.gradle'), '')
  await session('dev-server', async (rpc, call) => {
    assert.equal((await rpc('initialize')).serverInfo.name, 'inkstone-minecraft-dev')
    const list = (await rpc('tools/list')).tools.map(t => t.name)
    assert(list.includes('mc_build') && !list.includes('mc_world_export') && !list.includes('scene_create'))
    assert.equal((await call('mc_dev_project', { action: 'status' })).ready, false)
    assert.equal((await call('mc_dev_project', { action: 'bind', project })).source, 'binding')
  })
  await session('dev-server', async (_, call, raw) => {
    assert.equal((await call('mc_dev_project', { action: 'status' })).project, project)
    assert.match((await raw('mc_run', { action: 'status' })).content[0].text, /idle/)
  })
  if (process.env.MC_MAP_TEST_OUTPUT) {
    const output = resolve(process.env.MC_MAP_TEST_OUTPUT)
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'gatehouse.zip'), bytes, { flag: 'wx' })
    await writeFile(join(output, 'gatehouse-preview.png'), png, { flag: 'wx' })
  }
  console.log(`PASS: two offline MCP processes created, resumed and exported a gatehouse in ${mapMs} ms (scripted, no model); real Anvil/NBT, stairs, revision guard, PNG, separate Fabric tools and persisted binding`)
} finally { await rm(box, { recursive: true, force: true }) }
