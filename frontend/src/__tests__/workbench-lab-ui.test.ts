/**
 * 分析报告页面的实际点击路径：首次生成报告必须在同一次点击后形成待审。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import WorkbenchView from '@/views/WorkbenchView.vue'
import { allRows, refreshRows, saveRows } from '@/data/local-store'

async function settle() {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 20))
  await flushPromises()
}

async function settleUntil(check: () => boolean) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await settle()
    if (check()) return
  }
}

describe('分析报告页面首屏', () => {
  beforeEach(() => {
    saveRows('lab', [])
    saveRows('audit', [])
    saveRows('calibration', [])
    refreshRows()
  })

  it('首次点击生成报告即出现一笔待审，报告与待办编号对得上', async () => {
    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'lab' }, attachTo: document.body })
    await settle()

    // 生成/审核入口随首屏到达
    expect(wrapper.find('[data-testid="open-create"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="export"]').exists()).toBe(true)

    await wrapper.find('[data-testid="open-create"]').trigger('click')
    await settle()
    await wrapper.find('[data-testid="create-样本编号"]').setValue('UI-0001')
    await wrapper.find('[data-testid="create-检测指标"]').setValue('COD')
    await wrapper.find('[data-testid="create-分析方法"]').setValue('重铬酸钾法')
    await wrapper.find('form.modal').trigger('submit')
    await settle()

    const reportId = Number(allRows()['lab'][0].id)
    await wrapper.find(`[data-testid="action-${reportId}-生成报告"]`).trigger('click')
    await settleUntil(() => allRows()['audit'].some((row) => row.pending))
    await settle()

    const pending = allRows()['audit'].filter((row) => row.pending)
    expect(pending).toHaveLength(1)

    const report = allRows()['lab'][0]
    expect(report.status).toBe('已确认')
    expect(report['审核编号']).toBe(pending[0]['审核编号'])
    expect(report['待办编号']).toBe(String(pending[0].id))
    expect(wrapper.find(`[data-testid="submit-note-${reportId}"]`).text()).toContain(String(pending[0]['审核编号']))
  })
})
