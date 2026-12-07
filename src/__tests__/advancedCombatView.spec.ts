import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import CombatView from '@/components/CombatView.vue'
import { cutInForAbility } from '@/components/combat/presentation'
import { isMobile } from '@/components/mobile/mobile'
import { combatant, startCombat } from '@/engine/combat'
import { newGame } from '@/engine/state'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'

describe('高級戰鬥演出', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    isMobile.value = false
    vi.useRealTimers()
  })

  async function setup(count = 1, fx: 'lite' | 'off' = 'off') {
    const game = useGame()
    const settings = useSettings()
    settings.advancedCombatPresentation = true
    settings.effects = fx
    settings.turnBanner = false
    const state = newGame({ name: '冒險者', race: 'human', classId: 'paladin', seed: 3 })
    state.inventory.push({ name: '微弱治療藥劑', qty: 2 })
    startCombat(state, [['goblin', count]])
    const combat = state.combat!
    combat.turn = combat.order.indexOf('pc')
    const pc = combatant(combat, 'pc')
    pc.ap = pc.apMax = 30
    pc.abilities = ['righteous_strike', 'cure_wounds', 'fireball', 'magic_missile']
    pc.slots = [2, 2, 2, 2]
    pc.slotMax = [2, 2, 2, 2]
    for (const foe of combat.combatants.filter((unit) => unit.side === 'enemy')) foe.hp = foe.maxHp = 500
    game.state = state
    wrapper = mount(defineComponent({ setup: () => () => game.state?.combat ? h(CombatView) : null }))
    const view = wrapper
    await nextTick()
    const button = (text: string) => view.findAll('button').find((b) => b.text() === text)!
    const ability = (name: string) => view.findAll('button.ability').find((b) => b.text().includes(name))!
    return { game, settings, combat, pc, view, button, ability }
  }

  it('uses real initiative, leaves the current actor fixed when inspecting, and keeps desktop and mobile fallbacks', async () => {
    const { settings, view, pc, combat } = await setup(10)
    expect(view.findAll('.stage-initiative li')).toHaveLength(8)
    expect(view.findAll('.enemy .stage-unit')).toHaveLength(10)
    expect(view.get('[data-fighter-id="pc"] .stage-unit-level').text()).toBe(`Lv.${pc.level}`)
    expect(view.get('[data-fighter-id="e1"] .stage-unit-level').text()).toBe(`Lv.${combatant(combat, 'e1').level}`)
    await view.get('[data-fighter-id="e1"]').trigger('click')
    expect(view.get('.stage-inspection').text()).toContain(combatant(combat, 'e1').name)
    expect(view.get('.stage-actor-name').text()).toContain(pc.name)
    expect(view.get('.stage-ap').text()).toContain('30 / 30')
    settings.advancedCombatPresentation = false
    await nextTick()
    expect(view.find('.advanced-combat').exists()).toBe(false)
    expect(view.find('.field').exists()).toBe(true)
    settings.advancedCombatPresentation = true
    isMobile.value = true
    await nextTick()
    expect(view.find('.field.m').exists()).toBe(true)
  })

  it('keeps the effect filter and tabs visible when a category has no matching abilities', async () => {
    const { game, view, button, ability } = await setup(2)
    combatant(game.state!.combat!, 'pc').abilities.push('fire_bolt', 'lust_glance')
    await nextTick()
    const filter = view.get<HTMLSelectElement>('.stage-command-bar select')
    const tabs = () => view.findAll('.stage-tabs button').map((tab) => tab.text())
    expect(tabs()).toEqual(['基本', '技能', '法術', '戲法', '慾望', '道具'])
    expect(view.get('.enemy .formation-track').classes()).toContain('compact')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    expect(view.get('.stage-feedback').text()).toContain('選擇目標')
    await filter.setValue('area')
    expect(view.get('.stage-tabs button[aria-pressed="true"]').text()).toBe('技能')
    expect(view.get('.stage-empty').text()).toContain('沒有符合篩選條件')
    expect(view.find('.stage-feedback.selecting').exists()).toBe(false)
    await button('法術').trigger('click')
    expect(filter.element.value).toBe('area')
    expect(ability('火球術').exists()).toBe(true)
    await button('道具').trigger('click')
    expect(ability('微弱治療藥劑').exists()).toBe(true)
    expect(tabs()).toEqual(['基本', '技能', '法術', '戲法', '慾望', '道具'])
  })

  it('auto-selects a sole legal target, holds input for a configured cut-in, and plays it on each use', async () => {
    vi.useFakeTimers()
    const { game, combat, view, button, ability } = await setup(5, 'lite')
    for (const unit of combat.combatants) if (unit.side === 'enemy' && unit.id !== 'e5') unit.hp = 0
    await nextTick()
    const act = vi.spyOn(game, 'act')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    expect(act).toHaveBeenCalledWith({ type: 'ability', ability: 'righteous_strike', target: 'e5' })
    expect(view.find('.stage-cutin').exists()).toBe(true)
    expect(button('結束回合').element).toHaveProperty('disabled', true)
    await vi.advanceTimersByTimeAsync(380)
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(view.get('.stage-feedback').text()).toContain('正義一擊')
    expect(button('結束回合').element).toHaveProperty('disabled', false)
    await ability('正義一擊').trigger('click')
    expect(view.find('.stage-cutin').exists()).toBe(true)
    expect(act).toHaveBeenCalledTimes(2)
  })

  it('resolves spell slots and items through the existing engine without adding a cut-in to unconfigured abilities', async () => {
    const { combat, pc, view, button, ability } = await setup(2)
    expect(cutInForAbility('fireball', 'pc')).toBeUndefined()
    await button('法術').trigger('click')
    await button('4 環 2/2').trigger('click')
    expect(ability('火球術').text()).toContain('3→4 環')
    await ability('火球術').trigger('click')
    expect(pc.slots).toEqual([2, 2, 2, 1])
    expect(view.get('.upcast button.on').text()).toBe('自動')
    expect(view.find('.stage-cutin').exists()).toBe(false)
    pc.hp = 1
    await nextTick()
    await button('道具').trigger('click')
    await ability('微弱治療藥劑').trigger('click')
    expect(combat.itemsUsed?.['微弱治療藥劑']).toBe(1)
    expect(pc.hp).toBeGreaterThan(1)
  })

  it('clears an in-progress cut-in when a saved battle replaces the current state', async () => {
    vi.useFakeTimers()
    const { game, view, button, ability } = await setup(1, 'lite')
    const restored = newGame({ name: '讀檔角色', race: 'human', classId: 'paladin', seed: 8 })
    startCombat(restored, [['goblin', 1]])
    restored.combat!.turn = restored.combat!.order.indexOf('pc')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    expect(view.find('.stage-cutin').exists()).toBe(true)
    game.state = restored
    await nextTick()
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(view.get('.stage-actor-name').text()).toContain('讀檔角色')
    await vi.advanceTimersByTimeAsync(700)
    expect(button('結束回合').element).toHaveProperty('disabled', false)
  })

  it('leaves the outcome on screen until the player confirms the existing settlement', async () => {
    const { game, combat, view, button, ability } = await setup()
    combatant(combat, 'e1').hp = 1
    await nextTick()
    await button('法術').trigger('click')
    await ability('魔法飛彈').trigger('click')
    expect(game.state?.combat?.status).toBe('victory')
    expect(view.get('.stage-outcome').text()).toContain('勝利')
    expect(game.state?.reports).toHaveLength(0)
    await button('繼續冒險').trigger('click')
    expect(game.state?.combat).toBeFalsy()
    expect(game.state?.reports.at(-1)?.kind).toBe('combat')
    expect(view.find('.advanced-combat').exists()).toBe(false)
  })
})
