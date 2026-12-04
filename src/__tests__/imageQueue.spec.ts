// 生圖的佇列（stores/imageQueue.ts）：同一個服務一次一張、前面還有幾張、取消排隊中的、出錯不擋後面的
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { isBusyError, queueText, useImageQueue } from '@/stores/imageQueue'

beforeEach(() => setActivePinia(createPinia()))

/** 一個可以從外面結束的工作 */
function deferred() {
  let resolve!: (v: string) => void
  let reject!: (e: Error) => void
  const promise = new Promise<string>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('image queue', () => {
  it('runs one at a time per service and tells how many are ahead', async () => {
    const q = useImageQueue()
    const a = deferred()
    const b = deferred()
    const started: string[] = []
    const pa = q.run('novelai', 'k:a', undefined, () => { started.push('a'); return a.promise })
    const pb = q.run('novelai', 'k:b', undefined, () => { started.push('b'); return b.promise })
    // 別的服務不用等
    const pc = q.run('comfyui', 'k:c', undefined, async () => { started.push('c'); return 'c' })
    await tick()
    expect(started).toEqual(['a', 'c'])
    expect(q.ahead('k:a')).toBeUndefined()
    expect(q.ahead('k:b')).toBe(1)
    a.resolve('A')
    expect(await pa).toBe('A')
    await tick()
    expect(started).toEqual(['a', 'c', 'b'])
    b.resolve('B')
    expect(await pb).toBe('B')
    expect(await pc).toBe('c')
    expect(q.size()).toBe(0)
  })

  it('drops a cancelled entry and keeps going after an error', async () => {
    const q = useImageQueue()
    const a = deferred()
    const pa = q.run('novelai', 'k:a', undefined, () => a.promise)
    const ctl = new AbortController()
    const pb = q.run('novelai', 'k:b', ctl.signal, async () => 'never')
    const pc = q.run('novelai', '1:@scene:r1#2', undefined, async () => 'C')
    await tick()
    // 一則日誌的插圖用整則的 key 也查得到
    expect(q.ahead('1:@scene:r1')).toBe(2)
    ctl.abort()
    await expect(pb).rejects.toThrow()
    expect(q.ahead('1:@scene:r1')).toBe(1)
    a.reject(new Error('boom'))
    await expect(pa).rejects.toThrow('boom')
    expect(await pc).toBe('C')
  })

  it('knows a busy rejection and writes the waiting text', () => {
    expect(isBusyError(new Error('NovelAI 回應 429：Concurrent generation is locked'))).toBe(true)
    expect(isBusyError(new Error('API key 錯誤'))).toBe(false)
    expect(queueText(0)).toBe('排隊中…')
    expect(queueText(2)).toContain('前面還有 2 張')
  })
})
