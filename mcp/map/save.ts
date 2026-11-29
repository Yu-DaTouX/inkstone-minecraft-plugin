import { crc32, deflateRawSync, deflateSync, gzipSync } from 'node:zlib'
import { AIR, DATA_VERSION, VERSION, splitState } from './blocks.ts'

export type Pos = [number, number, number]
export const FLOOR = 63
export const MIN_Y = -64
export const MAX_Y = 319
export const ground = (y: number) => y === MIN_Y ? 'minecraft:bedrock' : y < FLOOR ? 'minecraft:stone' : y === FLOOR ? 'minecraft:grass_block[snowy=false]' : AIR

type Tag = [number, Buffer]
type RecordTag = Record<string, Tag>
const number = (size: number, write: (b: Buffer) => void) => { const b = Buffer.alloc(size); write(b); return b }
const str = (s: string) => {
  const out: number[] = []
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c && c < 128) out.push(c)
    else if (c < 2048) out.push(0xc0 | c >> 6, 0x80 | c & 63)
    else out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63)
  }
  const bytes = Buffer.from(out)
  return Buffer.concat([number(2, b => b.writeUInt16BE(bytes.length)), bytes])
}
const byte = (n: number): Tag => [1, number(1, b => b.writeInt8(n))]
const int = (n: number): Tag => [3, number(4, b => b.writeInt32BE(n))]
const long = (n: number): Tag => [4, number(8, b => b.writeBigInt64BE(BigInt(n)))]
const string = (s: string): Tag => [8, str(s)]
const list = (type: number, tags: Tag[]): Tag => [9, Buffer.concat([Buffer.from([type]), int(tags.length)[1], ...tags.map(([, data]) => data)])]
const compound = (tags: RecordTag): Tag => [10, Buffer.concat([...Object.entries(tags).map(([name, [type, data]]) => Buffer.concat([Buffer.from([type]), str(name), data])), Buffer.from([0])])]
const root = (tags: RecordTag) => Buffer.concat([Buffer.from([10, 0, 0]), compound(tags)[1]])
const strings = (values: string[]) => list(8, values.map(string))

function packed(values: ArrayLike<number>, bits: number): Tag {
  const slots = Math.floor(64 / bits)
  const count = Math.ceil(values.length / slots)
  const data = Buffer.alloc(count * 8)
  for (let i = 0; i < count; i++) {
    let value = 0n
    for (let j = 0; j < slots && i * slots + j < values.length; j++) value |= BigInt(values[i * slots + j]) << BigInt(j * bits)
    data.writeBigUInt64BE(value, i * 8)
  }
  return [12, Buffer.concat([int(count)[1], data])]
}

function level(title: string, spawn: Pos): Buffer {
  const flat = compound({ type: string('minecraft:flat'), settings: compound({ biome: string('minecraft:plains'), layers: list(10, [['bedrock', 1], ['stone', 127], ['grass_block', 1]].map(([id, height]) => compound({ block: string(`minecraft:${id}`), height: int(Number(height)) }))), features: byte(0), lakes: byte(0), structure_overrides: strings([]) }) })
  const noise = (name: string, biomeSource: Tag) => compound({ type: string('minecraft:noise'), biome_source: biomeSource, settings: string(`minecraft:${name}`) })
  const dimension = (name: string, generator: Tag) => compound({ type: string(`minecraft:${name}`), generator })
  const dims = { 'minecraft:overworld': dimension('overworld', flat), 'minecraft:the_nether': dimension('the_nether', noise('nether', compound({ type: string('minecraft:multi_noise'), preset: string('minecraft:nether') }))), 'minecraft:the_end': dimension('the_end', noise('end', compound({ type: string('minecraft:the_end') }))) }
  return gzipSync(root({ Data: compound({ DataVersion: int(DATA_VERSION), version: int(19133), Version: compound({ Name: string(VERSION), Id: int(DATA_VERSION), Snapshot: byte(0), Series: string('main') }), LevelName: string(title), GameType: int(1), allowCommands: byte(1), initialized: byte(1), Difficulty: byte(0), Time: long(0), DayTime: long(4000), LastPlayed: long(Date.now()), SpawnX: int(spawn[0]), SpawnY: int(spawn[1]), SpawnZ: int(spawn[2]), DragonFight: compound({ NeedsStateScanning: byte(1), DragonKilled: byte(0), PreviouslyKilled: byte(0) }), GameRules: compound({ spawnRadius: string('0'), doMobSpawning: string('false'), randomTickSpeed: string('0') }), DataPacks: compound({ Enabled: strings(['vanilla']), Disabled: strings([]) }), WorldGenSettings: compound({ seed: long(0), generate_features: byte(0), bonus_chest: byte(0), dimensions: compound(dims) }) }) }))
}

const biomes = compound({ palette: strings(['minecraft:plains']) })
function paletteState(state: string): Tag {
  const [id, props] = splitState(state)
  return compound({ Name: string(id), ...(Object.keys(props).length ? { Properties: compound(Object.fromEntries(Object.entries(props).map(([key, val]) => [key, string(val)]))) } : {}) })
}
function section(y: number, blocks?: string[]): Tag {
  const states = blocks ? [...new Set(blocks)] : y === -4 ? ['minecraft:bedrock', 'minecraft:stone'] : [ground(y * 16)]
  const palette = new Map(states.map((state, i) => [state, i]))
  const blockStates = { palette: list(10, states.map(paletteState)), ...(states.length > 1 ? { data: packed(blocks ? blocks.map(v => palette.get(v)!) : Array.from({ length: 4096 }, (_, i) => Number(i >= 256)), Math.max(4, Math.ceil(Math.log2(states.length)))) } : {}) }
  return compound({ Y: byte(y), block_states: compound(blockStates), biomes })
}
const baseSections = Array.from({ length: 24 }, (_, i) => section(i - 4, i - 4 === FLOOR >> 4 ? Array.from({ length: 4096 }, (_, j) => ground(FLOOR - 15 + (j >> 8))) : undefined))

function chunk(cx: number, cz: number, edits: [Pos, string][]): Buffer {
  const sections = new Map<number, string[]>()
  for (const [[x, y, z], block] of edits) {
    const sy = y >> 4
    let blocks = sections.get(sy)
    if (!blocks) { blocks = Array.from({ length: 4096 }, (_, i) => ground(sy * 16 + (i >> 8))); sections.set(sy, blocks) }
    blocks[((y & 15) << 8) + ((z & 15) << 4) + (x & 15)] = block
  }
  return deflateSync(root({ DataVersion: int(DATA_VERSION), xPos: int(cx), yPos: int(-4), zPos: int(cz), Status: string('minecraft:full'), LastUpdate: long(0), InhabitedTime: long(0), sections: list(10, baseSections.map((base, i) => sections.has(i - 4) ? section(i - 4, sections.get(i - 4)!) : base)), block_entities: list(10, []), block_ticks: list(10, []), fluid_ticks: list(10, []), structures: compound({ starts: compound({}), References: compound({}) }) }))
}

function zip(entries: [string, Buffer][]) {
  const files: Buffer[] = [], directory: Buffer[] = []
  let offset = 0, centralSize = 0
  for (const [path, bytes] of entries) {
    const filename = Buffer.from(path), compressed = deflateRawSync(bytes), checksum = crc32(bytes)
    const local = Buffer.alloc(30), central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt16LE(33, 12)
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26)
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); local.copy(central, 6, 4); central.writeUInt32LE(offset, 42)
    files.push(local, filename, compressed); directory.push(central, filename)
    offset += local.length + filename.length + compressed.length; centralSize += central.length + filename.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, ...directory, end])
}

export function exportSave(id: string, title: string, spawn: Pos, edits: Record<string, string>) {
  const chunks = new Map<string, [Pos, string][]>()
  chunks.set(`${spawn[0] >> 4},${spawn[2] >> 4}`, [])
  for (const [key, state] of Object.entries(edits)) {
    const pos = key.split(',').map(Number) as Pos
    const column = `${pos[0] >> 4},${pos[2] >> 4}`
    const list = chunks.get(column) ?? []
    list.push([pos, state]); chunks.set(column, list)
    if (chunks.size > 1024) throw new Error('导出最多涉及 1024 个有编辑的区块（含出生点）')
  }
  const regions = new Map<string, { header: Buffer; bodies: Buffer[]; sectors: number }>()
  for (const [key, blocks] of chunks) {
    const [cx, cz] = key.split(',').map(Number)
    const regionKey = `r.${cx >> 5}.${cz >> 5}.mca`
    const region = regions.get(regionKey) ?? { header: Buffer.alloc(8192), bodies: [], sectors: 2 }
    regions.set(regionKey, region)
    const nbt = chunk(cx, cz, blocks)
    const sectors = Math.ceil((nbt.length + 5) / 4096)
    const record = Buffer.alloc(sectors * 4096)
    record.writeUInt32BE(nbt.length + 1); record[4] = 2; nbt.copy(record, 5)
    region.header.writeUInt32BE(region.sectors * 256 + sectors, ((cz & 31) * 32 + (cx & 31)) * 4)
    region.sectors += sectors; region.bodies.push(record)
  }
  return { chunks: chunks.size, bytes: zip([[`${id}/level.dat`, level(title, spawn)], ...[...regions].map(([name, { header, bodies }]): [string, Buffer] => [`${id}/region/${name}`, Buffer.concat([header, ...bodies])])]) }
}
