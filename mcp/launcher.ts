import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pidAlive } from '../src/core/dev/session.ts'
import { failure, image, text, type ToolDefinition } from './protocol.ts'

const pattern = /^(\d+)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const actions = ['status', 'player', 'perf', 'screen']
const setup = '请使用匹配游戏版本的新版 Inkstone Companion，并在启动器的 JVM 参数中加入 -Dinkstone.launcher.observe=true 后启动一次。未预装或未启用的游戏不能在运行中接入。'

export function launcherTool(dir = join(homedir(), '.inkstone', 'minecraft-observers')): ToolDefinition {
  async function record(id: string) {
    const match = pattern.exec(id)
    if (!match || !pidAlive(Number(match[1]))) throw new Error('实例未运行')
    const info = JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8'))
    if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || typeof info.token !== 'string' || !/^[a-f0-9]{64}$/.test(info.token) || typeof info.gameDir !== 'string') throw new Error('无效实例')
    return info as { port: number; token: string; gameDir: string }
  }
  return {
    name: 'mc_launcher', title: '观察已打开的 Fabric 启动器实例',
    description: `用户已经打开游戏时先 list，按实例目录选 instance，再 status 验证连接；screen 看当前画面，player 看角色，perf 看性能。多实例不自动选择。无须工程，不启动、停止或接管游戏；要编译或热替换请用开发工程工具。${setup}`,
    inputSchema: { type: 'object', properties: { action: { enum: ['list', ...actions] }, instance: { type: 'string', description: 'list 返回的完整实例 ID；除 list 外必填，每次显式指定。' } }, required: ['action'], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args) {
      if (args.action === 'list') {
        const instances = []
        let files: string[]
        try { files = await readdir(dir) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return failure('无法读取当前用户的实例登记目录'); files = [] }
        for (const file of files) {
          if (!file.endsWith('.json')) continue
          const id = file.slice(0, -5)
          try { instances.push({ instance: id, gameDir: (await record(id)).gameDir }) } catch { continue }
        }
        return { ...text(instances.length ? JSON.stringify(instances) : `没有已登记且进程仍在的实例。${setup}`), structuredContent: { instances } }
      }
      if (!actions.includes(String(args.action)) || typeof args.instance !== 'string') return failure('请先 list，然后显式传入 instance 和 status、player、perf 或 screen。')
      try {
        const info = await record(args.instance)
        const reply = await fetch(`http://127.0.0.1:${info.port}/observe/${args.action}`, { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(5000) })
        if (!reply.ok) return failure(`实例未能返回这项观察（HTTP ${reply.status}）；请确认游戏仍开着，玩家查询需先进入世界。`)
        if (args.action === 'screen') return reply.headers.get('content-type')?.startsWith('image/png') ? image(Buffer.from(await reply.arrayBuffer()), `启动器实例 ${args.instance}`) : failure('实例未返回 PNG')
        return text(JSON.stringify(await reply.json()))
      } catch { return failure('无法连接指定实例，请重新 list 并选择；不会自动连接其他游戏。') }
    }
  }
}
