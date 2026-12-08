import { shallowRef, watch, type Ref } from 'vue'
import type { Combatant } from '@/engine/combat'
import type { CombatTimelineAction } from '@/engine/types'
import { useGame } from '@/stores/game'
import { BUILTIN_PORTRAIT_ID, type PortraitBindings } from '@/stores/portraitLibrary'
import { builtinPortrait, portraitKey, usePortraits } from '@/stores/portraits'
import { useSettings } from '@/stores/settings'
import { combatPortraitPersonId, cutInForAbility, purposeForAction, type CombatCutIn } from './presentation'

interface FighterPortraits {
  bindings: Promise<PortraitBindings | undefined>
  injured: Ref<string | undefined>
  artwork: (id: string) => Promise<string | undefined>
}

/** 同一場戰鬥共用立繪網址和解碼結果，離開戰鬥時釋放。 */
export function useCombatPortraits(enabled: Ref<boolean>) {
  const game = useGame()
  const portraits = usePortraits()
  const settings = useSettings()
  const fighters = shallowRef(new Map<string, FighterPortraits>())

  watch([() => enabled.value ? game.state?.combat : undefined, () => game.state?.seed, () => portraits.imported], ([battle, seed], _, onCleanup) => {
    const next = new Map<string, FighterPortraits>()
    fighters.value = next
    if (!battle || seed === undefined) return
    let active = true
    const objectUrls = new Set<string>()
    onCleanup(() => {
      active = false
      for (const url of objectUrls) URL.revokeObjectURL(url)
      objectUrls.clear()
    })

    for (const fighter of battle.combatants) {
      const person = combatPortraitPersonId(fighter)
      if (!person || next.has(person)) continue
      const key = portraitKey({ seed }, person)
      const bindings = Promise.resolve().then(() => portraits.loadLibrary(key)).then((library) => library.bindings, () => undefined)
      const injured = shallowRef<string>()
      const art = new Map<string, Promise<string | undefined>>()

      const loadArtwork = async (id: string) => {
        let objectUrl: string | undefined
        try {
          let url: string | undefined
          if (id === BUILTIN_PORTRAIT_ID) url = builtinPortrait(person)
          else {
            const blob = await portraits.libraryPortraitBlob(key, id)
            if (!active || !blob) return undefined
            objectUrl = URL.createObjectURL(blob)
            objectUrls.add(objectUrl)
            url = objectUrl
          }
          if (!active || !url) return undefined
          const image = new Image()
          image.src = url
          await image.decode?.()
          return active ? url : undefined
        } catch {
          if (objectUrl && objectUrls.delete(objectUrl)) URL.revokeObjectURL(objectUrl)
          return undefined
        }
      }

      function artwork(id: string) {
        if (!art.has(id)) art.set(id, loadArtwork(id))
        return art.get(id)!
      }

      next.set(person, { bindings, injured, artwork })
      void bindings.then((data) => {
        if (!data || !active) return
        const { injured: injuredId, melee, ranged, casting } = data.purposes
        if (injuredId && fighter.side === 'party' && !fighter.ally) {
          void artwork(injuredId).then((url) => { if (active) injured.value = url })
        }
        if (settings.effectsLevel() === 'off') return
        // 開場先讀可用能力的專屬圖與通用圖，出手時共用結果。
        const specials = fighter.abilities.map((id) => Object.hasOwn(data.skills, id) ? data.skills[id] : undefined)
        for (const id of new Set([melee, ranged, casting, ...specials])) if (id) void artwork(id)
      })
    }
  }, { immediate: true })

  function injuredPortrait(fighter: Combatant, hp: number) {
    if (fighter.side !== 'party' || fighter.ally || fighter.maxHp <= 0 || hp / fighter.maxHp >= 0.3) return undefined
    return fighters.value.get(fighter.npcId ?? fighter.id)?.injured.value
  }

  function cutInForAction(fighter: Combatant, action: CombatTimelineAction): Promise<CombatCutIn | undefined> | undefined {
    const person = combatPortraitPersonId(fighter)
    const library = person && fighters.value.get(person)
    const special = action.type === 'ability' ? cutInForAbility(action.abilityId, person ?? fighter.id) : undefined
    if (!library) return special ? Promise.resolve(special) : undefined
    return library.bindings.then(async (bindings) => {
      const exact = action.type === 'ability' && bindings && Object.hasOwn(bindings.skills, action.abilityId)
        ? bindings.skills[action.abilityId]
        : undefined
      const purpose = purposeForAction(action, fighter)
      const generic = purpose && bindings?.purposes[purpose]
      for (const id of new Set([exact, generic])) {
        if (!id) continue
        const url = await library.artwork(id)
        if (url) return { source: 'illustration', url }
      }
      return special
    })
  }

  return { injuredPortrait, cutInForAction }
}
