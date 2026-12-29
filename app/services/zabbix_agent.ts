import net from 'node:net'
import zlib from 'node:zlib'

/**
 * ถาม zabbix-agent แบบ passive check — ใช้หาพื้นที่ดิสก์ของเครื่องฐานข้อมูล
 *
 * ทำไมไม่อ่านผ่าน SQL: `information_schema.DISKS` ต้องมีสิทธิ์ FILE ซึ่งเปิดให้อ่าน
 * ไฟล์บนเครื่องได้ เราตั้งใจถือแค่ SELECT กับฐานโรงพยาบาล ส่วน agent ติดตั้งไว้
 * ทุกเครื่องอยู่แล้วสำหรับ Zabbix และตอบได้แค่ค่าที่ agent อนุญาต (system.run ปิดอยู่)
 *
 * เครื่องปลายทางต้องใส่ IP ของเราใน `Server=` ของ zabbix_agent2.conf
 * และเปิด firewall พอร์ต 10050 ให้ ไม่งั้นได้ `ECONNREFUSED`/`EHOSTUNREACH` หรือ
 * agent ตัดสายทิ้งเงียบ ๆ
 *
 * โปรโตคอล: "ZBXD" + flags 1 ไบต์ + ความยาว 4 ไบต์ + สำรอง 4 ไบต์ (little-endian)
 * แล้วตามด้วยข้อมูล ฝั่งขาไปส่ง key เป็นข้อความเฉย ๆ ก็ได้ แต่ใส่หัวด้วยตรงกว่า
 */

export const AGENT_PORT = 10050
const HEADER = Buffer.from('ZBXD')
const FLAG_COMPRESSED = 0x02
const FLAG_LARGE = 0x04

export class AgentError extends Error {}

export function encodeRequest(key: string) {
  const body = Buffer.from(key, 'utf8')
  const head = Buffer.alloc(13)
  HEADER.copy(head, 0)
  head.writeUInt8(0x01, 4)
  head.writeUInt32LE(body.length, 5)
  head.writeUInt32LE(0, 9)
  return Buffer.concat([head, body])
}

/** คืน null ถ้ายังได้ไม่ครบ */
export function decodeResponse(raw: Buffer): string | null {
  if (raw.length < 5) return null
  if (!raw.subarray(0, 4).equals(HEADER)) throw new AgentError('agent ตอบไม่ใช่โปรโตคอล Zabbix')

  const flags = raw.readUInt8(4)
  const large = (flags & FLAG_LARGE) !== 0
  const sizeBytes = large ? 8 : 4
  const headLength = 5 + sizeBytes * 2
  if (raw.length < headLength) return null

  const length = large ? Number(raw.readBigUInt64LE(5)) : raw.readUInt32LE(5)
  if (raw.length < headLength + length) return null

  let body = raw.subarray(headLength, headLength + length)
  if (flags & FLAG_COMPRESSED) body = zlib.inflateSync(body)

  const text = body.toString('utf8')
  if (text.startsWith('ZBX_NOTSUPPORTED')) {
    const reason = text.split('\0')[1] || 'agent ไม่รองรับค่านี้'
    throw new AgentError(reason)
  }
  return text
}

export function queryAgent(
  host: string,
  key: string,
  { port = AGENT_PORT, timeoutMs = 4000 }: { port?: number; timeoutMs?: number } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const chunks: Buffer[] = []
    let settled = false

    const finish = (error: Error | null, value?: string) => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve(value!)
    }

    socket.setTimeout(timeoutMs, () => finish(new AgentError(`agent ไม่ตอบภายใน ${timeoutMs} ms`)))
    socket.on('connect', () => socket.write(encodeRequest(key)))
    socket.on('data', (chunk) => {
      chunks.push(chunk)
      try {
        const value = decodeResponse(Buffer.concat(chunks))
        if (value !== null) finish(null, value)
      } catch (error) {
        finish(error)
      }
    })
    socket.on('end', () => {
      // agent ที่ไม่ได้อนุญาต IP เราจะตัดสายโดยไม่ตอบอะไร
      finish(
        new AgentError(
          chunks.length
            ? 'agent ตอบไม่ครบ'
            : `agent ไม่ยอมตอบ — ใส่ IP เราใน Server= ของ agent หรือยัง`
        )
      )
    })
    socket.on('error', (error: NodeJS.ErrnoException) => {
      finish(new AgentError(`ต่อ agent ไม่ได้ (${error.code ?? error.message})`))
    })
  })
}

export type DiskUsage = {
  mount: string
  totalBytes: number
  freeBytes: number
}

type FsEntry = { fsname?: string; bytes?: { total?: number; free?: number } }

/**
 * ดิสก์ที่ไฟล์ในโฟลเดอร์ `path` อยู่ — เลือก mount point ที่ยาวที่สุดที่ครอบ path นั้น
 *
 * แต่ละเครื่องแบ่งพาร์ทิชันไม่เหมือนกัน (.202 กับ .203 อยู่ใต้ /var ส่วน .212
 * แยก /var/lib/mysql) จึงถาม `vfs.fs.get` ทีเดียวได้ทุกพาร์ทิชันแล้วมาเลือกเอง
 */
export function pickMount(entries: FsEntry[], path: string): DiskUsage | null {
  const target = path.endsWith('/') ? path : `${path}/`
  let best: DiskUsage | null = null

  for (const entry of entries) {
    const mount = entry.fsname
    const total = Number(entry.bytes?.total)
    const free = Number(entry.bytes?.free)
    if (!mount || !Number.isFinite(total) || !Number.isFinite(free) || total <= 0) continue

    const prefix = mount.endsWith('/') ? mount : `${mount}/`
    if (!target.startsWith(prefix)) continue
    if (best && best.mount.length >= mount.length) continue

    best = { mount, totalBytes: total, freeBytes: free }
  }

  return best
}

export async function diskForPath(host: string, path: string, port = AGENT_PORT) {
  const raw = await queryAgent(host, 'vfs.fs.get', { port })

  let entries: FsEntry[]
  try {
    entries = JSON.parse(raw)
  } catch {
    throw new AgentError('อ่านผล vfs.fs.get ไม่ออก')
  }

  const disk = pickMount(Array.isArray(entries) ? entries : [], path)
  if (!disk) throw new AgentError(`ไม่พบพาร์ทิชันของ ${path}`)
  return disk
}

/** 137.9 GB / 1.2 TB */
export function formatBytes(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'

  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

export type MemoryUsage = {
  totalBytes: number
  availableBytes: number
}

export type SystemInfo = {
  /** เช่น `AlmaLinux 10.3 (Mauve Lion)` */
  os: string | null
  kernel: string | null
  memory: MemoryUsage | null
}

/**
 * ระบบปฏิบัติการ kernel และ RAM
 *
 * "RAM ที่ใช้" = total − available ไม่ใช่ total − free เพราะ Linux เอา RAM ว่าง
 * ไปทำ cache เสมอ ค่า free จึงต่ำตลอดจนดูเหมือนเต็ม ทั้งที่คืนได้ทันทีเมื่อต้องใช้
 * เครื่องฐานข้อมูลจะดูใช้ RAM เยอะเป็นปกติ เพราะ InnoDB buffer pool จองไว้ตั้งแต่เปิด
 */
export async function systemInfo(host: string, port = AGENT_PORT): Promise<SystemInfo> {
  const [osRaw, totalRaw, availableRaw] = await Promise.all([
    queryAgent(host, 'system.sw.os.get', { port }),
    queryAgent(host, 'vm.memory.size[total]', { port }),
    queryAgent(host, 'vm.memory.size[available]', { port }),
  ])

  let os: string | null = null
  let kernel: string | null = null
  try {
    const parsed = JSON.parse(osRaw) as { product_name?: string; kernel?: string }
    os = parsed.product_name?.trim() || null
    kernel = parsed.kernel?.trim() || null
  } catch {
    throw new AgentError('อ่านผล system.sw.os.get ไม่ออก')
  }

  const total = Number(totalRaw)
  const available = Number(availableRaw)
  const memory =
    Number.isFinite(total) && total > 0 && Number.isFinite(available)
      ? { totalBytes: total, availableBytes: available }
      : null

  return { os, kernel, memory }
}
