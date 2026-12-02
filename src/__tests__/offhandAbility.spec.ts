import { afterEach, describe, expect, it } from 'vitest'
import { abilities } from '@/engine/data'
import { act, combatant, startCombat, unusableReason, usableAbilities } from '@/engine/combat'
import { buildRefs, closure, refKey } from '@/engine/contentRefs'
import { applyContent, emptyMods, normalizeMods } from '@/engine/mods'
import { migrate, newGame } from '@/engine/state'
import { gearUsage } from '@/engine/usage'

const base = 'mod_base_testpistol'
const ability = 'mod_ability_testpistol'
function install() {
  const mods = normalizeMods({
    bases: { [base]: { name: '手銃', slot: 'off_hand', kind: 'metal', price: 200, custom: true } },
    abilities: { [ability]: { name: '射擊', type: 'skill', classes: ['fighter'], target: 'enemy', resolve: 'attack', ap: 1, damage: [{ dice: '1d6', type: 'piercing' }], requires_offhand: base, custom: true } },
  })
  applyContent(mods)
  return mods
}
function battle(offhand?: { base: string; material: string }) {
  const state = newGame({ name: '測試', race: 'human', classId: 'fighter', seed: 3 })
  const pc = state.party[0]!
  pc.abilities.push(ability)
  if (offhand) (pc.gear ??= {}).off_hand = { name: '副手', spec: offhand }
  else if (pc.gear) delete pc.gear.off_hand
  startCombat(state, [['goblin', 1]], { surprise: 'party' })
  const actor = combatant(state.combat!, pc.id)
  if (!actor.abilities.includes(ability)) actor.abilities.push(ability)
  state.combat!.turn = state.combat!.order.indexOf(actor.id)
  return { state, actor }
}
afterEach(() => applyContent(emptyMods()))

describe('副手裝備條件', () => {
  it('保留世界包需求、追蹤依賴且保護底材', () => {
    const mods = install()
    expect(mods.abilities[ability]!.requires_offhand).toBe(base)
    const graph = buildRefs(mods)
    expect(closure(graph, [refKey('abilities', ability)]).has(refKey('bases', base))).toBe(true)
    expect(gearUsage('base', base)).toContain('能力「射擊」的副手需求')
    expect(normalizeMods({ abilities: { [ability]: { ...mods.abilities[ability], requires_offhand: 'missing_base' } } }).abilities[ability]!.requires_offhand).toBe('missing_base')
  })
  it('缺副手或拿盾不能使用，不消耗 AP；不同材料的指定底材可用', () => {
    install()
    for (const spec of [undefined, { base: 'shield', material: 'iron' }]) {
      const { state, actor } = battle(spec)
      const before = actor.ap
      expect(unusableReason(state.combat!, actor, ability)).toContain('需要副手裝備手銃')
      expect(usableAbilities(state.combat!, actor.id).some((a) => a.id === ability)).toBe(false)
      const enemy = state.combat!.combatants.find((c) => c.side === 'enemy')!
      expect(() => act(state, { type: 'ability', ability, target: enemy.id })).toThrow('需要副手裝備手銃')
      expect(actor.ap).toBe(before)
    }
    for (const material of ['iron', 'steel']) {
      const { state, actor } = battle({ base, material })
      expect(unusableReason(state.combat!, actor, ability)).toBeNull()
    }
  })
  it('舊戰鬥存檔補齊隊員與 NPC 副手，未知角色保持空手', () => {
    install()
    const { state, actor } = battle({ base, material: 'iron' })
    delete actor.offhandBase
    const npc = { ...structuredClone(state.party[0]!), id: 'npc_test' }
    ;(state.npcs ??= {}).npc_test = { id: 'npc_test', name: 'NPC', character: npc } as never
    state.combat!.combatants.push({ ...structuredClone(actor), id: 'npc_test', npcId: 'npc_test', side: 'enemy' })
    state.combat!.combatants.push({ ...structuredClone(actor), id: 'unknown', side: 'enemy' })
    migrate(state)
    expect(actor.offhandBase).toBe(base)
    expect(combatant(state.combat!, 'npc_test').offhandBase).toBe(base)
    expect(combatant(state.combat!, 'unknown').offhandBase).toBeNull()
    expect(abilities[ability]!.requires_offhand).toBe(base)
  })
})
