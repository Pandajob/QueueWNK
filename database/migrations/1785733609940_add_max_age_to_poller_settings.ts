import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * อายุสูงสุดของการแจ้งเตือนคิว
 *
 * ข้อความ "ได้คิว" ที่ไปถึงหลังผู้ป่วยมาหลายชั่วโมงทำให้สับสนมากกว่าไม่ได้รับเลย
 * เกิดสองแบบ: worker อ่าน HOSxP ไม่ได้ช่วงหนึ่งแล้วตามส่งย้อนหลังทีเดียว
 * (11 พ.ย. 2569 ส่ง 49 ข้อความตอน 19:55 ให้คนที่มาตั้งแต่ 12:08)
 * กับรายการที่ค้างช่วงงดส่งกลางคืนแล้วไปส่งตอน 07:00 (ต.ค. 536 ข้อความ ช้าเฉลี่ย 8 ชม.)
 *
 * 0 = ปิดการกันนี้
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('poller_settings', (table) => {
      table.integer('max_age_minutes').notNullable().defaultTo(60)
    })
  }

  async down() {
    this.schema.alterTable('poller_settings', (table) => {
      table.dropColumn('max_age_minutes')
    })
  }
}
