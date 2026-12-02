import { findLocation } from './data'
import { rewardMoney } from './gameRules'
import { isMaterialQuest, rewardFor } from './materialQuests'
import { formatMoney } from './money'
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

/** 保存委託報價，也讓舊存檔中尚未完成的委託補上路費。 */
export function lockQuestTravelReward(state: GameState, quest: Quest) {
  if (quest.area === 'dungeon') quest.travel_reward_cc ??= questTravelReward(state, quest)
}

export function questReward(state: GameState, quest: Quest, count = quest.goal) {
  const baseCc = isMaterialQuest(quest) ? rewardFor(quest, count) : quest.reward_cc
  const travelCc = questTravelReward(state, quest)
  return { baseCc, travelCc, totalCc: rewardMoney(state, baseCc) + travelCc }
}

export function formatQuestReward({ totalCc, travelCc }: { totalCc: number; travelCc: number }): string {
  const travel = travelCc > 0 ? `（含四人往返路費 ${formatMoney(travelCc)}）` : ''
  return `${formatMoney(totalCc)}${travel}`
}
