import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export type FileManifest = Record<string, string>

export interface ManifestDiff {
  changed: string[]
  added: string[]
  removed: string[]
}

async function walkFiles(root: string, dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkFiles(root, full, out)
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'))
  }
}

export async function scanManifest(roots: string[], filter: (path: string) => boolean = () => true): Promise<FileManifest> {
  const manifest: FileManifest = {}
  for (const root of roots) {
    if (!existsSync(root)) continue
    const files: string[] = []
    await walkFiles(root, root, files)
    await Promise.all(
      files.filter(filter).map(async (path) => {
        manifest[path] = createHash('sha1').update(await readFile(join(root, path))).digest('hex')
      })
    )
  }
  return manifest
}

export function diffManifest(before: FileManifest, after: FileManifest): ManifestDiff {
  const changed: string[] = []
  const added: string[] = []
  const removed: string[] = []
  for (const [path, hash] of Object.entries(after)) {
    if (!(path in before)) added.push(path)
    else if (before[path] !== hash) changed.push(path)
  }
  for (const path of Object.keys(before)) if (!(path in after)) removed.push(path)
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() }
}

export function isClassFile(path: string): boolean {
  return path.endsWith('.class')
}

export function classNameOf(path: string): string {
  return path.replace(/\.class$/, '')
}

export function findInRoots(roots: string[], path: string): string | null {
  for (const root of roots) {
    const full = join(root, path)
    if (existsSync(full)) return full
  }
  return null
}

export const METADATA_FILES = [/^fabric\.mod\.json$/, /\.mixins\.json$/, /\.accesswidener$/, /\.classtweaker$/, /^META-INF\//]

export interface ResourceChanges {
  assets: string[]
  data: string[]
  metadata: string[]
  other: string[]
}

export function classifyResources(paths: string[]): ResourceChanges {
  const result: ResourceChanges = { assets: [], data: [], metadata: [], other: [] }
  for (const path of paths) {
    if (METADATA_FILES.some((pattern) => pattern.test(path))) result.metadata.push(path)
    else if (path.startsWith('assets/')) result.assets.push(path)
    else if (path.startsWith('data/')) result.data.push(path)
    else result.other.push(path)
  }
  return result
}

const REGISTRATION_ASSETS: Array<{ pattern: RegExp; registry: 'item' | 'block' }> = [
  { pattern: /^assets\/([a-z0-9_.-]+)\/items\/([a-z0-9_./-]+)\.json$/, registry: 'item' },
  { pattern: /^assets\/([a-z0-9_.-]+)\/models\/item\/([a-z0-9_./-]+)\.json$/, registry: 'item' },
  { pattern: /^assets\/([a-z0-9_.-]+)\/blockstates\/([a-z0-9_./-]+)\.json$/, registry: 'block' }
]

export function registrationCandidates(addedPaths: string[]): Array<{ registry: 'item' | 'block'; id: string }> {
  const found = new Map<string, { registry: 'item' | 'block'; id: string }>()
  for (const path of addedPaths) {
    for (const { pattern, registry } of REGISTRATION_ASSETS) {
      const match = pattern.exec(path)
      if (!match || match[1] === 'minecraft') continue
      const id = `${match[1]}:${match[2]}`
      found.set(`${registry}|${id}`, { registry, id })
    }
  }
  return [...found.values()]
}

const LANG_FILE = /^assets\/[a-z0-9_.-]+\/lang\/[a-z_]+\.json$/
const LANG_REGISTRATION_KEY = /^(item|block)\.([a-z0-9_-]+)\.([a-z0-9_/]+)$/

export function isLangFile(path: string): boolean {
  return LANG_FILE.test(path)
}

export function langRegistrationCandidates(before: Iterable<string>, after: Iterable<string>): Array<{ registry: 'item' | 'block'; id: string }> {
  const known = new Set(before)
  const found = new Map<string, { registry: 'item' | 'block'; id: string }>()
  for (const key of after) {
    if (known.has(key)) continue
    const match = LANG_REGISTRATION_KEY.exec(key)
    if (!match || match[2] === 'minecraft') continue
    const registry = match[1] as 'item' | 'block'
    const id = `${match[2]}:${match[3]}`
    found.set(`${registry}|${id}`, { registry, id })
  }
  return [...found.values()]
}

const REGISTRY_CLASSES = ['net/minecraft/registry/Registry', 'net/minecraft/core/Registry', 'net/minecraft/registry/Registries', 'net/minecraft/core/registries/BuiltInRegistries']
const REGISTRATION_HOOKS = ['<clinit>', '<init>', 'onInitialize', 'onInitializeClient']

interface ConstantPool {
  utf8: string[]
  methodRefs: Array<{ owner: string; name: string }>
}

function readConstantPool(bytes: Buffer): { pool: ConstantPool; next: number } | null {
  if (bytes.length < 12 || bytes.readUInt32BE(0) !== 0xcafebabe) return null
  const count = bytes.readUInt16BE(8)
  const utf8: string[] = ['']
  const classNames = new Map<number, number>()
  const nameAndTypes = new Map<number, number>()
  const refs: Array<{ owner: number; name: number }> = []
  let cursor = 10
  for (let entry = 1; entry < count; entry++) {
    if (cursor >= bytes.length) return null
    const tag = bytes[cursor]
    if (tag === 0x01) {
      if (cursor + 3 > bytes.length) return null
      const length = bytes.readUInt16BE(cursor + 1)
      if (cursor + 3 + length > bytes.length) return null
      utf8[entry] = bytes.subarray(cursor + 3, cursor + 3 + length).toString('utf8')
      cursor += 3 + length
    } else if (tag === 0x07) {
      if (cursor + 3 > bytes.length) return null
      classNames.set(entry, bytes.readUInt16BE(cursor + 1))
      cursor += 3
    } else if (tag === 0x0c) {
      if (cursor + 5 > bytes.length) return null
      nameAndTypes.set(entry, bytes.readUInt16BE(cursor + 1))
      cursor += 5
    } else if (tag === 0x09 || tag === 0x0a || tag === 0x0b) {
      if (cursor + 5 > bytes.length) return null
      refs.push({ owner: bytes.readUInt16BE(cursor + 1), name: bytes.readUInt16BE(cursor + 3) })
      cursor += 5
    } else if (tag === 0x03 || tag === 0x04) {
      cursor += 5
      entry += tag === 0x03 ? 1 : 0
    } else if (tag === 0x11 || tag === 0x12 || tag === 0x08 || tag === 0x10) cursor += 3
    else if (tag === 0x05 || tag === 0x06) {
      cursor += 9
      entry += 1
    } else if (tag === 0x15) cursor += 4
    else return null
  }
  const methodRefs = refs.map((ref) => {
    const owner = classNames.get(ref.owner)
    const name = nameAndTypes.get(ref.name)
    return { owner: utf8[owner ?? 0] ?? '', name: utf8[name ?? 0] ?? '' }
  })
  return { pool: { utf8, methodRefs }, next: cursor }
}

export interface StaticInitializerScan {
  classes: string[]
  reasons: Array<{ reason: 'clinit'; detail: string }>
}

function registrationCalls(pool: ConstantPool): boolean {
  return pool.methodRefs.some((ref) => ref.name === 'register' && REGISTRY_CLASSES.some((name) => ref.owner === name || ref.owner.startsWith(`${name}$`)))
}

function methodNames(bytes: Buffer, pool: ConstantPool, cursor: number): string[] | null {
  cursor += 6
  if (cursor + 2 > bytes.length) return null
  const interfaces = bytes.readUInt16BE(cursor)
  cursor += 2 + interfaces * 2
  if (cursor + 2 > bytes.length) return null
  const fields = bytes.readUInt16BE(cursor)
  cursor += 2
  const skipAttributes = (from: number, total: number): number | null => {
    let at = from
    for (let index = 0; index < total; index++) {
      if (at + 6 > bytes.length) return null
      at += 6 + bytes.readUInt32BE(at + 2)
    }
    return at
  }
  for (let index = 0; index < fields; index++) {
    if (cursor + 8 > bytes.length) return null
    const attributes = bytes.readUInt16BE(cursor + 6)
    cursor += 8
    const next = skipAttributes(cursor, attributes)
    if (next === null) return null
    cursor = next
  }
  if (cursor + 2 > bytes.length) return null
  const total = bytes.readUInt16BE(cursor)
  cursor += 2
  const names: string[] = []
  for (let index = 0; index < total; index++) {
    if (cursor + 8 > bytes.length) return null
    const name = pool.utf8[bytes.readUInt16BE(cursor + 2)]
    if (name) names.push(name)
    const attributes = bytes.readUInt16BE(cursor + 6)
    cursor += 8
    const next = skipAttributes(cursor, attributes)
    if (next === null) return null
    cursor = next
  }
  return names
}

export function staticInitializerChanges(paths: string[], bytesOf: (path: string) => Buffer | null): StaticInitializerScan {
  const classes: string[] = []
  const statics: string[] = []
  for (const path of paths) {
    if (!isClassFile(path) || path.endsWith('module-info.class')) continue
    const bytes = bytesOf(path)
    if (!bytes) continue
    const read = readConstantPool(bytes)
      if (!read || !registrationCalls(read.pool)) continue
    const methods = methodNames(bytes, read.pool, read.next)
    if (!methods) continue
    const hooks = methods.filter((name) => REGISTRATION_HOOKS.includes(name))
    if (!hooks.length) continue
    classes.push(classNameOf(path))
    statics.push(`${classNameOf(path)}（${hooks.join('、')}）`)
  }
  return {
    classes,
    reasons: classes.length ? [{ reason: 'clinit', detail: `检测到类静态初始化或注册逻辑改动（<clinit>/onInitialize 不会重新执行），新增注册项必须重启客户端才会生效：${statics.join('、')}` }] : []
  }
}

export function mixinPackagesFrom(configs: Array<{ package?: unknown }>): string[] {
  return configs.map((config) => (typeof config.package === 'string' ? config.package.replaceAll('.', '/') + '/' : '')).filter(Boolean)
}

export function isMixinClass(className: string, packages: string[]): boolean {
  return packages.some((prefix) => className.startsWith(prefix))
}
