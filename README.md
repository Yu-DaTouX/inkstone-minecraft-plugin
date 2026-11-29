# Inkstone Minecraft Plugin

[Inkstone（砚）](https://github.com/Yu-DaTouX/Inkstone) 的 Minecraft MCP 插件：默认离线建图，Fabric 模组开发单独启用。两套 MCP 工具同包发布。

## 安装

从砚的「设置 → 插件市场」安装。默认入口是 `mcp/server.ts`；可选 Fabric 入口是 `mcp/dev-server.ts`。在支持双入口的砚版本中，可在插件卡片启停 Fabric 开发工具；升级时可以保留旧的 Fabric 能力，后来仍可切换。其他 MCP 客户端可用 Node 24 直接运行相应入口。

## 离线建图

仅支持 Java 1.21.1、从超平坦工作世界开始。`mc_world` 创建或找回世界，`mc_block_state` 查合法状态与楼梯朝向，`mc_place_blocks` 批量写入，`mc_check_blocks` 核对局部状态，`mc_map_preview` 返回示意图，`mc_world_export` 生成存档 ZIP。把 ZIP 解压到 Minecraft 的 `saves` 后即可打开。工作世界和导出保存在插件数据目录的 `map` 下（可由 `INKSTONE_MC_DATA` 指定数据根目录），不依赖会话、Java、Fabric 或 Gradle。不读取或改写真实游戏存档。离线写入不模拟邻居更新或方块实体。

方块状态表从 Mojang Java 1.21.1 原版服务端（SHA-1 `59353fb40c36d304f2035d51e7d6e6baa98dc05c`）的 `net.minecraft.data.Main --reports` 生成，用 `node scripts/compact-block-report.mjs <blocks.json> mcp/map/blocks-1.21.1.json.gz` 保留方块 ID、合法属性与默认值。包内无游戏 JAR。

## 3D 构件编辑

同一 MCP 提供 `scene_create`、`scene_inspect`、`scene_edit`、`scene_query_structure`、`scene_preview` 和 `scene_export`。几何以米为单位，Z 轴向上、沿 X 拉伸；无需启动 Minecraft。结构查询按指定槽位和镜像规则报告局部异常。渲染和 `.blend` 导出需要 Blender（PATH 或 `SCENE3D_BLENDER` 指定可执行文件）。`SCENE3D_OUTPUT` 可指定输出目录；默认使用插件数据目录。场景和修改历史保存在进程内，退出前请导出。尚不支持转成 Minecraft 方块。

## Fabric 模组开发

用 `mc_dev_project status` 检查当前工作目录的绑定，按需把用户选定的工程绑定一次；后续会话复用。显式 `project` 和 `INKSTONE_MC_PROJECT` 优先。

```bash
npm run typecheck
npm test
```

伴随 mod 需要 JDK 25：

```bash
cd companion-mod && ./gradlew build
cd mc26 && ./gradlew build
```

推送 `v<版本>` 标签（与 `package.json` 版本一致）会构建伴随 mod 并发布 Release。

Minecraft 启动器另见 [inkstone-minecraft](https://github.com/Yu-DaTouX/inkstone-minecraft)。

## 许可

MIT
