import { DateTime } from 'luxon'

import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * ส่งเคส 506 ที่ระบบเห็นแล้วแต่ไม่เคยถึงกลุ่ม SRRT
 *
 *   docker compose exec -T web node ace cdcu:missed           ดูอย่างเดียว
 *   docker compose exec -T web node ace cdcu:missed --send    ส่งจริง
 *
 * ก่อน 0.5.8 ตัวเฝ้าระวังเช็ก throttle หลังบันทึกว่าเห็นเคสแล้ว เคสที่เข้ามาภายใน
 * ช่วงรวบส่งจึงหายเงียบ (ส.ค.–พ.ย. 2569 ราว 236 ราย) คำสั่งนี้หยิบเคสพวกนั้นมา
 * ผ่านตัวกรองชุดเดียวกับตัวเฝ้าระวัง แล้วส่งโดยติดป้ายชัดว่าเป็นเคสย้อนหลัง
 * ไม่ใช่เคสใหม่ ทุกเคสมีวันที่รายงานกำกับ
 *
 * ส่งสำเร็จแล้วบันทึก notified = 1 ที่ตัดออกด้วยตัวกรองบันทึก skip_reason
 * รันซ้ำจึงไม่ส่งเคสเดิมซ้ำ ไม่แตะ watermark ของตัวเฝ้าระวัง
 */
export default class CdcuMissed extends BaseCommand {
  static commandName = 'cdcu:missed'
  static description = 'ส่งเคส 506 ที่ตกหล่นไม่ถึงกลุ่ม โดยติดป้ายว่าเป็นเคสย้อนหลัง'
  static options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'ส่งเข้ากลุ่ม LINE จริง' })
  declare send: boolean

  async run() {
    const { CdcuSetting, NotifyGroup } = await import('#models/notify_system')
    const { CdcuWatcher, chunkCases, revealOf } = await import('#services/cdcu_watcher')
    const { dispatch } = await import('#services/notify_dispatcher')

    const settings = await CdcuSetting.current()
    const watcher = new CdcuWatcher()

    const svNumbers = await watcher.missedSvNumbers()
    if (!svNumbers.length) {
      this.logger.success('ไม่มีเคสที่ตกหล่น')
      return
    }

    const rows = await watcher.casesBySv(svNumbers)
    if (!rows) {
      this.logger.error('อ่านทะเบียน 506 จาก HOSxP ไม่ได้')
      this.exitCode = 1
      return
    }

    const filtered = await watcher.filterCases(rows, settings)
    if (!filtered) {
      this.logger.error('อ่านทะเบียน 506 จาก HOSxP ไม่ได้')
      this.exitCode = 1
      return
    }

    const { keep, skipped } = filtered
    const unwatched = rows.length - keep.length - skipped.length
    const missingInHosxp = svNumbers.length - rows.length

    this.logger.info(
      `ตกหล่น ${svNumbers.length} ราย · จะส่ง ${keep.length} · ตัวกรองตัด ${skipped.length}` +
        (unwatched ? ` · ไม่ได้เฝ้า ${unwatched}` : '') +
        (missingInHosxp ? ` · ไม่พบใน HOSxP แล้ว ${missingInHosxp}` : '')
    )

    const reasons = new Map<string, number>()
    for (const { reason } of skipped) {
      const key = reason.replace(/อายุ \d+ ปี/, 'อายุเกิน')
      reasons.set(key, (reasons.get(key) ?? 0) + 1)
    }
    for (const [reason, count] of reasons) this.logger.info(`  ตัด ${count} ราย: ${reason}`)

    if (!keep.length) {
      if (this.send) await this.#markSkipped(watcher, skipped)
      return
    }

    const dates = keep.map((row) => String(row.report_date ?? '').slice(0, 10)).filter(Boolean)
    const range = dates.length ? `${thaiDate(dates.sort()[0])} – ${thaiDate(dates.at(-1)!)}` : ''

    const reveal = revealOf(settings)
    const headingOf = (index: number, total: number, count: number) =>
      `📋 เคส 506 ย้อนหลังที่ระบบส่งตกหล่น ${count} ราย — ไม่ใช่เคสใหม่` +
      (range ? `\nรายงานช่วง ${range}` : '') +
      (total > 1 ? `\nข้อความที่ ${index + 1}/${total}` : '')

    // ซอยด้วยหัวที่ยาวที่สุดที่เป็นไปได้ ข้อความจริงจะสั้นกว่าเสมอ
    const chunks = chunkCases(keep, (part) =>
      watcher.buildMessage(part, reveal, {
        heading: headingOf(98, 99, part.length),
        showDate: true,
      })
    )
    const bodies = chunks.map((part, index) =>
      watcher.buildMessage(part, reveal, {
        heading: headingOf(index, chunks.length, part.length),
        showDate: true,
      })
    )

    for (const [index, body] of bodies.entries()) {
      this.logger.log('')
      this.logger.info(`— ข้อความที่ ${index + 1}/${bodies.length} (${chunks[index].length} ราย) —`)
      for (const line of body.split('\n')) this.logger.log(`  ${line}`)
    }
    this.logger.log('')

    if (!this.send) {
      this.logger.info(`รวม ${bodies.length} ข้อความ — ยังไม่ได้ส่ง ใส่ --send ถ้าจะส่งจริง`)
      return
    }

    const group = settings.groupId ? await NotifyGroup.find(settings.groupId) : null
    if (!group) {
      this.logger.error('ยังไม่ได้เลือกกลุ่ม LINE ในหน้า CDCU')
      this.exitCode = 1
      return
    }

    let sent = 0
    for (const [index, body] of bodies.entries()) {
      const outcome = await dispatch({
        groups: [group],
        body,
        source: 'cdcu',
        subject: `เคส 506 ย้อนหลังที่ตกหล่น ${chunks[index].length} ราย`,
      })

      if (outcome.sent) {
        sent++
        await watcher.markNotified(chunks[index].map((row) => row.sv_number))
      } else {
        this.logger.error(`ข้อความที่ ${index + 1} ส่งไม่สำเร็จ — รันใหม่ได้ เคสที่ส่งแล้วไม่ซ้ำ`)
      }
    }

    await this.#markSkipped(watcher, skipped)

    if (sent === bodies.length) {
      this.logger.success(`ส่งเข้ากลุ่ม "${group.name}" แล้ว ${sent} ข้อความ ${keep.length} ราย`)
    } else {
      this.logger.error(`ส่งได้ ${sent} จาก ${bodies.length} ข้อความ`)
      this.exitCode = 1
    }
  }

  async #markSkipped(
    watcher: InstanceType<typeof import('#services/cdcu_watcher').CdcuWatcher>,
    skipped: { row: import('#services/cdcu_watcher').SurveilRow; reason: string }[]
  ) {
    for (const { row, reason } of skipped) await watcher.markSkipped(row, reason)
  }
}

function thaiDate(iso: string) {
  const date = DateTime.fromISO(iso)
  return `${date.day}/${date.month}/${date.year + 543}`
}
