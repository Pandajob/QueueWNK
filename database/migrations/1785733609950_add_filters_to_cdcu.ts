import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * ตัวกรองเคส 506 ก่อนแจ้งกลุ่ม SRRT
 *
 * ทะเบียน AFP (รหัส 65) ของ รพ. ปี 2569 มี 188 ราย ไม่มีเด็กต่ำกว่า 15 ปีเลย
 * ส่วนใหญ่เป็นผู้สูงอายุอัมพาตครึ่งซีก (G81.x) ที่ถูกลงซ้ำทุกครั้งที่มาตามนัด
 * กลุ่ม SRRT จึงได้ข้อความ "เคสเฝ้าระวังโรคใหม่" ที่ไม่ต้องสอบสวนเป็นประจำ
 *
 * - `afp_max_age`  แจ้ง AFP เฉพาะอายุต่ำกว่าเท่านี้ (นิยามเฝ้าระวังโปลิโอ) 0 = ไม่กรอง
 * - `repeat_days`  ไม่แจ้งคนเดิมโรคเดิมที่เพิ่งรายงานภายในกี่วัน 0 = ไม่กรอง
 * - `cdcu_seen.skip_reason` บอกในหน้า CDCU ว่าเคสไหนไม่ได้แจ้งเพราะอะไร
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('cdcu_settings', (table) => {
      table.integer('afp_max_age').notNullable().defaultTo(15)
      table.integer('repeat_days').notNullable().defaultTo(30)
    })

    this.schema.alterTable('cdcu_seen', (table) => {
      table.string('skip_reason', 255).nullable()
    })
  }

  async down() {
    this.schema.alterTable('cdcu_seen', (table) => {
      table.dropColumn('skip_reason')
    })

    this.schema.alterTable('cdcu_settings', (table) => {
      table.dropColumn('afp_max_age')
      table.dropColumn('repeat_days')
    })
  }
}
