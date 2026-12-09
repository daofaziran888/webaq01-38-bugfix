/**
 * 首次生成报告的送审回归：审核待办、冲突校准原件、重复派发与并发提交。
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { createEntry, listEntries, runAction } from '@/api/local-service'
import { allRows, refreshRows, saveRows } from '@/data/local-store'
import { SEED_ROWS } from '@/data/seed'
import type { EntryRow } from '@/data/types'
import {
  findAuditForLabReport,
  selectCalibrationOriginalForLabReport,
  submitLabReportForAudit,
} from '@/domain/lab'
import { getPendingAuditsForHandover } from '@/domain/handover'

function resetAllData(): void {
  // 报告链路的测试只关心本链路产生的审核/核查/待办，清空这三类记录避免示例数据干扰。
  saveRows('lab', SEED_ROWS['lab'].map((row) => ({ ...row })))
  saveRows('audit', [])
  saveRows('calibration', [])
  saveRows('handover', [])
  saveRows('transfer', SEED_ROWS['transfer'].map((row) => ({ ...row })))
  refreshRows()
}

function auditRows(): EntryRow[] {
  return allRows()['audit']
}

function labRow(id: number | string): EntryRow {
  return allRows()['lab'].find((row) => String(row.id) === String(id))!
}

/** 登记一份现场后到的校准原件，附注指向某份分析报告。 */
function arriveCalibration(id: number, code: string, note: string): EntryRow {
  const cal: EntryRow = {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    标样编号: `STD-${id}`,
    标样浓度: '100mg/L',
    核查结果: '合格',
    登记编号: code,
    负责人: '质控员',
    生效版本: `v1.${id}`,
    附注: note,
  }
  saveRows('calibration', [...allRows()['calibration'], cal])
  return cal
}

function newLabId(): number {
  return Math.max(0, ...allRows()['lab'].map((row) => Number(row.id) || 0)) + 1
}

beforeEach(() => resetAllData())

describe('首次生成报告即送审', () => {
  it('首次生成报告就写入一笔待审，审核清单能领到，编号对得上', () => {
    const id = newLabId()
    const values = {
      样本编号: 'FIRST-0001',
      检测指标: 'COD',
      分析方法: '重铬酸钾法',
      负责人: '分析师',
    }
    expect(createEntry('lab', values).ok).toBe(true)

    // 视图顺序：先执行动作拿到流转后的行，再跑副作用 —— 等价于 runAction 的返回值。
    const result = runAction('lab', id, '生成报告')
    expect(result.ok).toBe(true)
    expect(result.row?.status).toBe('已确认')

    const brokenOutcome = submitLabReportForAudit(result.row!)
    expect(brokenOutcome.ok).toBe(true)
    expect(brokenOutcome.created).toBe(true)
    expect(brokenOutcome.audit?.pending).toBe(true)

    const pending = getPendingAuditsForHandover()
    expect(pending).toHaveLength(1)

    const report = labRow(id)
    expect(report.status).toBe('已确认')
    expect(report['审核编号']).toBe(brokenOutcome.audit!['审核编号'])
    expect(report['待办编号']).toBe(String(brokenOutcome.audit!.id))
    expect(findAuditForLabReport(report)?.id).toBe(brokenOutcome.audit!.id)
  })

  it('旧提交不生效时报告留了可查原因，且不会被当成已审核', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'DRAFT-0001', 检测指标: 'BOD', 分析方法: '五日培养法' }).ok).toBe(true)

    // 还没有生成确认就送审：不产生待办，但原因可见。
    const outcome = submitLabReportForAudit(labRow(id))
    expect(outcome.ok).toBe(false)
    expect(outcome.audit).toBeNull()
    expect(labRow(id).status).not.toBe('已确认')
    expect(String(labRow(id)['送审记录'])).toContain('不能送审')
    expect(auditRows().filter((row) => row.pending)).toHaveLength(0)
  })
})

describe('校准原件冲突', () => {
  it('现场后到校准原件与报告所指不一致时，暂不受理并写明原因', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'CONFLICT-01', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    // 报告先登记了第一份原件
    arriveCalibration(10, 'CAL-0001', `用于报告#${id}`)

    const generated = runAction('lab', id, '生成报告')
    expect(generated.ok).toBe(true)
    const first = submitLabReportForAudit(generated.row!)
    expect(first.ok).toBe(true)
    expect(first.audit?.pending).toBe(true)
    expect(first.audit?.['附注']).toContain('CAL-0001')

    // 报告已保存但尚未形成待审的同时，现场又送来第二份原件
    saveRows('audit', allRows()['audit'].filter((row) => row.id !== first.audit!.id))
    arriveCalibration(11, 'CAL-0002', `用于报告#${id}`)
    saveRows('lab', allRows()['lab'].map((row) => row.id === id ? { ...row, 送审记录: '' } : row))

    const held = submitLabReportForAudit(labRow(id))
    expect(held.ok).toBe(false)
    expect(held.held).toBe(true)
    expect(held.audit?.pending).toBe(false)
    expect(String(held.audit?.['审核结论'])).toContain('待选定校准原件')
    expect(held.reason).toContain('冲突')
    expect(getPendingAuditsForHandover()).toHaveLength(0)
    // 暂不受理不是已审核
    expect(auditRows().filter((row) => row.status === '已确认')).toHaveLength(0)
  })

  it('经办选定原件后原地补出待审，不另起编号', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'CONFLICT-02', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    arriveCalibration(20, 'CAL-0010', `用于报告#${id}`)
    arriveCalibration(21, 'CAL-0011', `用于报告#${id}`)

    const held = submitLabReportForAudit(runAction('lab', id, '生成报告').row!)
    expect(held.held).toBe(true)
    const heldId = held.audit!.id
    expect(held.audit?.pending).toBe(false)

    const selected = selectCalibrationOriginalForLabReport(id, 'CAL-0011')
    expect(selected.ok).toBe(true)
    expect(selected.held).toBe(false)
    expect(selected.audit?.id).toBe(heldId)
    expect(selected.audit?.pending).toBe(true)
    expect(selected.audit?.['附注']).toContain('CAL-0011')
    expect(findAuditForLabReport(labRow(id))?.id).toBe(heldId)
  })

  it('报告附注明示引用了其中一份原件时，可以按明示依据补出待审', () => {
    const id = newLabId()
    expect(createEntry('lab', {
      样本编号: 'CONFLICT-03',
      检测指标: 'COD',
      分析方法: '重铬酸钾法',
      附注: '本次使用 CAL-0021 校准',
    }).ok).toBe(true)
    arriveCalibration(30, 'CAL-0020', `用于报告#${id}`)
    arriveCalibration(31, 'CAL-0021', `用于报告#${id}`)

    const outcome = submitLabReportForAudit(runAction('lab', id, '生成报告').row!)
    expect(outcome.ok).toBe(true)
    expect(outcome.held).toBe(false)
    expect(outcome.audit?.['附注']).toContain('CAL-0021')
  })

  it('已派出待审后经办改选另一份原件，审核依据随之更新但不重复派发', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'CONFLICT-04', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    arriveCalibration(40, 'CAL-0030', `用于报告#${id}`)

    const first = submitLabReportForAudit(runAction('lab', id, '生成报告').row!)
    expect(first.audit?.pending).toBe(true)
    expect(first.audit?.['附注']).toContain('CAL-0030')

    // 现场又到一份原件，经办选定后改用它
    arriveCalibration(41, 'CAL-0031', `用于报告#${id}`)
    const reselected = selectCalibrationOriginalForLabReport(id, 'CAL-0031')
    expect(reselected.created).toBe(false)
    expect(reselected.audit?.id).toBe(first.audit!.id)
    expect(reselected.audit?.pending).toBe(true)
    expect(reselected.audit?.['附注']).toContain('CAL-0031')
    expect(reselected.reason).toContain('改选')
    expect(getPendingAuditsForHandover()).toHaveLength(1)
  })
})

describe('重复点击与并发提交', () => {
  it('重开页面再点同一报告不会重复派发', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'REOPEN-01', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    const generated = runAction('lab', id, '生成报告')

    const first = submitLabReportForAudit(generated.row!)
    expect(first.created).toBe(true)

    // 模拟另一个页面/重开后的点击：从磁盘重新读到的同一份报告
    refreshRows()
    const second = submitLabReportForAudit(labRow(id))
    expect(second.created).toBe(false)
    expect(second.existing).toBe(true)
    expect(second.audit?.id).toBe(first.audit!.id)
    expect(getPendingAuditsForHandover()).toHaveLength(1)
  })

  it('已经接受的一次不被重复派发，即使报告又被改回已确认', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'ACCEPT-01', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    const generated = runAction('lab', id, '生成报告')
    const first = submitLabReportForAudit(generated.row!)

    // 审核人把这一笔审核受理完成
    runAction('audit', first.audit!.id, '提交审核')
    expect(auditRows().find((row) => row.id === first.audit!.id)?.status).toBe('已确认')

    // 报告再次以已确认状态送审
    saveRows('lab', allRows()['lab'].map((row) => row.id === id ? { ...row, status: '已确认' } : row))
    const again = submitLabReportForAudit(labRow(id))
    expect(again.created).toBe(false)
    expect(again.existing).toBe(true)
    expect(again.audit?.id).toBe(first.audit!.id)
    expect(String(again.reason)).toContain('不重复派发')
  })

  it('两个页面先后提交，只有一笔审核待办，登记号沿用原报告', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'PAIR-0001', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    const generated = runAction('lab', id, '生成报告')
    const originalCode = String(labRow(id)['登记编号'])

    // 页面 A 先提交
    const a = submitLabReportForAudit(generated.row!)
    // 页面 B 拿到的仍是同一份已确认报告（它自己的缓存里不知道 A 刚写过）
    refreshRows()
    const b = submitLabReportForAudit(generated.row!)

    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect(a.audit?.id).toBe(b.audit?.id)
    expect(getPendingAuditsForHandover()).toHaveLength(1)
    // 兼容已有报告登记号：审核仍指向原报告
    expect(findAuditForLabReport(labRow(id))?.id).toBe(a.audit!.id)
    expect(String(labRow(id)['登记编号'])).toBe(originalCode)
  })

  it('首次生成与重开点击在同一条链上，审核只被领取一次', () => {
    const id = newLabId()
    expect(createEntry('lab', { 样本编号: 'CHAIN-01', 检测指标: 'COD', 分析方法: '重铬酸钾法' }).ok).toBe(true)
    const generated = runAction('lab', id, '生成报告')
    submitLabReportForAudit(generated.row!)
    refreshRows()
    submitLabReportForAudit(labRow(id))

    const pending = getPendingAuditsForHandover()
    expect(pending).toHaveLength(1)
    const audit = pending[0]
    expect(String(audit['附注'])).toContain(`关联分析报告#${id}`)
    expect(labRow(id)['审核编号']).toBe(audit['审核编号'])
    expect(labRow(id)['待办编号']).toBe(String(audit.id))
    expect(listEntries('audit', {}).items.filter((row) => row.pending)).toHaveLength(1)
  })
})
