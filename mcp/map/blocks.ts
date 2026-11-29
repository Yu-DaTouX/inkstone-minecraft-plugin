import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

export const VERSION = '1.21.1'
export const DATA_VERSION = 3955
export type State = [string, Record<string, string>]
const registry = JSON.parse(gunzipSync(readFileSync(new URL('./blocks-1.21.1.json.gz', import.meta.url))).toString()) as Record<string, [State[1], Record<string, string[]>]>
export const AIR = 'minecraft:air'
export const directions = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] } as const

export function version(value: unknown): void {
  if (value !== undefined && value !== VERSION) throw new Error(`离线建图目前只支持 Minecraft Java ${VERSION}`)
}

export function splitState(value: string): State {
  const [id, props] = value.split('[')
  return [id, props ? Object.fromEntries(props.slice(0, -1).split(',').map(pair => pair.split('='))) : {}]
}

export function describeBlock(value: unknown) {
  if (typeof value !== 'string' || value.length > 400 || !/^(?:minecraft:)?[a-z0-9_]+(?:\[[a-z0-9_]+=[a-z0-9_]+(?:,[a-z0-9_]+=[a-z0-9_]+)*\])?$/.test(value)) throw new Error('使用原版方块 ID 或方块状态，如 minecraft:stone_brick_stairs[facing=west]')
  const [id, overrides] = splitState(value.includes(':') ? value : `minecraft:${value}`)
  if (!Object.hasOwn(registry, id)) throw new Error(`Java ${VERSION} 没有方块 ${id}`)
  if (Object.keys(overrides).length !== (value.includes('[') ? value.split(',').length : 0)) throw new Error('方块状态属性重复')
  const [defaults, properties] = registry[id]
  for (const [key, val] of Object.entries(overrides)) {
    if (!Object.hasOwn(properties, key) || !properties[key].includes(val)) throw new Error(`${id} 不支持 ${key}=${val}；合法值：${Object.hasOwn(properties, key) ? properties[key].join(', ') : '无此属性'}`)
  }
  const resolved = { ...defaults, ...overrides }
  const pairs = Object.keys(resolved).sort().map(key => `${key}=${resolved[key]}`)
  const state = id + (pairs.length ? `[${pairs.join(',')}]` : '')
  const stair = id.endsWith('_stairs') ? {
    facing: '正放直楼梯的 facing 指向高侧，也就是上坡方向。转角的 shape 由相邻楼梯决定；写盘不模拟邻居更新。',
    half: 'bottom 为正常台阶，top 为倒置台阶。',
    ...(resolved.half === 'bottom' && resolved.shape === 'straight' ? { ascent: directions[resolved.facing as keyof typeof directions] } : {})
  } : undefined
  return { version: VERSION, id, state, defaults, properties, ...(stair ? { stair, directions } : {}) }
}
