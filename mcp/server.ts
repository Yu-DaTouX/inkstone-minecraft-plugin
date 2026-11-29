import { join } from 'node:path'
import { dataDir } from '../src/core/dev/settings.ts'
import { serveStdio } from './protocol.ts'
import { createMapTools } from './map/tools.ts'
import { createSceneTools } from './scene/tools.mjs'
import pkg from '../package.json' with { type: 'json' }

const root = dataDir()
serveStdio([...createMapTools(join(root, 'map')), ...createSceneTools(join(root, 'scene3d-output'))], {
  name: 'inkstone-minecraft', version: pkg.version,
  instructions: 'Minecraft Java 1.21.1 离线建图：mc_world list 找回跨会话存档，或 create 新建；用 mc_block_state 查方块和楼梯朝向，mc_place_blocks 批量放置，mc_check_blocks 回读，mc_map_preview 看局部，mc_world_export 交付可玩的 ZIP。无需寻找 Minecraft 工程、Java 或 Gradle。scene_* 可以米为单位独立编辑 3D 构件和检查结构；预览和 .blend 导出需要 Blender，3D 场景暂不能自动转方块。Fabric 模组开发走单独的 inkstone-minecraft-dev MCP。'
})
