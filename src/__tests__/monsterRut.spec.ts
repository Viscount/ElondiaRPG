import { describe, expect, it } from 'vitest'
import { monsterRutChance, rollTraits, startCombat } from '@/engine/combat'
import { attrOf, mod } from '@/engine/character'
import { enemies } from '@/engine/data'
import { gameRule, sanitizeRules } from '@/engine/gameRules'
import { exposureLevel } from '@/engine/lewd'
import { Rng } from '@/engine/rng'
import { newGame } from '@/engine/state'

function game() {
  return newGame({ name: '測試', race: 'human', classId: 'fighter', seed: 7, birthplace: 'rhineburg' })
}

describe('怪物發情的獨立判定', () => {
  it('依女性占比、隊伍最高曝露度和平均有效魅力計算', () => {
    const state = game()
    const a = state.party[0]!
    a.gender = '女性'
    const b = structuredClone(a)
    b.gender = 'male'
    b.attrs.cha = 18
    b.gear = {}
    const party = [a, b]
    const expected = (5 + 5 + Math.max(...party.map(exposureLevel)) * 4 + Math.max(0, Math.min(10, party.reduce((s, c) => s + mod(attrOf(c, 'cha')), 0) / 2 * 2))) / 100
    expect(monsterRutChance(state, party)).toBeCloseTo(expected)
    expect(monsterRutChance(state, [])).toBe(0)
    b.gender = 'unknown'
    expect(monsterRutChance(state, party)).toBeCloseTo(expected)
  })

  it('舊存檔用預設，設定 0 仍有隊伍加成，並限制最終機率', () => {
    const state = game()
    expect(gameRule(state, 'rutBasePct')).toBe(5)
    expect(sanitizeRules({ rutBasePct: 100 }).rutBasePct).toBe(50)
    state.options = { ...state.options, defeatLoot: 'half', rutBasePct: 0 }
    state.party[0]!.gender = 'female'
    expect(monsterRutChance(state, state.party)).toBeGreaterThan(0)
    state.options.rutBasePct = 50
    state.location = 'bloodplume'
    expect(monsterRutChance(state, state.party)).toBe(0.5)
  })

  it('發情不佔普通名額、不和年幼共存，並尊重固定特徵及排除', () => {
    const rng = new Rng(20)
    const def = enemies.wolf!
    for (let i = 0; i < 100; i++) {
      const traits = rollTraits(rng, def, 1, 1)
      expect(traits).toContain('rut')
      expect(traits).not.toContain('young')
      expect(traits.filter((t) => t !== 'rut')).toHaveLength(2)
    }
    expect(rollTraits(rng, { rut: true, traits: ['young'] }, 0, 1)).not.toContain('rut')
    expect(rollTraits(rng, { rut: true }, 0, 1, ['rut'])).not.toContain('rut')
    expect(rollTraits(rng, { rut: false }, 0, 1)).not.toContain('rut')
  })

  it('野外限定的怪物在任務與競技場遵守原本的限制', () => {
    const def = Object.values(enemies).find((e) => e.rut === 'field')!
    const count = (opts: Parameters<typeof startCombat>[2]) => {
      const state = game()
      state.options = { ...state.options, defeatLoot: 'half', rutBasePct: 50 }
      const combat = startCombat(state, [[def.id, 80]], opts)
      return combat.combatants.filter((c) => c.defId === def.id && c.traits?.includes('rut')).length
    }
    expect(count({})).toBeGreaterThan(0)
    expect(count({ story: { id: 'test', node: 'test' } })).toBe(0)
    expect(count({ story: { id: 'test', node: 'test' }, fieldRut: true })).toBeGreaterThan(0)
    expect(count({ arena: { ring: 'test', tier: 1, fee: 0 } })).toBe(0)
  })
})
