/** 招牌演出是畫面設定。技能 ID 仍由戰鬥引擎判定，沒有登記的技能照常播通用回饋。 */
export type CombatCutIn = { source: 'fighter' } | { source: 'illustration'; url: string }

export interface CombatAbilityPresentation {
  cutIn?: CombatCutIn
  /** 需要指定角色版本時，使用角色 ID 覆寫這個技能的預設演出。 */
  fighterCutIns?: Readonly<Partial<Record<string, CombatCutIn>>>
}

const ABILITY_PRESENTATIONS: Readonly<Partial<Record<string, CombatAbilityPresentation>>> = {
  righteous_strike: { cutIn: { source: 'fighter' } },
}

export function cutInForAbility(abilityId: string, fighterId: string): CombatCutIn | undefined {
  if (!Object.hasOwn(ABILITY_PRESENTATIONS, abilityId)) return undefined
  const presentation = ABILITY_PRESENTATIONS[abilityId]
  const overrides = presentation?.fighterCutIns
  return overrides && Object.hasOwn(overrides, fighterId) ? overrides[fighterId] : presentation?.cutIn
}
