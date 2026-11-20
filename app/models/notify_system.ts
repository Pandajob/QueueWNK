import { DateTime } from 'luxon'
import { BaseModel, belongsTo, column, hasMany, manyToMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany, ManyToMany } from '@adonisjs/lucid/types/relations'
import { encryptedColumn } from '#models/encrypted_column'
import type { FlexBlock } from '#services/flex_builder'

/** คอลัมน์ json — ไดรเวอร์บางเวอร์ชันคืน string บางเวอร์ชันแปลงให้แล้ว */
const jsonColumn = {
  prepare: (value: unknown) => (value == null ? null : JSON.stringify(value)),
  consume: (value: unknown) => {
    if (value == null) return null
    return typeof value === 'string' ? JSON.parse(value) : value
  },
}

/** ช่วงเวลางดส่ง รองรับช่วงที่ข้ามเที่ยงคืน เช่น 21:00–07:00 */
export function isQuietAt(quietStart: string, quietEnd: string, now: DateTime) {
  const minutes = now.hour * 60 + now.minute
  const parse = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number)
    return h * 60 + m
  }

  const start = parse(quietStart)
  const end = parse(quietEnd)

  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end
}

// --- กลุ่ม LINE -------------------------------------------------------------

export class NotifyGroup extends BaseModel {
  static table = 'notify_groups'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare hcode: string | null

  @column()
  declare baseUrl: string

  @column(encryptedColumn)
  declare clientKey: string | null

  @column(encryptedColumn)
  declare secretKey: string | null

  @column()
  declare isActive: boolean

  /**
   * ปลายทางส่งการ์ด Flex ต่อให้จริงหรือไม่
   *
   * ปิดไว้แล้วเทมเพลตแบบการ์ดจะถูกส่งเป็นข้อความธรรมดาแทน ข้อมูลครบเหมือนกัน
   * แค่ไม่มีแถบกับสี — ดีกว่าส่งแล้วเงียบหายโดยที่ประวัติขึ้นว่าสำเร็จ
   */
  @column()
  declare supportsFlex: boolean

  @column()
  declare note: string | null

  @column.dateTime()
  declare lastTestedAt: DateTime | null

  @column()
  declare lastTestOk: boolean | null

  @column()
  declare lastTestError: string | null

  @column.dateTime()
  declare lastSentAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  get isUsable() {
    return this.isActive && !!this.clientKey && !!this.secretKey
  }
}

// --- ตั้งค่าแจ้งเตือนสถานะระบบให้ทีมงาน --------------------------------------

export class NotifyOpsSetting extends BaseModel {
  static table = 'notify_ops_settings'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare groupId: number | null

  @column()
  declare onError: boolean

  @column()
  declare onRecover: boolean

  @column()
  declare onSendFailure: boolean

  @column()
  declare onRestart: boolean

  @column()
  declare throttleMinutes: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyGroup, { foreignKey: 'groupId' })
  declare group: BelongsTo<typeof NotifyGroup>

  /** มีแถวเดียวเสมอ สร้างให้ถ้ายังไม่มี */
  static async current() {
    return (await this.first()) ?? (await this.create({}))
  }
}

// --- ชุดดึงข้อมูลจาก HOSxP ---------------------------------------------------

export class NotifyDataset extends BaseModel {
  static table = 'notify_datasets'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare key: string

  @column()
  declare name: string

  @column()
  declare description: string | null

  @column()
  declare sqlText: string

  @column()
  declare isEnabled: boolean

  @column.dateTime()
  declare lastRunAt: DateTime | null

  @column()
  declare lastRowCount: number | null

  @column()
  declare lastDurationMs: number | null

  @column(jsonColumn)
  declare lastColumns: string[] | null

  @column()
  declare lastError: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @hasMany(() => NotifyTemplate, { foreignKey: 'datasetId' })
  declare templates: HasMany<typeof NotifyTemplate>
}

// --- เทมเพลตข้อความ ----------------------------------------------------------

export class NotifyTemplate extends BaseModel {
  static table = 'notify_templates'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare key: string

  @column()
  declare name: string

  @column()
  declare datasetId: number | null

  @column()
  declare body: string

  @column()
  declare isEnabled: boolean

  /** text = ข้อความธรรมดา · flex = การ์ด */
  @column()
  declare messageType: 'text' | 'flex'

  @column()
  declare altText: string | null

  @column(jsonColumn)
  declare flexBlocks: FlexBlock[] | null

  @column()
  declare flexColor: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyDataset, { foreignKey: 'datasetId' })
  declare dataset: BelongsTo<typeof NotifyDataset>

  get blocks(): FlexBlock[] {
    return Array.isArray(this.flexBlocks) ? this.flexBlocks : []
  }
}

// --- ตารางเวลา ---------------------------------------------------------------

export type Frequency = 'daily' | 'weekly' | 'monthly'

/** index ตาม ISO weekday (จันทร์ = 1) ช่อง 0 ไม่ใช้ */
const THAI_WEEKDAY_SHORT = ['', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์']

export class NotifySchedule extends BaseModel {
  static table = 'notify_schedules'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare templateId: number

  @column()
  declare frequency: Frequency

  @column()
  declare runAt: string

  @column(jsonColumn)
  declare daysOfWeek: number[] | null

  @column()
  declare dayOfMonth: number | null

  @column()
  declare isEnabled: boolean

  @column.dateTime()
  declare lastRunAt: DateTime | null

  @column()
  declare lastStatus: string | null

  @column()
  declare lastError: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyTemplate, { foreignKey: 'templateId' })
  declare template: BelongsTo<typeof NotifyTemplate>

  @manyToMany(() => NotifyGroup, {
    pivotTable: 'notify_schedule_groups',
    pivotForeignKey: 'schedule_id',
    pivotRelatedForeignKey: 'group_id',
  })
  declare groups: ManyToMany<typeof NotifyGroup>

  /**
   * คำอธิบายรอบส่งแบบอ่านง่าย
   *
   * อยู่บน model ไม่ใช่ใน template เพราะต้องใช้ทั้งในหน้าเว็บและใน audit log
   * และตรรกะแบบนี้เขียนใน Edge แล้วอ่านยากกว่าที่ควร
   */
  get scheduleLabel() {
    if (this.frequency === 'daily') return `ทุกวัน ${this.runAt}`

    if (this.frequency === 'weekly') {
      const names = (this.daysOfWeek ?? []).map((day) => THAI_WEEKDAY_SHORT[day]).filter(Boolean)
      return names.length ? `ทุก${names.join(' ')} ${this.runAt}` : `รายสัปดาห์ ${this.runAt}`
    }

    return `ทุกวันที่ ${this.dayOfMonth ?? '-'} ของเดือน ${this.runAt}`
  }

  /**
   * ถึงรอบส่งหรือยัง
   *
   * เทียบแบบ "ผ่านเวลานัดของวันนี้แล้ว และยังไม่ได้ส่งของวันนี้" แทนการจับเวลาเป๊ะ
   * เพราะ worker อาจดับข้ามช่วงเวลานัดพอดี — แบบนี้พอฟื้นขึ้นมาจะยังส่งให้
   */
  isDue(now: DateTime) {
    if (!this.isEnabled) return false

    if (this.frequency === 'weekly') {
      const days = this.daysOfWeek ?? []
      if (!days.includes(now.weekday)) return false
    }

    if (this.frequency === 'monthly' && this.dayOfMonth !== now.day) return false

    const [hour, minute] = this.runAt.split(':').map(Number)
    const dueAt = now.set({ hour, minute, second: 0, millisecond: 0 })
    if (now < dueAt) return false

    // ส่งไปแล้วในรอบนี้หรือยัง
    return !this.lastRunAt || this.lastRunAt.setZone(now.zone) < dueAt
  }
}

// --- ประวัติการส่ง ------------------------------------------------------------

export type MessageSource = 'schedule' | 'manual' | 'ops' | 'cdcu' | 'dbsync' | 'vitals' | 'pc'
export type MessageStatus = 'sent' | 'failed' | 'skipped'

export class NotifyMessage extends BaseModel {
  static table = 'notify_messages'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare groupId: number | null

  @column()
  declare groupName: string

  @column()
  declare source: MessageSource

  @column()
  declare scheduleId: number | null

  @column()
  declare templateId: number | null

  @column()
  declare subject: string | null

  @column()
  declare body: string

  @column()
  declare status: MessageStatus

  @column()
  declare responseCode: number | null

  @column()
  declare error: string | null

  @column.dateTime()
  declare sentAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}

// --- ประวัติการแก้ไข ----------------------------------------------------------

export type AuditAction = 'create' | 'update' | 'delete' | 'send' | 'test' | 'toggle'

export class NotifyAuditLog extends BaseModel {
  static table = 'notify_audit_logs'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number | null

  @column()
  declare userEmail: string

  @column()
  declare action: AuditAction

  @column()
  declare entity: string

  @column()
  declare entityId: string | null

  @column()
  declare summary: string

  @column(jsonColumn)
  declare changes: Record<string, { from: unknown; to: unknown }> | null

  @column()
  declare ip: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}

// --- CDCU --------------------------------------------------------------------

export class CdcuSetting extends BaseModel {
  static table = 'cdcu_settings'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare isEnabled: boolean

  @column()
  declare groupId: number | null

  @column()
  declare watchAll: boolean

  @column(jsonColumn)
  declare watchedCodes: number[] | null

  @column()
  declare includeHn: boolean

  @column()
  declare includeName: boolean

  @column()
  declare includePhone: boolean

  @column()
  declare quietStart: string

  @column()
  declare quietEnd: string

  @column()
  declare throttleMinutes: number

  /** แจ้ง AFP เฉพาะอายุต่ำกว่าเท่านี้ 0 = ไม่กรอง */
  @column()
  declare afpMaxAge: number

  /** ไม่แจ้งคนเดิมโรคเดิมที่เคยรายงานภายในกี่วัน 0 = ไม่กรอง */
  @column()
  declare repeatDays: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyGroup, { foreignKey: 'groupId' })
  declare group: BelongsTo<typeof NotifyGroup>

  static async current() {
    return (await this.first()) ?? (await this.create({}))
  }

  isQuietNow(now = DateTime.now().setZone('Asia/Bangkok')) {
    return isQuietAt(this.quietStart, this.quietEnd, now)
  }

  watches(code506: number | null) {
    if (this.watchAll) return true
    if (code506 == null) return false
    return (this.watchedCodes ?? []).includes(code506)
  }
}

// --- แจ้งเตือนความดันโลหิตสูง ------------------------------------------------

export class VitalsSetting extends BaseModel {
  static table = 'vitals_settings'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare isEnabled: boolean

  @column()
  declare groupId: number | null

  @column()
  declare sysThreshold: number

  @column()
  declare diaThreshold: number

  @column()
  declare allDepartments: boolean

  @column(jsonColumn)
  declare departmentCodes: string[] | null

  @column()
  declare includeHn: boolean

  @column()
  declare includeName: boolean

  @column()
  declare includeAddress: boolean

  @column()
  declare includePhone: boolean

  /** ตัดคนที่เคยวินิจฉัย ICD-10 I10 ออก เหลือเฉพาะคนที่ยังไม่รู้ตัว */
  @column()
  declare excludeKnownHt: boolean

  /** เวลาส่งรายงานประจำวัน รูปแบบ HH:mm เวลาไทย */
  @column()
  declare sendAt: string

  @column.date()
  declare lastRunDate: DateTime | null

  @column.dateTime()
  declare lastRunAt: DateTime | null

  @column()
  declare lastRunNote: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyGroup, { foreignKey: 'groupId' })
  declare group: BelongsTo<typeof NotifyGroup>

  /**
   * ต้องอ่านกลับจากฐานหลังสร้าง ไม่งั้นค่าตั้งต้นที่ประกาศไว้ใน migration
   * จะเป็น undefined ทั้งหมดในรอบแรก
   *
   * สำคัญกับ sysThreshold/diaThreshold — undefined ในการเทียบ `bps >= undefined`
   * ได้ false เสมอ ผลคือเงียบสนิทโดยไม่มีอะไรฟ้องว่าผิด
   */
  static async current() {
    const existing = await this.first()
    if (existing) return existing

    const created = await this.create({})
    await created.refresh()
    return created
  }

  watches(dep: string | null) {
    if (this.allDepartments) return true
    if (!dep) return false
    return (this.departmentCodes ?? []).includes(dep)
  }
}

export class VitalsSeen extends BaseModel {
  static table = 'vitals_seen'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare vn: string

  @column()
  declare hn: string | null

  @column()
  declare bps: number | null

  @column()
  declare bpd: number | null

  @column()
  declare dep: string | null

  @column.date()
  declare vstdate: DateTime | null

  @column()
  declare notified: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}

export class CdcuSeen extends BaseModel {
  static table = 'cdcu_seen'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare svNumber: number

  /**
   * ระบุชื่อคอลัมน์เอง ด้วยเหตุผลเดียวกับ `PcSeen.icd10`
   *
   * Lucid จะแปลง `code506` เป็น `code_506` ซึ่งไม่มีอยู่จริง ค่าเลยเป็น undefined
   * เงียบ ๆ ตอนนี้ยังไม่มีใครอ่านค่านี้ผ่านโมเดล (หน้า CDCU อ่านจากแถวดิบของ HOSxP)
   * จึงยังไม่มีอาการ แต่ถ้าวันหลังมีคนเรียกใช้จะงงหาสาเหตุนาน
   */
  @column({ columnName: 'code506' })
  declare code506: number | null

  @column()
  declare diseaseName: string | null

  @column.date()
  declare reportDate: DateTime | null

  @column()
  declare notified: boolean

  /** เหตุที่ไม่แจ้งเข้ากลุ่ม null = ผ่านตัวกรอง */
  @column()
  declare skipReason: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}

// --- แจ้งเตือนผู้ป่วยกลุ่มประคับประคอง (Palliative Care) ---------------------

export class PcSetting extends BaseModel {
  static table = 'pc_settings'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare isEnabled: boolean

  @column()
  declare groupId: number | null

  /** แจ้งทันทีที่พบผู้ป่วยรายใหม่ */
  @column()
  declare notifyImmediate: boolean

  /** สรุปผู้ป่วยรายใหม่ของวันรวมเป็นข้อความเดียว */
  @column()
  declare notifyDaily: boolean

  /** เวลาส่งสรุปรายวัน รูปแบบ HH:mm เวลาไทย */
  @column()
  declare sendAt: string

  @column()
  declare allGroups: boolean

  @column(jsonColumn)
  declare groupCodes: string[] | null

  @column()
  declare lookbackDays: number

  @column()
  declare maxPerRun: number

  @column()
  declare includeHn: boolean

  @column()
  declare includeName: boolean

  @column()
  declare includeAddress: boolean

  @column()
  declare includePhone: boolean

  @column()
  declare excludeDead: boolean

  @column()
  declare seeded: boolean

  @column.dateTime()
  declare seededAt: DateTime | null

  @column.date()
  declare lastRunDate: DateTime | null

  @column.dateTime()
  declare lastRunAt: DateTime | null

  @column()
  declare lastRunNote: string | null

  /** รอบล่าสุดที่กวาดการมาโรงพยาบาลลง pc_visits */
  @column.dateTime()
  declare visitsSyncedAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => NotifyGroup, { foreignKey: 'groupId' })
  declare group: BelongsTo<typeof NotifyGroup>

  /**
   * ต้องอ่านกลับจากฐานหลังสร้าง ไม่งั้นค่าตั้งต้นใน migration จะเป็น undefined
   * ทั้งหมดในรอบแรก — บทเรียนเดียวกับ VitalsSetting
   */
  static async current() {
    const existing = await this.first()
    if (existing) return existing

    const created = await this.create({})
    await created.refresh()
    return created
  }

  /** เฝ้ากลุ่มโรคนี้อยู่ไหม */
  watches(key: string | null) {
    if (this.allGroups) return true
    if (!key) return false
    return (this.groupCodes ?? []).includes(key)
  }
}

export class PcSeen extends BaseModel {
  static table = 'pc_seen'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare hn: string

  @column()
  declare grp: string | null

  /**
   * ต้องระบุชื่อคอลัมน์เอง
   *
   * Lucid แปลงชื่อ property เป็น snake_case ให้อัตโนมัติ ซึ่ง `icd10` กลายเป็น
   * `icd_10` — ไม่ตรงกับชื่อคอลัมน์จริง ผลคือค่านี้ไม่ถูก select มาเลยและอ่านได้
   * เป็น undefined โดยไม่มี error ใด ๆ หน้าเว็บขึ้นขีดกลางเฉย ๆ ทั้งที่ในฐานมีค่า
   */
  @column({ columnName: 'icd10' })
  declare icd10: string | null

  @column.date()
  declare dxdate: DateTime | null

  @column()
  declare src: string | null

  @column()
  declare pname: string | null

  @column()
  declare fname: string | null

  @column()
  declare lname: string | null

  @column()
  declare addr: string | null

  @column()
  declare tel: string | null

  @column()
  declare hospsub: string | null

  @column()
  declare hospsubName: string | null

  @column()
  declare inDistrict: boolean

  @column()
  declare notified: boolean

  /** HOSxP บันทึกว่าเสียชีวิต — เติมโดยรอบกวาด pc_visits */
  @column.date()
  declare deathOn: DateTime | null

  @column()
  declare deathPlace: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}

/** การมาโรงพยาบาลของผู้ป่วยในทะเบียนประคับประคอง — กวาดจาก ovst ของ HOSxP */
export class PcVisit extends BaseModel {
  static table = 'pc_visits'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare hn: string

  @column()
  declare vn: string

  @column()
  declare an: string | null

  @column.date()
  declare vstdate: DateTime

  @column()
  declare vsttime: string | null

  @column()
  declare dept: string | null

  @column()
  declare kind: 'OPD' | 'IPD'

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
