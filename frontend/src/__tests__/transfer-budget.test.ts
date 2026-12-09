/**
 * 首次打开分析报告的传输预算：生成/送审入口必须在首屏，且首屏脚本不超过 46200 B。
 * 这里在测试时真正构建一次，量的是压缩后的首屏脚本（app 主包 + preload helper）。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const BUDGET_BYTES = 46200
const frontendRoot = process.cwd()
const viteBin = join(frontendRoot, 'node_modules', '.bin', 'vite')

describe('分析报告首屏传输预算', () => {
  it('首屏脚本压缩后不超过 46200 B，且生成报告入口仍在首屏', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'enviro-build-'))
    try {
      execFileSync(viteBin, ['build', '--outDir', outDir, '--emptyOutDir'], {
        cwd: frontendRoot,
        // 必须按生产模式构建：测试进程里的 NODE_ENV=test 会拿到 Vue 的开发运行时，量出来不具可比性。
        env: { ...process.env, NODE_ENV: 'production' },
        stdio: 'pipe',
      })

      const assetsDir = join(outDir, 'assets')
      const firstLoad = readdirSync(assetsDir).filter(
        (name) => (name.startsWith('app-') || name.startsWith('preload-')) && name.endsWith('.js'),
      )
      expect(firstLoad.length).toBeGreaterThan(0)

      const bytes = firstLoad.reduce(
        (sum, name) => sum + gzipSync(readFileSync(join(assetsDir, name)), { level: 9 }).length,
        0,
      )
      expect(bytes).toBeLessThanOrEqual(BUDGET_BYTES)

      // 分析报告页面的生成/送审入口不能因为减包被拆掉
      const mainName = firstLoad.find((name) => name.startsWith('app-'))!
      const mainText = readFileSync(join(assetsDir, mainName), 'utf8')
      expect(mainText).toContain('生成报告')
      expect(mainText).toContain('关联分析报告')
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }, 120_000)
})
