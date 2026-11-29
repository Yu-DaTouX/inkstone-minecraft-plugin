import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createImage, encodePng } from '../../src/core/dev/png.ts'
import { image, type ToolDefinition, type ToolResult } from '../protocol.ts'
import { describeBlock, VERSION, version } from './blocks.ts'
import { exportSave, FLOOR, ground, MAX_Y, MIN_Y, type Pos } from './save.ts'

const ID = /^[a-z][a-z0-9_-]{0,39}$/
const LIMIT = 250_000
const MAX_CHUNKS = 1024
interface World { id: string; title: string; version: typeof VERSION; revision: number; spawn: Pos; blocks: Record<string, string> }
function id(value: unknown) {
  if (typeof value !== 'string' || !ID.test(value) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value)) throw new Error('世界 ID 需要以小写字母开头，可含数字、连字符和下划线，最长 40 字符')
  return value
}
function pos(value: unknown): Pos {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isInteger) || Math.abs(value[0]) > 29_999_983 || Math.abs(value[2]) > 29_999_983 || value[1] < MIN_Y || value[1] > MAX_Y) throw new Error(`坐标用 [x,y,z] 整数，Y=${MIN_Y}..${MAX_Y}`)
  return value as Pos
}
function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('需要对象参数')
  return x as Record<string, unknown>
}
function box(from: unknown, to: unknown) {
  const a = pos(from), b = pos(to)
  const min = a.map((v, i) => Math.min(v, b[i])) as Pos, max = a.map((v, i) => Math.max(v, b[i])) as Pos
  const size = min.map((v, i) => max[i] - v + 1)
  return { min, max, size, volume: size[0] * size[1] * size[2] }
}
function stateAt(w: World, p: Pos) { return w.blocks[p.join(',')] ?? ground(p[1]) }
function summary({ id, title, version, revision, spawn }: World) { return { id, title, version, revision, spawn } }
function result(value: Record<string, unknown>, png?: Buffer): ToolResult {
  const text = JSON.stringify(value)
  return { ...(png ? image(png, text) : { content: [{ type: 'text', text }] }), structuredContent: value }
}
function entries(dir: string) {
  try { return readdirSync(dir, { withFileTypes: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
}
function publish(folder: string, file: string, content: string | Buffer) {
  mkdirSync(folder, { recursive: true })
  const temp = join(folder, `.pending-${randomUUID()}`)
  try { writeFileSync(temp, content, { flag: 'wx' }); linkSync(temp, file) }
  finally { try { unlinkSync(temp) } catch {} }
}

const point = { type: 'array', minItems: 3, maxItems: 3, items: { type: 'integer' } }
const world = { type: 'string', description: 'mc_world 返回的工作世界 ID；换会话后仍可使用' }
const block = { type: 'string', description: '原版方块状态，如 stone_brick_stairs[facing=west,half=bottom]' }
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false })
const tool = (name: string, title: string, description: string, inputSchema: Record<string, unknown>, readOnly: boolean, run: (args: Record<string, unknown>) => ToolResult): ToolDefinition => ({ name, title, description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: false }, run: async (args) => run(args) })

export function createMapTools(root: string): ToolDefinition[] {
  const worlds = join(root, 'worlds'), output = join(root, 'exports')
  const revisions = (key: string) => entries(join(worlds, key)).filter(e => e.isFile() && /^\d+\.json\.gz$/.test(e.name)).map(e => Number(e.name.slice(0, -8))).sort((a, b) => b - a)
  const read = (key: string): World => {
    const [n] = revisions(key)
    if (n === undefined) throw new Error(`工作世界 ${key} 不存在；用 mc_world list 查看已有世界`)
    return JSON.parse(gunzipSync(readFileSync(join(worlds, key, `${n}.json.gz`))).toString()) as World
  }
  const save = (w: World) => {
    const folder = join(worlds, w.id)
    try { publish(folder, join(folder, `${w.revision}.json.gz`), gzipSync(JSON.stringify(w))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(w.revision === 0 ? `世界 ${w.id} 已存在，不覆盖` : '版本已变化；重新获取当前 revision 再修改')
      throw error
    }
  }
  const editSchema = obj({ at: point, from: point, to: point, block }, ['block'])
  const probeSchema = obj({ at: point, expect: block }, ['at'])
  return [
    tool('mc_world', '离线 Minecraft 工作世界', 'Minecraft Java 1.21.1 建地图：list 找回跨会话的工作世界；create 创建独立超平坦工作世界（地面 Y=63）；info 看 revision。无需安装 Minecraft、Java、Fabric 或 Gradle。不会修改真实存档。', obj({ action: { enum: ['list', 'create', 'info'] }, world, version: { const: VERSION }, title: { type: 'string' }, spawn: point }, ['action']), false, a => {
      version(a.version)
      if (a.action === 'list') return result({ version: VERSION, worlds: entries(worlds).filter(e => e.isDirectory() && ID.test(e.name) && revisions(e.name).length).map(e => summary(read(e.name))) })
      const key = id(a.world)
      if (a.action === 'info') return result(summary(read(key)))
      if (a.action !== 'create') throw new Error('action 必须是 list、create 或 info')
      const title = a.title ?? key
      if (typeof title !== 'string' || !title.trim() || title.length > 100 || /[\u0000-\u001f]/.test(title)) throw new Error('地图标题须为 1–100 字符，不能含控制字符')
      const spawn = a.spawn === undefined ? [0, FLOOR + 1, 0] as Pos : pos(a.spawn)
      const w: World = { id: key, title, version: VERSION, revision: 0, spawn, blocks: {} }
      save(w)
      return result(summary(w))
    }),
    tool('mc_block_state', '离线查询方块状态与楼梯朝向', '直接查 Minecraft Java 1.21.1 原版方块 ID、默认状态、合法 BlockState 属性和值，或验证完整状态。楼梯返回 facing/half 含义与上坡 XYZ；无需开游戏摆样。', obj({ block, version: { const: VERSION } }, ['block']), true, a => { version(a.version); return result(describeBlock(a.block)) }),
    tool('mc_place_blocks', '建图：批量放置方块、填充区域', '按顺序应用多条单点 at 或闭区间 from/to，含朝向等 BlockState；先验证整批，再原子保存新 revision。用 minecraft:air 清除。只编辑插件工作世界；不模拟重力、邻居更新或方块实体。', obj({ world, revision: { type: 'integer', minimum: 0 }, edits: { type: 'array', items: editSchema, minItems: 1, maxItems: 2048 } }, ['world', 'revision', 'edits']), false, a => {
      const w = read(id(a.world))
      if (a.revision !== w.revision) throw new Error(`版本已变化；当前 revision=${w.revision}`)
      if (!Array.isArray(a.edits) || !a.edits.length || a.edits.length > 2048) throw new Error('每批需要 1–2048 条编辑')
      let volume = 0
      const edits = a.edits.map(item => {
        const { at, from, to, block } = object(item)
        if (at !== undefined && (from !== undefined || to !== undefined)) throw new Error('at 与 from/to 二选一')
        const bounds = at === undefined ? box(from, to) : box(at, at)
        volume += bounds.volume
        if (volume > LIMIT) throw new Error(`每批最多处理 ${LIMIT} 格`)
        return { ...bounds, state: describeBlock(block).state }
      })
      const before = { ...w.blocks }
      for (const { min, max, state } of edits) for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) for (let x = min[0]; x <= max[0]; x++) {
        const key = `${x},${y},${z}`
        if (state === ground(y)) delete w.blocks[key]
        else w.blocks[key] = state
      }
      const keys = Object.keys(w.blocks)
      if (keys.length > LIMIT) throw new Error(`一个工作世界最多保存 ${LIMIT} 格改动`)
      const chunks = new Set([`${w.spawn[0] >> 4},${w.spawn[2] >> 4}`])
      for (const key of keys) {
        const [x, , z] = key.split(',').map(Number)
        chunks.add(`${x >> 4},${z >> 4}`)
        if (chunks.size > MAX_CHUNKS) throw new Error(`一个工作世界最多涉及 ${MAX_CHUNKS} 个编辑区块（含出生点）`)
      }
      const changed = keys.reduce((n, k) => n + Number(w.blocks[k] !== before[k]), 0) + Object.keys(before).reduce((n, k) => n + Number(!Object.hasOwn(w.blocks, k)), 0)
      if (changed) { w.revision++; save(w) }
      return result({ ...summary(w), changed })
    }),
    tool('mc_check_blocks', '回读方块与检查楼梯朝向', '批量读取世界坐标的实际方块状态；带 expect 的探针只返回失配坐标与实际/预期状态。expect 只比指定属性（不必填写默认值）。', obj({ world, probes: { type: 'array', items: probeSchema, minItems: 1, maxItems: 512 } }, ['world', 'probes']), true, a => {
      const w = read(id(a.world)), reads = [], mismatches = []
      if (!Array.isArray(a.probes) || !a.probes.length || a.probes.length > 512) throw new Error('每批需要 1–512 个探针')
      for (const item of a.probes) {
        const { at, expect } = object(item), p = pos(at), actual = stateAt(w, p)
        if (expect === undefined) reads.push({ at: p, actual })
        else {
          const { id, state } = describeBlock(expect)
          const specified = typeof expect === 'string' ? expect.match(/\[(.*)\]$/)?.[1]?.split(',') ?? [] : []
          const actualProps = actual.match(/\[(.*)\]$/)?.[1]?.split(',') ?? []
          if (actual.split('[')[0] !== id || !specified.every(part => actualProps.includes(part))) mismatches.push({ at: p, expect: specified.length ? state : id, actual })
        }
      }
      return result({ ...summary(w), checked: a.probes.length, reads, mismatches })
    }),
    tool('mc_map_preview', '预览局部方块正投影或截面', '离线返回工作世界小区域的彩色方块示意图和图例（非原版材质；楼梯朝向查 mc_check_blocks）。同一轴范围相等就是该层截面。每轴最多 128 格。', obj({ world, from: point, to: point, view: { enum: ['top', 'south', 'east'] } }, ['world', 'from', 'to', 'view']), true, a => {
      const w = read(id(a.world)), { min, max, size } = box(a.from, a.to)
      if (size.some(v => v > 128) || !['top', 'south', 'east'].includes(String(a.view))) throw new Error('预览每轴最多 128 格；view 为 top、south 或 east')
      const [u, v, depth] = a.view === 'top' ? [0, 2, 1] : a.view === 'south' ? [0, 1, 2] : [2, 1, 0]
      const scale = Math.min(16, Math.floor(768 / Math.max(size[u], size[v])))
      const png = createImage(size[u] * scale, size[v] * scale, [25, 30, 42, 255]), colors = new Map<string, string>()
      for (let j = 0; j < size[v]; j++) for (let i = 0; i < size[u]; i++) {
        const p: Pos = [...min]
        p[u] = a.view === 'top' ? min[u] + i : max[u] - i
        p[v] = a.view === 'top' ? min[v] + j : max[v] - j
        for (p[depth] = max[depth]; p[depth] >= min[depth]; p[depth]--) {
          const name = stateAt(w, p).split('[')[0]
          if (['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air'].includes(name)) continue
          const hash = [...name].reduce((n, ch) => (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0, 0)
          const rgb = [hash, hash >>> 8, hash >>> 16].map(n => 64 + (n & 127))
          colors.set(name, `#${Buffer.from(rgb).toString('hex')}`)
          for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) png.data.set([...rgb, 255], ((j * scale + dy) * png.width + i * scale + dx) * 4)
          break
        }
      }
      return result({ ...summary(w), view: a.view, from: min, to: max, legend: Object.fromEntries([...colors].slice(0, 100)), legend_truncated: colors.size > 100 }, encodePng(png))
    }),
    tool('mc_world_export', '导出可玩的 Minecraft Java 存档 ZIP', '离线导出 Minecraft Java 1.21.1 存档 ZIP，内含 level.dat 和 Anvil 区块。把 ZIP 解压到游戏 saves 目录即可打开；不启动游戏或修改现有存档。', obj({ world, revision: { type: 'integer', minimum: 0 } }, ['world', 'revision']), false, a => {
      const w = read(id(a.world))
      if (a.revision !== w.revision) throw new Error(`版本已变化；当前 revision=${w.revision}`)
      const { chunks, bytes } = exportSave(w.id, w.title, w.spawn, w.blocks)
      const path = join(output, `${w.id}-r${w.revision}-${randomUUID().slice(0, 8)}.zip`)
      publish(output, path, bytes)
      return result({ ...summary(w), path, chunks, bytes: bytes.length })
    })
  ]
}
