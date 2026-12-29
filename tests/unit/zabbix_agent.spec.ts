import net from 'node:net'
import zlib from 'node:zlib'
import { test } from '@japa/runner'

import {
  decodeResponse,
  diskForPath,
  encodeRequest,
  formatBytes,
  pickMount,
  systemInfo,
} from '#services/zabbix_agent'
import {
  diskFreePercent,
  memoryLabel,
  memoryUsedPercent,
  shortKernel,
  shortOs,
  shortVersion,
  storageSummary,
  systemSummary,
} from '#services/db_sync_checker'

const GB = 2 ** 30

function frame(body: Buffer, flags = 0x01, reserved = 0) {
  const head = Buffer.alloc(13)
  head.write('ZBXD', 0)
  head.writeUInt8(flags, 4)
  head.writeUInt32LE(body.length, 5)
  head.writeUInt32LE(reserved, 9)
  return Buffer.concat([head, body])
}

/** agent ปลอมบนเครื่องเรา ตอบตามที่กำหนด แล้วจำ key ที่ถูกถาม */
async function fakeAgent(reply: (key: string) => Buffer | null) {
  const asked: string[] = []
  const server = net.createServer((socket) => {
    socket.once('data', (data) => {
      const key = data.subarray(13).toString('utf8')
      asked.push(key)
      const answer = reply(key)
      if (answer) socket.end(answer)
      else socket.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  return { port, asked, close: () => new Promise((resolve) => server.close(resolve)) }
}

const FS = [
  { fsname: '/', bytes: { total: 50 * GB, free: 30 * GB } },
  { fsname: '/var', bytes: { total: 803 * GB, free: 444 * GB } },
  { fsname: '/var/lib/mysql', bytes: { total: 300 * GB, free: 122 * GB } },
  { fsname: '/boot', bytes: { total: 1 * GB, free: 0.5 * GB } },
]

test.group('โปรโตคอล zabbix-agent', () => {
  test('หัวคำขอเป็น ZBXD + ความยาวแบบ little-endian', ({ assert }) => {
    const request = encodeRequest('vfs.fs.get')
    assert.equal(request.subarray(0, 4).toString(), 'ZBXD')
    assert.equal(request.readUInt8(4), 1)
    assert.equal(request.readUInt32LE(5), 10)
    assert.equal(request.subarray(13).toString(), 'vfs.fs.get')
  })

  test('ยังได้ไม่ครบคืน null รอข้อมูลต่อ', ({ assert }) => {
    const full = frame(Buffer.from('12345'))
    assert.isNull(decodeResponse(full.subarray(0, 10)))
    assert.isNull(decodeResponse(full.subarray(0, 15)))
    assert.equal(decodeResponse(full), '12345')
  })

  test('แตกข้อมูลที่บีบอัดมาได้', ({ assert }) => {
    const raw = Buffer.from('{"ok":true}')
    assert.equal(decodeResponse(frame(zlib.deflateSync(raw), 0x03, raw.length)), '{"ok":true}')
  })

  test('ค่าที่ agent ไม่รองรับกลายเป็น error พร้อมเหตุผล', ({ assert }) => {
    assert.throws(
      () => decodeResponse(frame(Buffer.from('ZBX_NOTSUPPORTED\0Unknown metric'))),
      'Unknown metric'
    )
  })
})

test.group('เลือกพาร์ทิชันของ datadir', () => {
  test('.212 แยก /var/lib/mysql ออกมาเอง', ({ assert }) => {
    assert.equal(pickMount(FS, '/var/lib/mysql/')?.mount, '/var/lib/mysql')
  })

  test('.202 กับ .203 อยู่ใต้ /var', ({ assert }) => {
    const disk = pickMount(FS.slice(0, 2), '/var/lib/mysql/')
    assert.deepEqual(disk, { mount: '/var', totalBytes: 803 * GB, freeBytes: 444 * GB })
  })

  test('ชื่อที่ขึ้นต้นเหมือนกันแต่คนละโฟลเดอร์ไม่นับ', ({ assert }) => {
    const disk = pickMount(
      [{ fsname: '/var/lib/my', bytes: { total: 1, free: 1 } }, FS[0]],
      '/var/lib/mysql'
    )
    assert.equal(disk?.mount, '/')
  })

  test('ไม่มีอะไรครอบเลยคืน null', ({ assert }) => {
    assert.isNull(pickMount([FS[3]], '/var/lib/mysql'))
  })
})

test.group('ถาม agent จริงผ่านเครือข่าย', () => {
  test('ถาม vfs.fs.get แล้วได้พาร์ทิชันที่ถูก', async ({ assert }) => {
    const agent = await fakeAgent(() => frame(Buffer.from(JSON.stringify(FS))))
    try {
      const disk = await diskForPath('127.0.0.1', '/var/lib/mysql/', agent.port)
      assert.deepEqual(agent.asked, ['vfs.fs.get'])
      assert.equal(disk.mount, '/var/lib/mysql')
      assert.equal(disk.freeBytes, 122 * GB)
    } finally {
      await agent.close()
    }
  })

  test('agent ที่ไม่ได้อนุญาต IP เราตัดสายเงียบ ๆ — บอกให้ไปแก้ Server=', async ({ assert }) => {
    const agent = await fakeAgent(() => null)
    try {
      await assert.rejects(() => diskForPath('127.0.0.1', '/var/lib/mysql', agent.port), /Server=/)
    } finally {
      await agent.close()
    }
  })
})

test.group('บรรทัดเวอร์ชัน ขนาดฐาน และดิสก์', () => {
  test('ตัดท้าย -MariaDB-log', ({ assert }) => {
    assert.equal(shortVersion('12.3.2-MariaDB-log'), 'MariaDB 12.3.2')
    assert.equal(shortVersion('10.6.18-MariaDB'), 'MariaDB 10.6.18')
    assert.isNull(shortVersion(null))
  })

  test('หน่วยอ่านง่าย', ({ assert }) => {
    assert.equal(formatBytes(148_082_000_000), '138 GB')
    assert.equal(formatBytes(1.5 * GB), '1.5 GB')
    assert.equal(formatBytes(null), '—')
  })

  test('ครบทั้งสามค่า', ({ assert }) => {
    const line = storageSummary({
      version: '12.3.2-MariaDB-log',
      dbSizeBytes: 148_082_000_000,
      disk: { mount: '/var', totalBytes: 803 * GB, freeBytes: 444 * GB },
      diskError: null,
    })
    assert.equal(line, 'MariaDB 12.3.2 · ฐาน 138 GB · ดิสก์ว่าง 444 GB / 803 GB (55.3%)')
  })

  test('ถามดิสก์ไม่ได้ก็บอกตรง ๆ', ({ assert }) => {
    const line = storageSummary({
      version: '12.3.2-MariaDB-log',
      dbSizeBytes: null,
      disk: null,
      diskError: 'ต่อ agent ไม่ได้ (EHOSTUNREACH)',
    })
    assert.equal(line, 'MariaDB 12.3.2 · ดิสก์: อ่านไม่ได้')
  })

  test('เปอร์เซ็นต์ว่าง', ({ assert }) => {
    assert.equal(diskFreePercent({ mount: '/', totalBytes: 300, freeBytes: 122 }), 40.7)
    assert.isNull(diskFreePercent(null))
  })
})

test.group('ระบบปฏิบัติการและ RAM', () => {
  test('ถาม agent ได้ชื่อระบบ kernel และ RAM', async ({ assert }) => {
    const answers: Record<string, string> = {
      'system.sw.os.get': JSON.stringify({
        product_name: 'AlmaLinux 10.3 (Mauve Lion)',
        kernel: '6.12.0-264.17.1.el10_3.x86_64',
      }),
      'vm.memory.size[total]': String(78 * GB),
      'vm.memory.size[available]': String(51 * GB),
    }
    const agent = await fakeAgent((key) =>
      frame(Buffer.from(answers[key] ?? 'ZBX_NOTSUPPORTED\0x'))
    )
    try {
      const info = await systemInfo('127.0.0.1', agent.port)
      assert.equal(info.os, 'AlmaLinux 10.3 (Mauve Lion)')
      assert.equal(info.kernel, '6.12.0-264.17.1.el10_3.x86_64')
      assert.deepEqual(info.memory, { totalBytes: 78 * GB, availableBytes: 51 * GB })
    } finally {
      await agent.close()
    }
  })

  test('ตัดชื่อรุ่นกับท้าย kernel ให้สั้น', ({ assert }) => {
    assert.equal(shortOs('Rocky Linux 8.10 (Green Obsidian)'), 'Rocky Linux 8.10')
    assert.equal(shortKernel('4.18.0-553.174.1.el8_10.x86_64'), '4.18.0-553.174.1')
    assert.equal(shortKernel('6.12.0-264.17.1.el10_3.x86_64'), '6.12.0-264.17.1')
  })

  test('RAM ที่ใช้นับจาก available ไม่ใช่ free', ({ assert }) => {
    const memory = { totalBytes: 124 * GB, availableBytes: 23 * GB }
    assert.equal(memoryUsedPercent(memory), 81)
    assert.equal(memoryLabel(memory), '101 GB / 124 GB (81%)')
  })

  test('บรรทัดสรุประบบ', ({ assert }) => {
    const line = systemSummary({
      os: 'AlmaLinux 10.3 (Mauve Lion)',
      kernel: '6.12.0-264.17.1.el10_3.x86_64',
      memory: { totalBytes: 78 * GB, availableBytes: 51 * GB },
      systemError: null,
    })
    assert.equal(line, 'AlmaLinux 10.3 · kernel 6.12.0-264.17.1 · RAM ใช้ 27.0 GB / 78.0 GB (35%)')
    assert.equal(
      systemSummary({ os: null, kernel: null, memory: null, systemError: 'agent ไม่ตอบ' }),
      'ระบบ/RAM: อ่านไม่ได้'
    )
  })
})
