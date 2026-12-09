import { describe, expect, it } from 'vitest'
import { CRIT_COLOR, PHYSICAL_COLOR, cuesFor, elementColor, unplayedHpDelta } from '@/fx/combatFx'
import type { TimelineEntry } from '@/engine/types'

const entry = (x: Partial<TimelineEntry>): TimelineEntry => ({ seq: 1, actor: 'a', action: '攻擊', result: 'success', ...x })

describe('戰鬥特效', () => {
  it('同一個目標的傷害用最高一段選擇飄字顏色與命中特效', () => {
    const cues = cuesFor(entry({
      target: 'e1',
      effects: [
        { type: 'damage', target: 'e1', amount: 3, element: '斬擊' },
        { type: 'damage', target: 'e1', amount: 5, element: '火焰' },
      ],
    }))
    expect(cues).toEqual([{ kind: 'damage', target: 'e1', amount: 8, color: elementColor('火焰'), damageTypeId: 'fire', crit: false, area: false }])
    expect(elementColor('斬擊')).toBe(PHYSICAL_COLOR)
  })

  it('鈍擊、穿刺與斬擊共用飄字顏色，各自保留特效類型', () => {
    const cues = cuesFor(entry({ effects: [
      { type: 'damage', target: 'e1', amount: 4, element: '鈍擊' },
      { type: 'damage', target: 'e2', amount: 4, element: '穿刺' },
      { type: 'damage', target: 'e3', amount: 4, element: '斬擊' },
    ] }))
    expect(cues).toMatchObject([
      { color: PHYSICAL_COLOR, damageTypeId: 'bludgeoning' },
      { color: PHYSICAL_COLOR, damageTypeId: 'piercing' },
      { color: PHYSICAL_COLOR, damageTypeId: 'slashing' },
    ])
  })

  it('範圍攻擊：每個目標各自一個數字，標成範圍', () => {
    const cues = cuesFor(entry({
      action: '雷光彈',
      effects: [
        { type: 'damage', target: 'e1', amount: 4, element: '閃電' },
        { type: 'damage', target: 'e2', amount: 6, element: '閃電' },
      ],
    }))
    expect(cues.filter((c) => c.kind === 'damage').map((c) => c.kind === 'damage' && c.area)).toEqual([true, true])
  })

  it('高潮：我方掛上高潮狀態、敵人受到高潮的真實傷害，各播一次高潮（不另外飄狀態名稱）', () => {
    const party = cuesFor(entry({ target: 'p1', effects: [{ type: 'lust', target: 'p1', amount: 9 }, { type: 'damage', target: 'p1', amount: 20, text: '高潮' }, { type: 'status_add', target: 'p1', status: '高潮' }] }))
    expect(party.filter((c) => c.kind === 'climax')).toEqual([{ kind: 'climax', target: 'p1', name: '高潮' }])
    expect(party.some((c) => c.kind === 'status')).toBe(false)
    expect(party.find((c) => c.kind === 'damage')).toMatchObject({ climax: true })
    const foe = cuesFor(entry({ target: 'e1', effects: [{ type: 'lust', target: 'e1', amount: 30 }, { type: 'damage', target: 'e1', amount: 99, text: '高潮・真實傷害' }, { type: 'status_add', target: 'e1', status: '死亡', text: '慾望勝利' }] }))
    expect(foe.map((c) => c.kind)).toEqual(['damage', 'lust', 'climax', 'down'])
  })

  it('幸運一擊、失手、大失敗、倒下', () => {
    const crit = cuesFor(entry({ target: 'e1', result: 'critical', effects: [{ type: 'damage', target: 'e1', amount: 12 }, { type: 'status_add', target: 'e1', status: '死亡' }] }))
    expect(crit.map((c) => c.kind)).toEqual(['damage', 'crit', 'down'])
    expect(crit.find((c) => c.kind === 'down')).toMatchObject({ enemy: true })
    expect(CRIT_COLOR).toBeTruthy()
    expect(cuesFor(entry({ target: 'e1', result: 'fail' })).map((c) => c.kind)).toEqual(['miss'])
    expect(cuesFor(entry({ target: 'e1', result: 'fumble' })).map((c) => c.kind)).toEqual(['miss', 'fumble'])
    // 豁免成功不是「失手」
    expect(cuesFor(entry({ target: 'e1', result: 'fail', roll: { value: 15, dc: 12, save: true } }))).toEqual([])
  })

  it('還沒播到的紀錄先不扣 HP', () => {
    const d = unplayedHpDelta([
      entry({ effects: [{ type: 'damage', target: 'p1', amount: 5 }, { type: 'heal', target: 'p2', amount: 3 }] }),
      entry({ effects: [{ type: 'damage', target: 'p1', amount: 2 }] }),
    ])
    expect(d).toEqual({ p1: 7, p2: -3 })
  })
})
