import { defineComponent, h, readonly, ref } from 'vue'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'

// 工作台只有「概览」与「某个业务模块」两种页面，用 History API 直接切换即可。
// 不引入整套路由库，首次打开分析报告时能少传输十几 KB 脚本，
// 但生成、送审入口仍然随首屏一起到达。

function moduleSegment(path: string): string {
  return path.replace(/^\/+/, '').split(/[?#]/)[0].split('/')[0]
}

function normalize(path: string): string {
  const segment = moduleSegment(path)
  return segment === '' ? '/' : `/${segment}`
}

const current = ref(normalize(typeof window === 'undefined' ? '/' : window.location.pathname))

export const routePath = readonly(current)

export function moduleKeyOf(path: string): string {
  const segment = moduleSegment(path)
  return segment === '' ? '' : decodeURIComponent(segment)
}

export function navigate(path: string): void {
  const next = normalize(path)
  if (next === current.value) return
  if (typeof window !== 'undefined') {
    window.history.pushState({ path: next }, '', next)
  }
  current.value = next
}

export function startRouteHistory(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('popstate', () => {
    current.value = normalize(window.location.pathname)
  })
}

/** 侧边导航链接：普通 <a>，点击后走本地的 History API。 */
export const RouterLink = defineComponent({
  name: 'RouterLink',
  props: { to: { type: String, required: true } },
  setup(props, { slots }) {
    return () =>
      h(
        'a',
        {
          href: props.to,
          class: ['nav-item', current.value === normalize(props.to) ? 'router-link-active' : ''],
          onClick: (event: MouseEvent) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            navigate(props.to)
          },
        },
        slots.default ? slots.default() : [],
      )
  },
})

/** 当前路径对应的页面。切换时整块重挂载，和原来按路径 key 的行为一致。 */
export const RouterView = defineComponent({
  name: 'RouterView',
  setup() {
    return () => {
      const path = current.value
      if (path === '/') return h(Overview, { key: path })
      return h(WorkbenchView, { key: path, moduleKey: moduleKeyOf(path) })
    }
  },
})

const router = { install: startRouteHistory }

export default router
