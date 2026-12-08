import type { Combatant } from '@/engine/combat'
import { abilities, damageType, equipment } from '@/engine/data'
import type { CombatTimelineAction } from '@/engine/types'
import type { SecondaryPortraitPurpose } from '@/stores/portraitLibrary'

type ActionPortraitPurpose = Exclude<SecondaryPortraitPurpose, 'injured'>

export type CombatCutIn = { source: 'fighter' } | { source: 'illustration'; url: string }

export interface CombatAbilityPresentation {
  /** 技能本身的動作與一般武器攻擊不同時，可指定通用演出用途。 */
  purpose?: ActionPortraitPurpose
  cutIn?: CombatCutIn
  /** 需要指定角色版本時，使用角色 ID 覆寫這個技能的預設演出。 */
  fighterCutIns?: Readonly<Partial<Record<string, CombatCutIn>>>
}

const ABILITY_PRESENTATIONS: Readonly<Partial<Record<string, CombatAbilityPresentation>>> = {
  bursting_arrow: { purpose: 'ranged' },
  sun_bolt: { purpose: 'ranged' },
  thorn_volley: { purpose: 'ranged' },
  pommel_strike: { purpose: 'melee' },
}

const abilityPresentation = (id: string) => Object.hasOwn(ABILITY_PRESENTATIONS, id) ? ABILITY_PRESENTATIONS[id] : undefined

export function combatPortraitPersonId(fighter: Combatant) {
  return fighter.npcId ?? (fighter.side === 'party' ? fighter.id : undefined)
}

export function cutInForAbility(abilityId: string, fighterId: string): CombatCutIn | undefined {
  const presentation = abilityPresentation(abilityId)
  const overrides = presentation?.fighterCutIns
  return overrides && Object.hasOwn(overrides, fighterId) ? overrides[fighterId] : presentation?.cutIn
}

function weaponPortrait(fighter: Combatant): 'melee' | 'ranged' {
  // 舊存檔的戰鬥快照還沒有 ranged，沿用既有武器名稱對照。
  const ranged = fighter.weapon.ranged ?? Object.values(equipment.weapons).some((w) => w.ranged && w.name === fighter.weapon.name)
  return ranged ? 'ranged' : 'melee'
}

export function purposeForAction(action: CombatTimelineAction, fighter: Combatant): ActionPortraitPurpose | undefined {
  if (action.type === 'attack') return weaponPortrait(fighter)
  const id = action.abilityId
  const ability = Object.hasOwn(abilities, id) ? abilities[id] : undefined
  if (!ability) return undefined
  const purpose = abilityPresentation(id)?.purpose
  if (purpose) return purpose
  if (ability.type !== 'skill' || ability.attr === 'casting') return 'casting'
  if (ability.damage?.some((part) => part.weapon)) return weaponPortrait(fighter)
  if (ability.resolve === 'attack' && ability.damage?.some((part) => part.type && damageType(part.type).group === 'physical')) return 'melee'
  return undefined
}
