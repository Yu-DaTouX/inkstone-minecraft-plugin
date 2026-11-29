import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { CompanionError } from '../src/core/dev/companion.ts'
import type { ApplyResult } from '../src/shared/dev-api.ts'
import { staticInitializerChanges } from '../src/core/dev/manifest.ts'
import { DevProject } from '../src/core/dev/runner.ts'
import { statePaths, writeJson } from '../src/core/dev/session.ts'
import { formatApply } from '../mcp/tools.ts'

let passed = 0
async function test(name: string, run: () => void | Promise<void>): Promise<void> {
  try {
    await run()
    passed += 1
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

const root = mkdtempSync(join(tmpdir(), 'inkstone-apply-test-'))

function u1(value: number): Buffer {
  return Buffer.from([value])
}

function utf8(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  return Buffer.concat([u1(1), u2(bytes.length), bytes])
}

function u2(value: number): Buffer {
  const head = Buffer.alloc(2)
  head.writeUInt16BE(value, 0)
  return head
}

function u4(value: number): Buffer {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(value, 0)
  return head
}

interface MethodSpec {
  name: string
}

function classFile(utf8s: string[], methods: MethodSpec[], callRegistry = true): Buffer {
  const pool: Buffer[] = []
  const index = new Map<string, number>()
  const add = (value: string): number => {
    const found = index.get(value)
    if (found) return found
    pool.push(utf8(value))
    const next = pool.length
    index.set(value, next)
    return next
  }
  const addClass = (name: string): number => {
    const utf8Index = add(name)
    const head = Buffer.alloc(2)
    head.writeUInt16BE(utf8Index, 0)
    pool.push(Buffer.concat([u1(7), head]))
    const next = pool.length
    return next
  }
  for (const value of utf8s) add(value)
  const className = addClass('dev/demo/Registered')
  const methodIndexes = methods.map((method) => add(method.name))
  const descriptor = add('()V')
  if (callRegistry) {
    const owner = addClass('net/minecraft/registry/Registry')
    const name = add('register')
    const nat = Buffer.alloc(4)
    nat.writeUInt16BE(name, 0)
    nat.writeUInt16BE(descriptor, 2)
    pool.push(Buffer.concat([u1(12), nat]))
    const ref = Buffer.alloc(4)
    ref.writeUInt16BE(owner, 0)
    ref.writeUInt16BE(pool.length, 2)
    pool.push(Buffer.concat([u1(10), ref]))
  }
  const classPart = Buffer.concat([u2(pool.length + 1), ...pool])
  const body = Buffer.concat(methods.map((_, position) => Buffer.concat([u2(0x0001), u2(methodIndexes[position]), u2(descriptor), u2(0)])))
  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(61),
    classPart,
    u2(0x0021),
    u2(className),
    u2(0),
    u2(0),
    u2(0),
    u2(methods.length),
    body
  ])
}

function png(width: number, height: number): Buffer {
  const crcTable = (() => {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
    return table
  })()
  const crc = (bytes: Buffer): number => {
    let value = 0xffffffff
    for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
    return (value ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'latin1')
    const checksum = Buffer.alloc(4)
    checksum.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'latin1'), data])), 0)
    return Buffer.concat([head, data, checksum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const row = Buffer.alloc(width * 4 + 1)
  for (let y = 0; y < height; y++) row.set([10, 20, 30, 255], 1 + y * 0)
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([row])))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const REGISTRY_CLASS = classFile(['net/minecraft/registry/Registry', 'register'], [{ name: 'onInitialize' }, { name: 'helper' }])
const HELPER_ONLY = classFile(['dev/demo/Helper', 'run', 'audit'], [{ name: 'run' }, { name: 'onInitialize' }, { name: 'log' }], false)
const INIT_ONLY = classFile(['net/minecraft/registry/Registry', 'register', 'runtime'], [{ name: 'build' }, { name: 'tick' }])

try {
  await test('静态注册扫描：认出启动期注册类，跳过普通工具类与无初始化的类', () => {
    const files = new Map<string, Buffer>([
      ['dev/demo/Registered.class', REGISTRY_CLASS],
      ['dev/demo/Helper.class', HELPER_ONLY],
      ['dev/demo/Builder.class', INIT_ONLY],
      ['dev/demo/Unknown.class', Buffer.from('not a class')]
    ])
    const scan = staticInitializerChanges([...files.keys()], (path) => files.get(path) ?? null)
    assert.deepEqual(scan.classes, ['dev/demo/Registered'])
    assert.equal(scan.reasons.length, 1)
    assert.equal(scan.reasons[0].reason, 'clinit')
    assert.match(scan.reasons[0].detail, /^检测到类静态初始化或注册逻辑改动（<clinit>\/onInitialize 不会重新执行），新增注册项必须重启客户端才会生效/)
    assert.match(scan.reasons[0].detail, /dev\/demo\/Registered（onInitialize）/)
    assert.deepEqual(staticInitializerChanges(['dev/demo/Helper.class'], () => HELPER_ONLY).classes, [])
    assert.deepEqual(staticInitializerChanges(['dev/demo/Missing.class'], () => null).reasons, [])
  })

  await test('静态注册扫描：<clinit> 也计入触发条件', () => {
    const withClinit = classFile(['net/minecraft/core/Registry', 'register'], [{ name: '<clinit>' }])
    const scan = staticInitializerChanges(['dev/demo/Blocks.class'], () => withClinit)
    assert.deepEqual(scan.classes, ['dev/demo/Blocks'])
    assert.match(scan.reasons[0].detail, /<clinit>/)
  })

  const session = {
    version: 1,
    pid: process.pid,
    startedAt: Date.now(),
    javaPath: 'java',
    jbr: true,
    enhanced: true,
    mixinAgent: true,
    jdwpPort: 1,
    token: 'tok',
    world: 'inkstone-test',
    minecraftVersion: '1.21.1',
    owner: process.pid,
    exitCode: null,
    stoppedAt: null,
    message: null,
    jbrHint: null
  }

  const project = async (name: string, logFile: string, port: number): Promise<{ project: DevProject; dirs: { classes: string; resources: string; working: string } }> => {
    const projectDir = join(root, name)
    const classes = join(projectDir, 'build', 'classes', 'java', 'main')
    const resources = join(projectDir, 'src', 'main', 'resources')
    const working = join(projectDir, 'run')
    await mkdir(classes, { recursive: true })
    await mkdir(resources, { recursive: true })
    await mkdir(working, { recursive: true })
    await writeFile(logFile, '[12:00:00] [Render thread/INFO] (Minecraft) 启动完成\n')
    const spec = {
      project: 'demo',
      projectDir,
      mainClass: 'dev.demo.Main',
      classpath: [],
      jvmArgs: [],
      args: [],
      workingDir: working,
      environment: {},
      javaLauncher: null,
      minecraftVersion: '1.21.1',
      gradleVersion: null,
      sourceSets: [{ name: 'main', classesDirs: [classes], resourcesDir: resources, sourceDirs: [join(projectDir, 'src', 'main', 'java')], classesTask: ':classes', resourcesTask: ':processResources' }]
    }
    await mkdir(statePaths(projectDir).dir, { recursive: true })
    await writeJson(statePaths(projectDir).spec, spec)
    await writeJson(statePaths(projectDir).session, { ...session, companionPort: port, logFile })
    const dev = new DevProject(projectDir, { runtimesDir: root, javaPaths: [] })
    dev.gradle = async (tasks: string[]) => ({ ok: true, output: 'BUILD SUCCESSFUL', durationMs: 3, tasks })
    return { project: dev, dirs: { classes, resources, working } }
  }

  const serve = async (routes: (path: string, body: Record<string, unknown>, reply: (status: number, value: unknown) => void) => void | Promise<void>): Promise<{ port: number; hits: string[]; close: () => void }> => {
    const hits: string[] = []
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      let raw = ''
      request.on('data', (chunk) => {
        raw += String(chunk)
      })
      request.on('end', () => {
        const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>
        hits.push(request.url ?? '')
        const reply = (status: number, value: unknown): void => {
          response.writeHead(status, { 'content-type': typeof value === 'string' ? 'image/png' : 'application/json' })
          response.end(typeof value === 'string' ? Buffer.from(value, 'base64') : JSON.stringify(value))
        }
        void routes(request.url ?? '', body, reply)
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const port = (server.address() as { port: number }).port
    return { port, hits, close: () => server.close() }
  }

  await test('mc_apply：/reload 期间新增的解析错误写进 notes', async () => {
    const logFile = join(root, 'reload-error.log')
    await mkdir(root, { recursive: true })
    const remote = await serve(async (path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: ['minecraft:stone'] })
      if (path === '/reload-resources') return reply(200, { reloaded: true })
      if (path === '/command') {
        await appendFile(logFile, '[12:00:05] [Render thread/WARN] (Minecraft) Couldn\'t parse data/mymod/recipe/broken.json: Failed to parse\n[12:00:06] [Render thread/INFO] (Minecraft) Reloading ResourceManager\n')
        return reply(200, { ok: true, output: ['Reloading!'] })
      }
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('reload-error', logFile, remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'data', 'mymod', 'recipe'), { recursive: true })
      await writeFile(join(dirs.resources, 'data', 'mymod', 'recipe', 'broken.json'), '{"type":"minecraft:crafting_shapeless"}')
      const result = await dev.apply()
      assert.equal(result.build.ok, true)
      assert.deepEqual(result.changedData, ['data/mymod/recipe/broken.json'])
      assert.equal(result.dataReloaded, true)
      assert.equal(result.notes.some((note) => note.startsWith('⚠️ 重载期间日志出现异常：')), true, result.notes.join('\n'))
      const note = result.notes.find((item) => item.startsWith('⚠️')) ?? ''
      assert.match(note, /Couldn't parse data\/mymod\/recipe\/broken\.json/)
      assert.doesNotMatch(note, /Reloading ResourceManager/)
    } finally {
      remote.close()
    }
  })

  await test('mc_apply：重载没有异常时不加噪音提示', async () => {
    const logFile = join(root, 'reload-clean.log')
    const remote = await serve(async (path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: ['mymod:stone'] })
      if (path === '/reload-resources') return reply(200, { reloaded: true })
      if (path === '/command') {
        await appendFile(logFile, '[12:00:07] [Render thread/INFO] (Minecraft) Loaded 43 recipes\n')
        return reply(200, { ok: true, output: ['Done'] })
      }
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('reload-clean', logFile, remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'data', 'mymod', 'recipe'), { recursive: true })
      await writeFile(join(dirs.resources, 'data', 'mymod', 'recipe', 'fine.json'), '{}')
      const result = await dev.apply()
      assert.equal(result.dataReloaded, true)
      assert.equal(result.notes.some((note) => note.includes('重载期间日志出现异常')), false, result.notes.join('\n'))
    } finally {
      remote.close()
    }
  })

  await test('mc_apply：只有 Java 注册代码时也报需要重启', async () => {
    const logFile = join(root, 'clinit.log')
    const remote = await serve((path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: [] })
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('clinit', logFile, remote.port)
      await dev.apply()
      await writeFile(join(dirs.classes, 'Registered.class'), REGISTRY_CLASS)
      const result = await dev.apply()
      assert.equal(result.restartNeeded, true, result.notes.join('\n'))
      assert.equal(result.hotswap?.restartReasons.some((item) => item.reason === 'clinit'), true, JSON.stringify(result.hotswap?.restartReasons))
      const text = formatApply(result)
      assert.match(text, /需要重启才能生效/)
      assert.match(text, /新增注册项必须重启客户端才会生效/)
      assert.equal(remote.hits.includes('/screenshot'), false)
    } finally {
      remote.close()
    }
  })

  await test('mc_apply：普通工具类改动不会误报重启', async () => {
    const logFile = join(root, 'helper.log')
    const remote = await serve((path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: [] })
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('helper', logFile, remote.port)
      await dev.apply()
      await writeFile(join(dirs.classes, 'Helper.class'), HELPER_ONLY)
      const result = await dev.apply()
      assert.equal(result.hotswap?.restartReasons.some((item) => item.reason === 'clinit'), false, JSON.stringify(result.hotswap?.restartReasons))
      assert.equal(formatApply(result).includes('新增注册项必须重启客户端才会生效'), false)
    } finally {
      remote.close()
    }
  })

  await test('mc_apply：资源改动仍走重载，宽截图缩放不涉及', async () => {
    const logFile = join(root, 'assets.log')
    const remote = await serve((path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: ['mymod:ruby'] })
      if (path === '/reload-resources') return reply(200, { reloaded: true })
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('assets', logFile, remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'assets', 'mymod', 'textures', 'item'), { recursive: true })
      await writeFile(join(dirs.resources, 'assets', 'mymod', 'textures', 'item', 'ruby.png'), png(4, 4))
      const result: ApplyResult = await dev.apply()
      assert.equal(result.resourcesReloaded, true)
      assert.deepEqual(result.changedAssets, ['assets/mymod/textures/item/ruby.png'])
      assert.equal(result.notes.some((note) => note.includes('重载期间日志出现异常')), false)
    } finally {
      remote.close()
    }
  })

  await test('重载失败时保留原有失败提示', async () => {
    const logFile = join(root, 'reload-fail.log')
    const remote = await serve((path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: [] })
      if (path === '/command') return reply(200, { ok: false, output: ['Unknown command'] })
      return reply(200, { reloaded: true })
    })
    try {
      const { project: dev, dirs } = await project('reload-fail', logFile, remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'data', 'mymod'), { recursive: true })
      await writeFile(join(dirs.resources, 'data', 'mymod', 'tags.json'), '{}')
      const result = await dev.apply()
      assert.equal(result.dataReloaded, false)
      assert.equal(result.notes.some((note) => note.startsWith('/reload 失败：')), true, result.notes.join('\n'))
    } finally {
      remote.close()
    }
  })

  await test('重载期间的异常最多贴 15 行，保留原始的 ERROR 上下文', async () => {
    const logFile = join(root, 'reload-many.log')
    const lines = Array.from({ length: 24 }, (_, index) => `[12:00:01] [Render thread/WARN] (Minecraft) Unable to load model mymod:item/broken_${index}`)
    const remote = await serve(async (path, _body, reply) => {
      if (path === '/registry') return reply(200, { ids: [] })
      if (path === '/command') {
        await appendFile(logFile, `${lines.join('\n')}\n`)
        return reply(200, { ok: true, output: ['Done'] })
      }
      return reply(404, { error: 'no route' })
    })
    try {
      const { project: dev, dirs } = await project('reload-many', logFile, remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'data', 'mymod'), { recursive: true })
      await writeFile(join(dirs.resources, 'data', 'mymod', 'tags.json'), '{}')
      const result = await dev.apply()
      const note = result.notes.find((item) => item.startsWith('⚠️ 重载期间日志出现异常：')) ?? ''
      assert.ok(note, result.notes.join('\n'))
      const shown = note.split('\n').slice(1)
      assert.equal(shown.length, 15)
      assert.equal(shown[0].includes('broken_0'), true, '按日志顺序取前 15 行')
      assert.equal(shown[14].includes('broken_14'), true)
      assert.equal(note.includes('broken_15'), false, '超出的行不贴')
      assert.equal(result.notes.some((item) => item.startsWith('/reload 失败：')), false)
    } finally {
      remote.close()
    }
  })

  await test('伴随 mod 请求失败会带上具体错误', async () => {
    const remote = await serve((_path, _body, reply) => reply(500, { error: 'reload exploded' }))
    try {
      const { project: dev, dirs } = await project('companion-fail', join(root, 'companion-fail.log'), remote.port)
      await dev.apply()
      await mkdir(join(dirs.resources, 'assets', 'mymod'), { recursive: true })
      await writeFile(join(dirs.resources, 'assets', 'mymod', 'icon.png'), png(2, 2))
      await assert.rejects(dev.apply(), /reload exploded/)
    } finally {
      remote.close()
    }
    assert.equal(new CompanionError(500, 'x').status, 500)
  })

  console.log(`✓ ${passed} 项通过`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
