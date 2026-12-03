import { blueprintName, hasBlueprint } from './blueprints'
import { findLocation, questBonusRules } from './data'
import type { RewardEffect } from './effects'
import { rewardMoney } from './gameRules'
import { gearKnown, gearRules, generatedGearName, randomBases, randomGear } from './gear'
import { isExam, playerRank, rankInfo } from './guild'
import { isMaterialQuest, RANK_ORDER, rewardFor } from './materialQuests'
import { formatMoney } from './money'
import { hashString } from './npcs'
import { Rng } from './rng'
import { openFor } from './storyFlags'
import { legFare, ROAD_DAILY_CC } from './travel'
import type { GameState, Quest } from './types'
import { shortestPath, type Path } from './world'

const TRAVEL_PARTY_SIZE = 4

/** 每人的標準路費。官道每個有時間消耗的路格收一次食宿，半天也算一格。 */
function farePerPerson(path: Path): number {
  return path.legs.reduce((sum, leg) =>
    sum + legFare(leg) + (leg.mode === 'road' ? Math.ceil(leg.days[1]) * ROAD_DAILY_CC : 0), 0)
}

function questTravelReward(state: GameState, quest: Quest): number {
  if (quest.area !== 'dungeon') return 0
  if (quest.travel_reward_cc !== undefined) return quest.travel_reward_cc
  if (!findLocation(quest.giver) || !findLocation(quest.target)) return 0
  const open = openFor(state)
  const outbound = shortestPath(quest.giver, quest.target, open)
  const inbound = shortestPath(quest.target, quest.giver, open)
  return outbound && inbound ? (farePerPerson(outbound) + farePerPerson(inbound)) * TRAVEL_PARTY_SIZE : 0
}

type QuestBonusEffect = Extract<RewardEffect, { type: 'gear' | 'blueprint' }>
interface QuestBonusReward {
  effect: QuestBonusEffect
  promotion: boolean
}

function eligibleForBonus(state: GameState, quest: Quest): boolean {
  if (quest.status === 'completed') return false
  if (isExam(quest)) return RANK_ORDER.indexOf(quest.rank) > RANK_ORDER.indexOf(playerRank(state))
  return quest.area === 'dungeon' && quest.kind === 'boss_hunt'
}

function rollQuestBonus(state: GameState, quest: Quest): Quest['bonus_reward'] {
  const [min, max] = questBonusRules.base_price_cc[quest.rank]
  const bases = randomBases().filter((id) => {
    const base = gearRules.bases[id]!
    return !base.adult && base.price >= min && base.price <= max
  })
  if (!bases.length) return undefined
  // 查閱未存過獎勵的舊委託也能得到相同的抽選結果，不消耗主亂數。
  const rng = new Rng(hashString(`${state.seed}:guild-bonus:${quest.giver}:${quest.id}`))
  const drawBlueprint = rng.chance(questBonusRules.blueprint_chance)
  const gear = randomGear(rng, rankInfo(quest.rank).levels[0], bases)
  const unowned = drawBlueprint ? bases.filter((id) => !hasBlueprint(state, id)) : []
  return unowned.length ? { gear, blueprint: rng.pick(unowned) } : { gear }
}

/** 保存委託報價，也讓舊存檔中尚未完成的委託補上路費和額外報酬。 */
export function lockQuestRewards(state: GameState, quest: Quest) {
  if (quest.area === 'dungeon') quest.travel_reward_cc ??= questTravelReward(state, quest)
  if (eligibleForBonus(state, quest)) quest.bonus_reward ??= rollQuestBonus(state, quest)
}

function questBonusReward(state: GameState, quest: Quest): QuestBonusReward | undefined {
  if (!eligibleForBonus(state, quest)) return undefined
  const bonus = quest.bonus_reward ?? rollQuestBonus(state, quest)
  if (!bonus) return undefined
  const promotion = isExam(quest)
  const { blueprint } = bonus
  if (blueprint && gearRules.bases[blueprint] && !hasBlueprint(state, blueprint)) {
    return { effect: { type: 'blueprint', base: blueprint }, promotion }
  }
  const gear = gearKnown(bonus.gear) ? bonus.gear : rollQuestBonus(state, quest)?.gear
  return gear ? { effect: { type: 'gear', spec: gear }, promotion } : undefined
}

export function questReward(state: GameState, quest: Quest, count = quest.goal) {
  const baseCc = isMaterialQuest(quest) ? rewardFor(quest, count) : quest.reward_cc
  const travelCc = questTravelReward(state, quest)
  return { baseCc, travelCc, totalCc: rewardMoney(state, baseCc) + travelCc, bonus: questBonusReward(state, quest) }
}

function bonusName(effect: QuestBonusEffect): string {
  return effect.type === 'gear' ? generatedGearName(effect.spec) : blueprintName(effect.base)
}

export function formatQuestReward({ totalCc, travelCc, bonus }: ReturnType<typeof questReward>): string {
  const travel = travelCc > 0 ? `（含四人往返路費 ${formatMoney(travelCc)}）` : ''
  const extra = bonus ? `・${bonus.promotion ? '晉升獎勵' : '討伐獎勵'} ${bonusName(bonus.effect)}` : ''
  return `${formatMoney(totalCc)}${travel}${extra}`
}
