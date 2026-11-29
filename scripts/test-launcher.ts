import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launcherTool } from '../mcp/launcher.ts'

const dir = await mkdtemp(join(tmpdir(), 'mc-launcher-'))
const token = 'a'.repeat(64)
const server = createServer((req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${token}`)
  assert.equal(req.method, 'POST')
  if (req.url === '/observe/status') res.end(JSON.stringify({ minecraft: 'fixture' }))
  else if (req.url === '/observe/screen') { res.setHeader('content-type', 'image/png'); res.end(Buffer.from('fixture')) }
  else { res.writeHead(409); res.end() }
})
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const tool = launcherTool(dir)
  assert.deepEqual((await tool.run({ action: 'list' })).structuredContent, { instances: [] })
  const a = `${process.pid}-${randomUUID()}`, b = `${process.pid}-${randomUUID()}`
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  for (const id of [a, b]) await writeFile(join(dir, `${id}.json`), JSON.stringify({ port: address.port, gameDir: id, token }))
  const list = await tool.run({ action: 'list' })
  assert.equal((list.structuredContent?.instances as unknown[]).length, 2)
  assert.ok(!JSON.stringify(list).includes(token))
  assert.ok((await tool.run({ action: 'status' })).isError)
  assert.match((await tool.run({ action: 'status', instance: a })).content[0].text!, /fixture/)
  assert.equal((await tool.run({ action: 'screen', instance: a })).content[0].type, 'image')
  assert.ok((await tool.run({ action: 'player', instance: b })).isError)
  assert.ok((await tool.run({ action: 'stop', instance: a })).isError)
  await rm(join(dir, `${a}.json`))
  assert.ok((await tool.run({ action: 'status', instance: a })).isError)
  console.log('启动器实例：空列表、多实例、显式选择、状态、截图、失败和只读边界通过')
} finally {
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
}
