import { test } from '@japa/runner'
import { DateTime } from 'luxon'

import {
  isHeldTooLong,
  isStaleVisit,
  minutesSinceLastCycle,
  visitTimeFromVn,
} from '#services/queue_poller'

const at = (iso: string) => DateTime.fromISO(iso, { zone: 'Asia/Bangkok' })

test.group('เวลามาถึงจาก vn', () => {
  test('vn เป็น YYMMDDHHMMSS ปี พ.ศ.', ({ assert }) => {
    assert.equal(visitTimeFromVn('691111120833')?.toISO(), at('2026-11-11T12:08:33').toISO())
  })

  test('รูปแบบไม่ตรงคืน null', ({ assert }) => {
    assert.isNull(visitTimeFromVn(''))
    assert.isNull(visitTimeFromVn('6911111208'))
    assert.isNull(visitTimeFromVn('691399120833'))
  })
})

test.group('รอบไล่ตามหลังอ่านคิวไม่ได้', () => {
  const now = at('2026-11-11T19:55:06')

  test('นับนาทีจากรอบที่สำเร็จล่าสุด', ({ assert }) => {
    assert.closeTo(minutesSinceLastCycle('2026-11-11T19:54:51.000+07:00', now), 0.25, 0.01)
    assert.closeTo(minutesSinceLastCycle('2026-11-11T13:04:45.000+07:00', now), 410.35, 0.01)
  })

  test('ไม่เคยรันหรืออ่านค่าไม่ออกถือว่านานไม่จำกัด', ({ assert }) => {
    assert.equal(minutesSinceLastCycle(null, now), Number.POSITIVE_INFINITY)
    assert.equal(minutesSinceLastCycle('ขยะ', now), Number.POSITIVE_INFINITY)
  })

  test('คนที่มาตั้งแต่ 12:08 ไม่ส่งย้อนหลังตอน 19:55', ({ assert }) => {
    // เหตุการณ์จริง 11 พ.ย. 2569
    assert.isTrue(isStaleVisit('691111120833', 60, now))
  })

  test('คนที่เพิ่งมาในชั่วโมงนี้ยังส่ง', ({ assert }) => {
    assert.isFalse(isStaleVisit('691111195220', 60, now))
    assert.isFalse(isStaleVisit('691111185600', 60, now))
  })

  test('ตั้ง 0 = ไม่กัน', ({ assert }) => {
    assert.isFalse(isStaleVisit('691111120833', 0, now))
  })

  test('vn อ่านไม่ออกไม่ถูกข้าม', ({ assert }) => {
    assert.isFalse(isStaleVisit('abc', 60, now))
  })
})

test.group('รายการที่ค้างส่ง', () => {
  const morning = at('2026-11-06T07:00:10')

  test('คิวที่เกิดช่วงงดส่งกลางคืนไม่ส่งตอนเช้า', ({ assert }) => {
    const heldSince = at('2026-11-05T22:54:51')
    assert.isTrue(isHeldTooLong('queue_notify', heldSince, 60, morning))
    assert.isTrue(isHeldTooLong('queue_near', heldSince, 60, morning))
    assert.isTrue(isHeldTooLong('queue_changed', heldSince, 60, morning))
  })

  test('คิวที่เกิดก่อน 07:00 ไม่นานยังส่ง', ({ assert }) => {
    assert.isFalse(isHeldTooLong('queue_notify', at('2026-11-06T06:30:00'), 60, morning))
  })

  test('การเตือนนัดหมายไม่นับ เพราะแจ้งล่วงหน้าเป็นวัน', ({ assert }) => {
    assert.isFalse(isHeldTooLong('appointment', at('2026-11-05T18:00:00'), 60, morning))
  })

  test('ตั้ง 0 = ไม่กัน', ({ assert }) => {
    assert.isFalse(isHeldTooLong('queue_notify', at('2026-11-05T22:54:51'), 0, morning))
  })
})
