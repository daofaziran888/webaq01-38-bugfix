import { listRows, refreshRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export const MODULE = 'lab'
export const ENTITY = '分析报告'
export const NAME = '分析报告'
export const OPERATION_TERM = "生成报告"
export const FIELDS = ["样本编号", "检测指标", "分析方法", "校准原件", "审核编号", "待办编号", "送审记录", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["样本编号", "检测指标", "分析方法"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"生成报告": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

// === 跨模块业务逻辑 ===

/** 获取分析报告对应样本的流转记录（消费者：lab→transfer） */
export function getTransferForLabSample(sampleCode: string): EntryRow[] {
  return listRows('transfer').filter((r) =>
    String(r['样品编号']).includes(sampleCode.substring(0, 6))
  )
}

/** 获取分析报告对应样本的水质原始记录（消费者：lab→water） */
export function getWaterRecordsForLabSample(sampleCode: string): EntryRow[] {
  return listRows('water').filter((r) =>
    String(r['登记编号']).includes(sampleCode.substring(1, 5))
  )
}

// === 分析报告 → 数据审核 ===

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function reportCode(labRow: EntryRow): string {
  return text(labRow['登记编号'])
}

function reportSample(labRow: EntryRow): string {
  return text(labRow['样本编号'])
}

function padId(id: number): string {
  return String(id).padStart(4, '0')
}

/** 审核记录与报告之间的关联标记，编号能据此对回原报告。 */
export function labReportTag(labRow: EntryRow): string {
  return `关联分析报告#${labRow.id}`
}

export function auditBelongsToLabReport(auditRow: EntryRow, labRow: EntryRow): boolean {
  const note = text(auditRow['附注'])
  if (note.includes(`关联分析报告#${labRow.id}`) || note.includes(`报告#${labRow.id}`)) return true
  const code = reportCode(labRow)
  if (code && note.includes(code)) return true
  // 兼容修复前生成的旧审核：附注里只写了样本编号。
  const sample = reportSample(labRow)
  return Boolean(sample && note.includes(sample))
}

/** 已经登记在审核清单里的、指向这份报告的审核记录。 */
export function findAuditForLabReport(labRow: EntryRow): EntryRow | null {
  return listRows('audit').find((row) => auditBelongsToLabReport(row, labRow)) ?? null
}

function identityOf(calRow: EntryRow): string {
  return text(calRow['登记编号']) || text(calRow['标样编号']) || `#${calRow.id}`
}

function calibrationCitation(labRow: EntryRow, calRow: EntryRow): string {
  return `采用校准原件 ${identityOf(calRow)}`
}

/**
 * 报告所凭的校准原件。来源有两种：报告附注里点名了某份原件（明示依据），
 * 或现场后到的校准记录在附注里指向这份报告（报告#编号 / 报告登记号 / 样本编号）。
 */
export function calibrationOriginalsForLabReport(labRow: EntryRow): EntryRow[] {
  const note = text(labRow['附注'])
  const code = reportCode(labRow)
  const sample = reportSample(labRow)
  return listRows('calibration').filter((calRow) => {
    const calCode = text(calRow['登记编号'])
    const calStd = text(calRow['标样编号'])
    if (calCode && note.includes(calCode)) return true
    if (calStd && note.includes(calStd)) return true
    const calNote = text(calRow['附注'])
    const pointsAtReport =
      calNote.includes(`报告#${labRow.id}`) ||
      calNote.includes(labReportTag(labRow)) ||
      (calNote.includes('校准原件') &&
        ((code && calNote.includes(code)) || (sample && calNote.includes(sample))))
    return pointsAtReport
  })
}

function selectedOriginal(labRow: EntryRow, candidates: EntryRow[]): EntryRow | null {
  const chosen = text(labRow['校准原件'])
  if (!chosen) return null
  return candidates.find((calRow) => identityOf(calRow) === chosen || text(calRow['标样编号']) === chosen) ?? null
}

type OriginalResolution =
  | { status: 'ready'; original: EntryRow | null; evidence: string }
  | { status: 'conflict'; evidence: string; candidates: EntryRow[] }

function resolveCalibrationOriginal(labRow: EntryRow): OriginalResolution {
  refreshRows()
  const candidates = calibrationOriginalsForLabReport(labRow)
  const distinct = new Map<string, EntryRow>()
  for (const calRow of candidates) distinct.set(identityOf(calRow), calRow)
  const unique = [...distinct.values()]

  const chosen = selectedOriginal(labRow, unique)
  if (chosen) {
    return { status: 'ready', original: chosen, evidence: calibrationCitation(labRow, chosen) }
  }
  const selection = text(labRow['校准原件'])
  if (selection) {
    return {
      status: 'conflict',
      evidence: `指定的校准原件 ${selection} 没有登记，待经办重新选定后补出`,
      candidates: unique,
    }
  }
  if (unique.length === 0) {
    return { status: 'ready', original: null, evidence: '未提交校准原件' }
  }
  if (unique.length === 1) {
    return { status: 'ready', original: unique[0], evidence: calibrationCitation(labRow, unique[0]) }
  }

  // 报告附注里只点名了其中一份原件，就算是有明示依据的送审。
  const explicitlyCited = unique.filter((calRow) => {
    const note = text(labRow['附注'])
    return note.includes(identityOf(calRow)) || note.includes(text(calRow['标样编号']))
  })
  if (explicitlyCited.length === 1) {
    return { status: 'ready', original: explicitlyCited[0], evidence: calibrationCitation(labRow, explicitlyCited[0]) }
  }

  return {
    status: 'conflict',
    evidence: `校准原件存在冲突：${unique.map(identityOf).join('、')}，待经办明确选定后补出待审`,
    candidates: unique,
  }
}

export type LabAuditOutcome = {
  /** 审核清单里是否已经有一笔可供领取的待审。 */
  ok: boolean
  /** 本次是否新建了审核记录。 */
  created: boolean
  /** 命中了已存在的审核记录（重开页面再点同一报告不会重复派发）。 */
  existing: boolean
  /** 附件冲突，审核暂不受理，原因已写进审核清单等待选定原件。 */
  held: boolean
  audit: EntryRow | null
  reason: string
}

function writeBackToLabReport(labRow: EntryRow, audit: EntryRow | null, reason: string): void {
  refreshRows()
  const rows = listRows(MODULE)
  const index = rows.findIndex((row) => Number(row.id) === Number(labRow.id))
  if (index < 0) return
  const updated: EntryRow = {
    ...rows[index],
    送审记录: reason,
  }
  if (audit) {
    updated['审核编号'] = text(audit['审核编号'])
    updated['待办编号'] = String(audit.id)
  }
  const next = [...rows]
  next[index] = updated
  saveRows(MODULE, next)
}

function buildAuditRow(
  labRow: EntryRow,
  id: number,
  evidence: string,
  accepted: boolean,
): EntryRow {
  return {
    id,
    status: accepted ? '待确认' : '草稿',
    pending: accepted,
    abnormal: false,
    审核编号: `AUDIT-${padId(id)}`,
    审核结论: accepted ? '待审核' : '待选定校准原件',
    审核日期: new Date().toISOString().slice(0, 10),
    登记编号: `AUDIT-${padId(id)}`,
    负责人: text(labRow['负责人']) || '审核组',
    生效版本: `v1.${id}`,
    附注: `${labReportTag(labRow)}；报告登记号 ${reportCode(labRow) || '未登记'}；样本 ${reportSample(labRow) || '未登记'}；${evidence}`,
  }
}

/**
 * 生成报告后送审：把送审结果写回数据审核清单。
 *
 * - 同一份报告只保留一笔审核；已经受理（待确认/已确认）的不再重复派发。
 * - 校准原件冲突且没有明示依据时，写一笔「待选定校准原件」的草稿作为暂不受理记录，
 *   经办选定原件后再由同一动作补出待审，不另起编号。
 */
export function submitLabReportForAudit(labRow: EntryRow): LabAuditOutcome {
  refreshRows()
  const rows = listRows(MODULE)
  const latest = rows.find((row) => Number(row.id) === Number(labRow.id)) ?? labRow

  if (latest.status !== '已确认') {
    const reason = `${ENTITY}#${latest.id} 还没有生成确认，不能送审`
    writeBackToLabReport(latest, null, reason)
    return { ok: false, created: false, existing: false, held: false, audit: null, reason }
  }

  const auditRows = listRows('audit')
  const linked = auditRows.find((row) => auditBelongsToLabReport(row, latest)) ?? null
  const resolution = resolveCalibrationOriginal(latest)
  const now = new Date().toISOString().slice(0, 10)

  if (linked && linked.status === '已确认') {
    const reason = `${ENTITY}#${latest.id} 已由审核 ${linked['审核编号']} 受理，不重复派发`
    writeBackToLabReport(latest, linked, reason)
    return { ok: true, created: false, existing: true, held: false, audit: linked, reason }
  }

  if (linked && linked.pending) {
    // 已有待审：新到的原件只补正依据，不另派一笔；后到的冲突也不把已派出的待审收回。
    const extra = resolution.status === 'conflict' ? `；${resolution.evidence}` : ''
    if (resolution.status === 'ready' && resolution.original) {
      const citation = calibrationCitation(latest, resolution.original)
      const currentNote = text(linked['附注'])
      const diverges = currentNote.includes('采用校准原件') && !currentNote.includes(citation)
      const refreshed: EntryRow = {
        ...linked,
        附注: `${labReportTag(latest)}；报告登记号 ${reportCode(latest) || '未登记'}；样本 ${reportSample(latest) || '未登记'}；${citation}${diverges ? '（经办已改选，原待审依据已更新）' : ''}`,
      }
      saveRows('audit', auditRows.map((row) => row.id === refreshed.id ? refreshed : row))
      const reason = diverges
        ? `${ENTITY}#${latest.id} 已有待审 ${linked['审核编号']}，经办改选校准原件 ${identityOf(resolution.original)}，已更新审核依据`
        : `${ENTITY}#${latest.id} 已有待审 ${linked['审核编号']}，本次仅补正附件依据，不重复派发`
      writeBackToLabReport(latest, refreshed, reason)
      return { ok: true, created: false, existing: true, held: false, audit: refreshed, reason }
    }
    const reason = `${ENTITY}#${latest.id} 已有待审 ${linked['审核编号']}，不重复派发${extra}`
    writeBackToLabReport(latest, linked, reason)
    return { ok: true, created: false, existing: true, held: false, audit: linked, reason }
  }

  if (resolution.status === 'conflict') {
    const audit = linked ?? buildAuditRow(latest, Math.max(0, ...auditRows.map((row) => Number(row.id) || 0)) + 1, resolution.evidence, false)
    const updated: EntryRow = {
      ...audit,
      status: '草稿',
      pending: false,
      abnormal: false,
      审核结论: '待选定校准原件',
      审核日期: now,
      附注: `${labReportTag(latest)}；报告登记号 ${reportCode(latest) || '未登记'}；样本 ${reportSample(latest) || '未登记'}；${resolution.evidence}`,
    }
    saveRows('audit', linked
      ? auditRows.map((row) => row.id === updated.id ? updated : row)
      : [...auditRows, updated])
    const reason = `${ENTITY}#${latest.id} 暂不受理：${resolution.evidence}`
    writeBackToLabReport(latest, updated, reason)
    return { ok: false, created: !linked, existing: Boolean(linked), held: true, audit: updated, reason }
  }

  if (linked) {
    // 之前暂不受理的那一笔，这次选定原件后原地补成待审。
    const refreshed: EntryRow = {
      ...linked,
      status: '待确认',
      pending: true,
      abnormal: false,
      审核结论: '待审核',
      审核日期: now,
      附注: `${labReportTag(latest)}；报告登记号 ${reportCode(latest) || '未登记'}；样本 ${reportSample(latest) || '未登记'}；${resolution.evidence}`,
    }
    saveRows('audit', auditRows.map((row) => row.id === refreshed.id ? refreshed : row))
    const reason = `${ENTITY}#${latest.id} 已补出待审 ${refreshed['审核编号']}`
    writeBackToLabReport(latest, refreshed, reason)
    return { ok: true, created: false, existing: false, held: false, audit: refreshed, reason }
  }

  const id = Math.max(0, ...auditRows.map((row) => Number(row.id) || 0)) + 1
  const audit = buildAuditRow(latest, id, resolution.evidence, true)
  saveRows('audit', [...auditRows, audit])
  const reason = `${ENTITY}#${latest.id} 已生成待审 ${audit['审核编号']}`
  writeBackToLabReport(latest, audit, reason)
  return { ok: true, created: true, existing: false, held: false, audit, reason }
}

/**
 * 生成分析报告后触发审核（写入者：lab→audit）。
 * 兼容旧调用：正常受理时返回审核记录；暂不受理时写回原因并返回 null。
 */
export function createAuditForLabReport(labRow: EntryRow): EntryRow | null {
  return submitLabReportForAudit(labRow).audit
}

/** 经办选定本次实际使用的校准原件，并把原来暂不受理的审核补出。 */
export function selectCalibrationOriginalForLabReport(
  labId: number,
  originalIdentity: string,
): LabAuditOutcome {
  refreshRows()
  const rows = listRows(MODULE)
  const index = rows.findIndex((row) => Number(row.id) === Number(labId))
  if (index < 0) {
    return { ok: false, created: false, existing: false, held: false, audit: null, reason: `没有找到编号为 ${labId} 的${ENTITY}` }
  }
  const updated: EntryRow = { ...rows[index], 校准原件: originalIdentity }
  const next = [...rows]
  next[index] = updated
  saveRows(MODULE, next)
  return submitLabReportForAudit(updated)
}
