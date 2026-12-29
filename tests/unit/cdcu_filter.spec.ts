import { test } from '@japa/runner'

import { AFP_CODE, CdcuWatcher, chunkCases, skipReasonOf } from '#services/cdcu_watcher'
import type { SurveilRow } from '#services/cdcu_watcher'

const defaults = { afpMaxAge: 15, repeatDays: 30 }

test.group('ตัวกรองเคส 506 ก่อนแจ้งกลุ่ม', () => {
  test('AFP ผู้สูงอายุอัมพาตครึ่งซีกไม่แจ้ง', ({ assert }) => {
    // HN 0034875 วันที่ 19 พ.ย. 2569 — อายุ 73 ปี G81.1
    const reason = skipReasonOf({ code506: AFP_CODE, age_y: 73 }, defaults, 0)
    assert.equal(reason, 'AFP อายุ 73 ปี — แจ้งเฉพาะต่ำกว่า 15 ปี')
  })

  test('AFP เด็กแจ้งตามปกติ', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: AFP_CODE, age_y: 14 }, defaults, 0))
    assert.isNull(skipReasonOf({ code506: AFP_CODE, age_y: 0 }, defaults, 0))
  })

  test('อายุ 15 ปีพอดีไม่เข้านิยาม', ({ assert }) => {
    assert.isNotNull(skipReasonOf({ code506: AFP_CODE, age_y: 15 }, defaults, 0))
  })

  test('ไม่มีวันเกิดยังแจ้ง กันพลาดเด็กจริง', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: AFP_CODE, age_y: null }, defaults, 0))
  })

  test('mysql ส่งอายุมาเป็นสตริงก็ยังเทียบถูก', ({ assert }) => {
    const row = { code506: AFP_CODE, age_y: '73' as unknown as number }
    assert.isNotNull(skipReasonOf(row, defaults, 0))
  })

  test('โรคอื่นไม่ดูอายุ', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: 66, age_y: 80 }, defaults, 0))
  })

  test('ตั้งอายุ 0 = แจ้ง AFP ทุกอายุ', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: AFP_CODE, age_y: 73 }, { ...defaults, afpMaxAge: 0 }, 0))
  })

  test('คนเดิมโรคเดิมรายงานซ้ำในช่วงไม่แจ้ง', ({ assert }) => {
    // HN 0035459 ลง AFP 24 ต.ค. แล้วซ้ำ 18 พ.ย.
    const reason = skipReasonOf({ code506: 66, age_y: 30 }, defaults, 1)
    assert.equal(reason, 'รายงานโรคนี้ซ้ำภายใน 30 วัน')
  })

  test('ตั้ง 0 วัน = แจ้งทุกรายงาน', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: 66, age_y: 30 }, { ...defaults, repeatDays: 0 }, 3))
  })

  test('รายงานแรกของคนนั้นแจ้งตามปกติ', ({ assert }) => {
    assert.isNull(skipReasonOf({ code506: 66, age_y: 30 }, defaults, 0))
  })
})

function caseOf(sv: number, overrides: Partial<SurveilRow> = {}): SurveilRow {
  return {
    sv_number: sv,
    hn: '0000001',
    code506: 66,
    disease_name: 'ไข้เลือดออก',
    pdx: 'A90',
    report_date: '2026-09-05',
    vstdate: '2026-09-05',
    ptstat: '1',
    status_name: 'ยังรักษาอยู่',
    moo: '6',
    tambon: 'ตัวอย่าง',
    department: 'OPD',
    last_update: null,
    pname: 'นาย',
    fname: 'ทดสอบ',
    lname: 'ระบบ',
    mobile_phone: null,
    home_phone: null,
    age_y: 30,
    ...overrides,
  }
}

const hidden = { includeHn: false, includeName: false, includePhone: false }

test.group('ข้อความเคสย้อนหลัง', () => {
  test('หัวข้อความเปลี่ยนได้ และใส่วันที่รายงานทุกเคส', ({ assert }) => {
    const text = new CdcuWatcher().buildMessage([caseOf(1)], hidden, {
      heading: 'เคส 506 ย้อนหลัง — ไม่ใช่เคสใหม่',
      showDate: true,
    })

    assert.isTrue(text.startsWith('เคส 506 ย้อนหลัง — ไม่ใช่เคสใหม่\n'))
    assert.notInclude(text, 'ใหม่ 1 ราย')
    assert.include(text, 'รายงาน 5/9/69')
  })

  test('ข้อความปกติไม่มีวันที่ และหัวเหมือนเดิม', ({ assert }) => {
    const text = new CdcuWatcher().buildMessage([caseOf(1)], hidden)
    assert.include(text, 'เคสเฝ้าระวังโรค (506) ใหม่ 1 ราย')
    assert.notInclude(text, 'รายงาน 5/9/69')
  })

  test('ซอยเคสจำนวนมากให้ทุกข้อความไม่เกินเพดาน ไม่มีเคสหล่น', ({ assert }) => {
    const watcher = new CdcuWatcher()
    const rows = Array.from({ length: 150 }, (_, index) => caseOf(index + 1))
    const build = (part: SurveilRow[]) => watcher.buildMessage(part, hidden, { showDate: true })
    const chunks = chunkCases(rows, build)

    assert.isAbove(chunks.length, 1)
    assert.equal(chunks.flat().length, 150)
    for (const part of chunks) assert.isAtMost([...build(part)].length, 3800)
  })
})
