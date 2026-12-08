import 'fake-indexeddb/auto'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import CombatView from '@/components/CombatView.vue'
import { isMobile } from '@/components/mobile/mobile'
import { combatant, startCombat, type Combatant } from '@/engine/combat'
import { weaponDef } from '@/engine/data'
import { newGame } from '@/engine/state'
import type { GameState } from '@/engine/types'
import { useGame } from '@/stores/game'
import { BUILTIN_PORTRAIT_ID } from '@/stores/portraitLibrary'
import { builtinPortrait, portraitKey, usePortraits } from '@/stores/portraits'
import { useSettings } from '@/stores/settings'

const artUrl = (name: string) => `blob:image/x-${name}`
const cutInImage = (view: VueWrapper) => view.get('.stage-cutin img').attributes('src')
const waitForImage = (view: VueWrapper, url: string) => vi.waitFor(() => expect(cutInImage(view)).toBe(url), { interval: 5 })

async function addArt(state: GameState, name: string, person = 'pc') {
  const blob = new NodeBlob(['test'], { type: `image/x-${name}` }) as unknown as Blob
  return usePortraits().addLibraryPortrait(portraitKey(state, person), { blob, time: Date.now() })
}

describe('高級戰鬥演出', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal('Blob', NodeBlob)
    vi.stubGlobal('Image', class {
      src = ''
      async decode() { if (this.src === artUrl('broken')) throw new Error('broken image') }
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => `blob:${'type' in blob ? blob.type : ''}`)
    await usePortraits().pruneExcept(new Set())
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    isMobile.value = false
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function setup(count = 1, fx: 'full' | 'lite' | 'off' = 'off', configure?: (state: GameState, pc: Combatant) => Promise<void>) {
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
    await configure?.(state, pc)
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

  it('auto-selects a sole target and plays the exact portrait before feedback on every use', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { game, combat, view, button, ability } = await setup(5, 'lite', async (state) => {
      const key = portraitKey(state, 'pc')
      const portraits = usePortraits()
      await portraits.setPortraitPurpose(key, 'main', await addArt(state, 'main'))
      await portraits.setPortraitPurpose(key, 'melee', await addArt(state, 'melee'))
      await portraits.setPortraitSkills(key, await addArt(state, 'signature'), ['righteous_strike'])
    })
    for (const unit of combat.combatants) if (unit.side === 'enemy' && unit.id !== 'e5') unit.hp = 0
    await nextTick()
    const act = vi.spyOn(game, 'act')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    expect(act).toHaveBeenCalledWith({ type: 'ability', ability: 'righteous_strike', target: 'e5' })
    await waitForImage(view, artUrl('signature'))
    expect(view.get('[data-fighter-id="pc"] .stage-unit-art img').attributes('src')).toBe(artUrl('main'))
    expect(button('結束回合').element).toHaveProperty('disabled', true)
    await vi.advanceTimersByTimeAsync(550)
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(view.get('.stage-feedback').text()).toContain('正義一擊')
    expect(button('結束回合').element).toHaveProperty('disabled', false)
    await ability('正義一擊').trigger('click')
    await waitForImage(view, artUrl('signature'))
    expect(act).toHaveBeenCalledTimes(2)
  })

  it('resolves spell slots and items through the existing engine without adding a cut-in to unconfigured abilities', async () => {
    const { combat, pc, view, button, ability } = await setup(2)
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

  it('plays the first target feedback as the cut-in exits and leaves later targets in order', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { game, view, button } = await setup(2, 'full', async (state) => {
      const key = portraitKey(state, 'pc')
      await usePortraits().setPortraitSkills(key, await addArt(state, 'signature'), ['fireball'])
    })
    const combat = game.state!.combat!
    combatant(combat, 'e1').hp = 480
    combatant(combat, 'e2').hp = 470
    combat.timeline.push(
      { seq: 1, actor: 'pc', action: '準備', result: 'none', combatAction: { type: 'ability', abilityId: 'fireball', leadIn: 1 } },
      { seq: 2, actor: 'pc', action: '火球術', target: 'e1', result: 'success', effects: [{ type: 'damage', target: 'e1', amount: 20 }] },
      { seq: 3, actor: 'pc', action: '火球術', target: 'e2', result: 'success', effects: [{ type: 'damage', target: 'e2', amount: 30 }] },
    )
    await waitForImage(view, artUrl('signature'))
    const vitals = (id: string) => view.get(`[data-fighter-id="${id}"] .stage-unit-vitals`).text()
    expect(vitals('e1')).toBe('500 / 500 HP')
    expect(vitals('e2')).toBe('500 / 500 HP')

    await vi.advanceTimersByTimeAsync(600)
    expect(view.find('.stage-field.cut-in-dim .stage-cutin').exists()).toBe(true)
    expect(view.find('.stage-cutin.struck').exists()).toBe(false)
    expect(vitals('e1')).toBe('500 / 500 HP')

    await vi.advanceTimersByTimeAsync(45)
    expect(view.find('.stage-cutin.struck').exists()).toBe(true)
    expect(view.find('.stage-field.cut-in-dim').exists()).toBe(false)
    expect(vitals('e1')).toBe('480 / 500 HP')
    expect(vitals('e2')).toBe('500 / 500 HP')
    expect(button('結束回合').element.disabled).toBe(true)

    await vi.advanceTimersByTimeAsync(400)
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(vitals('e2')).toBe('470 / 500 HP')
    expect(button('結束回合').element.disabled).toBe(false)
  })

  it('uses generic melee, ranged and casting art, including a broken exact image and a multi-target spell', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { combat, view, button, ability } = await setup(2, 'lite', async (state, pc) => {
      pc.abilities.push('fire_bolt')
      const key = portraitKey(state, 'pc')
      const portraits = usePortraits()
      await portraits.setPortraitPurpose(key, 'melee', await addArt(state, 'melee'))
      await portraits.setPortraitPurpose(key, 'ranged', await addArt(state, 'ranged'))
      await portraits.setPortraitPurpose(key, 'casting', await addArt(state, 'casting'))
      await portraits.setPortraitSkills(key, await addArt(state, 'broken'), ['righteous_strike'])
    })
    const target = () => view.get('[data-fighter-id="e1"]').trigger('click')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    expect(view.find('.stage-cutin').exists()).toBe(false)
    await target()
    await waitForImage(view, artUrl('melee'))
    await vi.advanceTimersByTimeAsync(550)

    // An in-progress save made before the ranged flag was added still knows a bow by its weapon definition.
    const { ranged: _ranged, ...oldBow } = weaponDef('longbow')
    combatant(combat, 'pc').weapon = oldBow
    await button('基本').trigger('click')
    await ability('普攻').trigger('click')
    await target()
    await waitForImage(view, artUrl('ranged'))
    await vi.advanceTimersByTimeAsync(550)

    await button('法術').trigger('click')
    await ability('火球術').trigger('click')
    await waitForImage(view, artUrl('casting'))
    await vi.advanceTimersByTimeAsync(780)
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(combat.timeline.filter((entry) => entry.combatAction?.type === 'ability' && entry.combatAction.abilityId === 'fireball')).toHaveLength(1)

    await button('戲法').trigger('click')
    await ability('火焰箭').trigger('click')
    await target()
    await waitForImage(view, artUrl('casting'))
  })

  it('switches formation art only when displayed HP goes below 30% and restores it after healing', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { game, view } = await setup(1, 'lite', async (state, pc) => {
      pc.maxHp = 100
      pc.hp = 30
      const key = portraitKey(state, 'pc')
      const portraits = usePortraits()
      await portraits.setPortraitPurpose(key, 'main', await addArt(state, 'main'))
      await portraits.setPortraitPurpose(key, 'injured', await addArt(state, 'injured'))
    })
    const formationImage = () => view.get('[data-fighter-id="pc"] .stage-unit-art img').attributes('src')
    expect(formationImage()).toBe(artUrl('main'))
    const combat = game.state!.combat!
    const pc = combatant(combat, 'pc')
    pc.hp = 29
    combat.timeline.push(
      { seq: 1, actor: 'e1', action: '準備', result: 'none' },
      { seq: 2, actor: 'e1', action: '攻擊', result: 'success', effects: [{ type: 'damage', target: 'pc', amount: 1 }] },
    )
    await nextTick()
    expect(formationImage()).toBe(artUrl('main'))
    await vi.advanceTimersByTimeAsync(230)
    await vi.waitFor(() => expect(formationImage()).toBe(artUrl('injured')), { interval: 5 })
    pc.hp = 30
    combat.timeline.push({ seq: 3, actor: 'pc', action: '治療', result: 'success', effects: [{ type: 'heal', target: 'pc', amount: 1 }] })
    await nextTick()
    expect(formationImage()).toBe(artUrl('main'))
  })

  it('reads the fixed NPC’s original portrait for an AI action using its persistent NPC ID', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { game, view, button } = await setup(1, 'lite', async (state) => {
      const npc = combatant(state.combat!, 'e1')
      npc.npcId = 'npc_ael'
      npc.abilities = []
      await usePortraits().setPortraitPurpose(portraitKey(state, npc.npcId), 'melee', BUILTIN_PORTRAIT_ID)
    })
    await button('結束回合').trigger('click')
    await waitForImage(view, builtinPortrait('npc_ael')!)
    expect(game.state!.combat!.timeline.some((entry) => entry.actor === 'e1' && entry.combatAction?.type === 'attack')).toBe(true)
    expect(button('結束回合').element.disabled).toBe(true)
  })

  it('shows ordinary feedback for an accepted skill with no art', async () => {
    const { view, button, ability } = await setup(1, 'lite')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    await vi.waitFor(() => expect(view.get('.stage-feedback').text()).toContain('正義一擊'))
    expect(view.find('.stage-cutin').exists()).toBe(false)
    expect(button('結束回合').element.disabled).toBe(false)
  })

  it('clears an in-progress cut-in when a saved battle replaces the current state', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { game, view, button, ability } = await setup(1, 'lite', async (state) => {
      await usePortraits().setPortraitSkills(portraitKey(state, 'pc'), await addArt(state, 'signature'), ['righteous_strike'])
    })
    const restored = newGame({ name: '讀檔角色', race: 'human', classId: 'paladin', seed: 8 })
    startCombat(restored, [['goblin', 1]])
    restored.combat!.turn = restored.combat!.order.indexOf('pc')
    await button('技能').trigger('click')
    await ability('正義一擊').trigger('click')
    await waitForImage(view, artUrl('signature'))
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
    expect(game.state?.reports.at(-1)?.timeline?.every((entry) => !entry.combatAction)).toBe(true)
    expect(view.find('.advanced-combat').exists()).toBe(false)
  })
})
