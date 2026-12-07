import { describe, expect, it } from 'vitest'
import {
  addChild, adulthoodDay, childrenAtTemple, childrenNote, nurseryPrepayCost, payNursery, templeDebt, visitChild,
} from '@/engine/children'
import { applyInvite, validateInvite } from '@/engine/companions'
import { getArea, placeAt } from '@/engine/grid'
import { rollOnce } from '@/engine/npcLife'
import { areaOf, npcCell, peopleHere } from '@/engine/population'
import { advanceTime, commitReport, migrate, newGame } from '@/engine/state'
import { condMet } from '@/engine/storyFlags'
import { baseReport } from '@/engine/town'

function setup() {
  const state = newGame({ name: '艾倫', race: 'human', classId: 'fighter', seed: 3, birthplace: 'soriel' })
  const child = addChild(state, {
    name: '小米', gender: 'female', race: 'elf', born: state.time.day,
    mother: { id: 'mother', name: '莉雅' }, father: { id: 'pc', name: '艾倫' },
    where: { kind: 'temple', location: 'soriel', since: state.time.day, paidUntil: state.time.day },
  })
  return { state, child }
}

describe('孩子成年', () => {
  it('養育期間不是 NPC，成年後可在養育的城鎮相遇並邀請入隊', () => {
    const { state, child } = setup()
    const day = adulthoodDay(child)
    state.time = { day: day - 1, hour: 23, minute: 0 }
    advanceTime(state, 0.5)
    expect(child.adult).toBeUndefined()
    expect(childrenNote(state)).toContain(child.name)
    advanceTime(state, 0.5)
    const id = child.adult!.npc
    const npc = state.npcs![id]!
    expect(npc).toMatchObject({ name: child.name, race: 'elf', gender: 'female', kind: 'adventurer', level: 1, location: 'soriel' })
    expect(npc.class).toBeTruthy()
    expect(state.relationships![id]).toMatchObject({ toPlayer: '你的孩子，已成年並成為冒險者。', toOthers: { mother: '母親' } })
    expect(childrenNote(state)).toBe('')
    expect(condMet(state, { children: { min: 1, max: 1 } })).toBe(true)
    expect(rollOnce(state, npc, day - 1)).toBe(false)
    expect(state.party.some((m) => m.id === id)).toBe(false)

    const area = getArea(state, areaOf(state, npc)!)
    const cell = npcCell(state, npc, area)!
    placeAt(state, area, cell.x, cell.y)
    expect(peopleHere(state).find((p) => p.rec.id === id)?.dist).toBe(0)
    expect(() => validateInvite(state, id)).not.toThrow()
    applyInvite(state, baseReport(state, 'social', 0), id, 'success')
    expect(state.party.find((m) => m.id === id)?.bond).toBe('voluntary')
  })

  it('報告跨過成年日只計成年前的欠費，沒有寄養中的孩子也能繳清', () => {
    const { state, child } = setup()
    const day = adulthoodDay(child)
    state.money_cc = 100000
    state.time = { day: day - 2, hour: 12, minute: 0 }
    expect(nurseryPrepayCost(state, 7)).toBe(10)
    const expectedDebt = templeDebt(state) + 10
    commitReport(state, baseReport(state, 'social', 4 * 24))
    expect(child.adult?.day).toBe(day)
    expect(childrenAtTemple(state, state.location)).toEqual([])
    expect(() => visitChild(state, child.id)).toThrow('成年')
    expect(templeDebt(state)).toBe(expectedDebt)
    advanceTime(state, 2 * 24)
    expect(templeDebt(state)).toBe(expectedDebt)
    expect(nurseryPrepayCost(state, 7)).toBe(0)
    const before = state.money_cc
    payNursery(state, 7)
    expect(state.money_cc).toBe(before - expectedDebt)
    expect(templeDebt(state)).toBe(0)
    expect(state.familyNotices).toHaveLength(1)
  })

  it('舊存檔讀入時補成年，再次讀檔保留同一位 NPC', () => {
    const { state, child } = setup()
    state.time.day = adulthoodDay(child) + 20
    const loaded = migrate(JSON.parse(JSON.stringify(state)))
    const id = loaded.children![0]!.adult!.npc
    const again = migrate(JSON.parse(JSON.stringify(loaded)))
    expect(again.children![0]!.adult!.npc).toBe(id)
    expect(Object.values(again.npcs!).filter((npc) => npc.name === child.name)).toHaveLength(1)
    expect(again.familyNotices).toHaveLength(1)
  })
})
