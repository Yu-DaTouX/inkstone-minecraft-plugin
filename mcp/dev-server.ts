import { join } from 'node:path'
import { launcherTool } from './launcher.ts'
import { dataDir, loadDevSettings } from '../src/core/dev/settings.ts'
import { serveStdio } from './protocol.ts'
import { createToolsWithExtras, McpContext } from './tools.ts'
import pkg from '../package.json' with { type: 'json' }

const INSTRUCTIONS = [
  '先分清目标：用户自己用启动器开的 Fabric 游戏 → mc_launcher list，再带同一 instance 查 status/screen/player/perf；不需要 project，不用 mc_run start。mc_run、mc_input、mc_apply 等只针对开发工程，不能操作 launcher 实例。用户想做离线地图则改用默认建图 MCP。',
  '仅用于 Fabric 模组开发和启动器只读观察，不用于普通建图。用 mc_dev_project status 查看当前绑定；需要时把用户指定的工程绑定一次，换会话可复用。开发客户端由 mc_run 启动。',
  '常规循环：改代码或资源 → mc_apply（热替换 / 资源重载 / 数据 /reload，必要时报告需要重启）→ mc_view 或 mc_command 验证 → 出错看 mc_logs。',
  '套路是「搭现场用命令，触发用输入与界面，再用查询和截图断言」：环境用 mc_command 或 mc_run 的 gamemode/difficulty/lang/time/weather 参数摆好，交互用 mc_input / mc_ui 真实按键点击，结果用 mc_inspect（含 what=player）、mc_chat、mc_perf、mc_view 连拍确认。要数坐标的界面截图加 grid（网格与刻度，和 mc_ui click 同一坐标系），盯目标用 mc_highlight，等条件用 mc_wait 而不是反复截图轮询。',
  '开发客户端必须用 JBR 启动以支持增强热替换；本机没有时第一次 mc_run start 会自动下载（约 100MB，只下一次），告知用户即可。',
  '看不懂贴图时用 mc_texture（放大 + 网格 + 调色板 + 像素字符图）；看游戏内效果用 mc_view target=item/block/screen。',
  '新建工程 mc_new_project；只编译诊断 mc_build；等一连串动作按顺序验证用 mc_script（会操作游戏），读聊天反馈 mc_chat，性能 mc_perf，放慢或单步用 mc_tick，结束后 reset。返回 operation_id 只查 mc_operation，不重复启动。mc_test 可能停止开发客户端。',
  '查 Minecraft 原版实现用 mc_source，名字对不上时用 mc_mapping。客户端语言等选项用 mc_options；测试用 mc_test；存档用 mc_world。详细规范见 inkstone-fabric-dev 技能。'
].join('\n')

const root = dataDir()
const settings = await loadDevSettings(join(root, 'settings.json'))
const context = new McpContext({
  bindingsDir: join(root, 'fabric-bindings'),
  runtimesDir: join(root, 'runtimes'),
  javaPaths: settings.extraJavaPaths,
  maxMemoryMb: settings.maxMemoryMb,
  log: (line) => process.stderr.write(`${line}\n`)
})
serveStdio([launcherTool(), ...await createToolsWithExtras(context)], { name: 'inkstone-minecraft-dev', version: pkg.version, instructions: INSTRUCTIONS })
