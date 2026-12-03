import { describe, expect, it } from 'vitest'
import { gearRules, gearSpecOf } from '@/engine/gear'
import { examOffer, examQuest, playerRank } from '@/engine/guild'
import { enterLocation, standOn } from '@/engine/grid'
import { formatQuestReward, questReward } from '@/engine/questRewards'
import { newGame } from '@/engine/state'
import { abandonQuest, acceptQuest, guildQuests, turnInQuest } from '@/engine/town'
import type { GameState, Quest } from '@/engine/types'
import { arriveAt } from './helpers/travel'

function ready(): GameState {
  const state = newGame({ name: '測試者', race: 'human', classId: 'fighter', seed: 4, birthplace: 'soriel' })
  enterLocation(state)
  state.guild!.merit = 6
  state.party[0]!.level = 3
  return state
}

/** 到某座城的公會看委託板（會發這裡的考核） */
function visitGuild(state: GameState, town: string) {
  if (state.location !== town) arriveAt(state, town)
  standOn(state, 'guild')
  return guildQuests(state)
}

describe('晉升考核：各城鎮的公會各發一個，挑一個接，在哪裡都能交付', () => {
  it('posts one exam per town, each aimed near its own town', () => {
    const state = ready()
    const a = visitGuild(state, 'soriel').find((q) => q.flags?.exam)!
    const b = visitGuild(state, 'rivervale').find((q) => q.flags?.exam)!
    expect(a.giver).toBe('soriel')
    expect(b.giver).toBe('rivervale')
    expect(a.id).not.toBe(b.id)
    // 回到同一座城不會再發一個
    expect(visitGuild(state, 'rivervale').filter((q) => q.flags?.exam).map((q) => q.id)).toEqual([b.id])
    expect(examOffer(state)?.id).toBe(b.id)
    // 還沒接：不算「接下的考核」
    expect(examQuest(state)).toBeUndefined()
  })

  it('takes only one at a time, can switch after dropping it, and turns in at any guild', () => {
    const state = ready()
    state.blueprints = Object.keys(gearRules.bases)
    const a = visitGuild(state, 'soriel').find((q) => q.flags?.exam)!
    acceptQuest(state, a.id)
    const b = visitGuild(state, 'rivervale').find((q) => q.flags?.exam && q.id !== a.id)!
    const quote = questReward(state, b)
    expect(quote.bonus?.effect.type).toBe('gear')
    expect(formatQuestReward(quote)).toContain('晉升獎勵')
    expect(() => acceptQuest(state, b.id)).toThrow('先放棄')
    // 在別的公會也看得到接下的考核
    expect(guildQuests(state).some((q) => q.id === a.id)).toBe(true)

    abandonQuest(state, a.id)
    acceptQuest(state, b.id)
    expect(examQuest(state)?.id).toBe(b.id)
    // 河谷鎮到晨霧修道院遺址：單程 3 天官道，往返四人食宿共 360 白鸛
    expect(b.target).toBe('mist_abbey')
    expect(b.travel_reward_cc).toBe(360)
    b.progress = b.goal
    b.status = 'ready'
    // 在發考核以外的城鎮交付
    visitGuild(state, 'soriel')
    expect(guildQuests(state).some((q) => q.id === b.id)).toBe(true)
    const moneyBefore = state.money_cc
    const report = turnInQuest(state, b.id)
    expect(report.changes.money_parts).toContainEqual({ amount: 360, label: '四人往返路費' })
    expect(state.money_cc - moneyBefore).toBe(b.reward_cc + 360)
    const gear = report.changes.items_gained?.[0]
    expect(gear?.qty).toBe(1)
    expect(gearSpecOf(state, gear!.name)).toEqual(b.bonus_reward?.gear)
    expect(report.outcome.summary).toContain(formatQuestReward(quote))
    expect(state.inventory.find((item) => item.name === gear!.name)?.qty).toBe(1)
    expect(() => turnInQuest(state, b.id)).toThrow('委託尚未完成')
    expect(playerRank(state)).toBe('E')
    // 升階之後，各地還沒接的舊考核撤下
    expect(state.quests.some((q) => q.flags?.exam && q.status === 'available' && q.rank === 'E')).toBe(false)
  })

  it('also awards the rank bonus when the exam is a dungeon clear', () => {
    const state = ready()
    state.guild!.rank = 'E'
    const exam: Quest = {
      id: 'clear-exam', title: '晉升考核（D 級）', rank: 'D', kind: 'clear_dungeon', area: 'dungeon',
      giver: 'soriel', target: 'whisper_crypt', layer: 'middle', goal: 3, progress: 0,
      reward_cc: 80, status: 'available', flags: { exam: true },
      bonus_reward: { gear: { base: 'shield', material: 'steel' }, blueprint: 'shield' },
    }
    state.quests.push(exam)
    expect(acceptQuest(state, exam.id).outcome.summary).toContain('晉升獎勵 盾圖紙')
    exam.progress = exam.goal
    exam.status = 'ready'
    turnInQuest(state, exam.id)
    expect(playerRank(state)).toBe('D')
    expect(state.blueprints).toContain('shield')
  })
})
