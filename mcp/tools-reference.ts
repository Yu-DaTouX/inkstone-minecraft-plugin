import { failure, text, type ToolDefinition } from './protocol.ts'

const pair = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }
const isPair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n))

export function createReferenceTools(): ToolDefinition[] {
  return [{
    name: 'mc_reference_plan', title: '按俯视参考图标定建筑选区',
    description: '把正投影俯视图中手工标记的地标转换为世界 X/Z 格坐标。用图上 origin 和 axisEnd 定义世界 +X 方向，两锚点相距 length 个方块（含两端），+Z 为图中轴向顺时针 90 度。只生成蓝图，不识图、不写世界。',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', required: ['origin','axisEnd','length','worldOrigin','points'], properties: { origin: pair, axisEnd: pair, worldOrigin: pair, length: { type: 'integer', minimum: 2, maximum: 65536 }, points: { type: 'object', additionalProperties: pair, maxProperties: 4096 } } },
    run: async ({origin,axisEnd,worldOrigin,length,points}) => {
      if (!isPair(origin) || !isPair(axisEnd) || !isPair(worldOrigin) || !worldOrigin.every(Number.isSafeInteger) || typeof length !== 'number' || !Number.isInteger(length) || length < 2 || length > 65536 || !points || typeof points !== 'object' || Array.isArray(points)) return failure('需要有效的二维锚点、整数世界原点、2–65536 格的含端点长度和标记点字典')
      const dx=axisEnd[0]-origin[0], dz=axisEnd[1]-origin[1], norm=dx*dx+dz*dz
      const entries=Object.entries(points)
      if (!Number.isFinite(norm) || norm<=0 || !entries.length || entries.length>4096) return failure('标定轴不得为零，标记数量须为 1–4096')
      const projected: Record<string,number[]> = Object.create(null)
      for (const [id,p] of entries) {
        if (!isPair(p)) return failure(`无效参考点：${id}`)
        const x=p[0]-origin[0],z=p[1]-origin[1],k=(length-1)/norm
        const q=[worldOrigin[0]+Math.round((dx*x+dz*z)*k),worldOrigin[1]+Math.round((dx*z-dz*x)*k)]
        if (!q.every(Number.isSafeInteger)) return failure(`坐标溢出：${id}`)
        projected[id]=q
      }
      return text(JSON.stringify({ length, blocksPerReferenceUnit:(length-1)/Math.sqrt(norm), points:projected }))
    }
  }]
}
