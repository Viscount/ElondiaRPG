import { describe, expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020'
import schema from '../../schemas/report.schema.json'
import { economy, enemies, materialQuestRules, questBonusRules } from '@/engine/data'
import { gearRules, gearSpecOf } from '@/engine/gear'
import { enterLocation, gatherQty, generateLayer, goOutskirts, standOn } from '@/engine/grid'
import { gameRule } from '@/engine/gameRules'
import { advanceBossHunts, canTurnIn, deliverable, rankForLevel, RANK_ORDER, rewardFor, rewardRange } from '@/engine/materialQuests'
import { locationById } from '@/engine/data'
import { formatQuestReward, questReward } from '@/engine/questRewards'
import { newGame, withRng } from '@/engine/state'
import { acceptQuest, guildQuests, turnInQuest } from '@/engine/town'
import type { GameState, Quest } from '@/engine/types'
import { arriveAt } from './helpers/travel'

const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema)

function game(seed = 8): GameState {
  return newGame({ name: '測試者', race: 'human', classId: 'fighter', seed })
}

/** 換天直到委託板出現符合的委託，接下來（階級不夠時直接標成已接） */
function take(state: GameState, match: (q: Quest) => boolean): Quest {
  for (let day = state.time.day; day < state.time.day + 80; day++) {
    state.quests = state.quests.filter((q) => q.status !== 'available')
    state.time.day = day
    const q = guildQuests(state).find((x) => x.status === 'available' && match(x))
    if (q) {
      const rank = state.guild!.rank
      state.guild!.rank = 'S'
      acceptQuest(state, q.id)
      state.guild!.rank = rank
      return q
    }
  }
  throw new Error('no matching quest generated')
}

function give(state: GameState, name: string, qty: number) {
  const it = state.inventory.find((i) => i.name === name)
  if (it) it.qty += qty
  else state.inventory.push({ name, qty })
}

describe('quest reward table', () => {
  it('rises smoothly by rank: teams are paid as a total that splits to about 1.5× the solo pay', () => {
    const t = economy.quest_rewards_cc
    let prev = 0
    for (const rank of RANK_ORDER) {
      const [lo, hi] = rewardRange(rank)
      expect(hi, rank).toBeGreaterThan(lo)
      // 每人分到的：團隊合計 ÷ 人數（S 是主導者自己拿）
      const each = t[rank]!.use === 'team' ? lo / t.team_size : lo
      if (prev) expect(each / prev, rank).toBeLessThanOrEqual(6)
      expect(each, rank).toBeGreaterThan(prev)
      prev = each
      const team = t[rank]!.team
      if (team) expect(team[0] / (t[rank]!.solo[0] * t.team_mult * t.team_size)).toBeCloseTo(1, 0)
    }
    // 以前 C（80）→ B（5400）差了快 70 倍
    expect(rewardRange('B')[0] / rewardRange('C')[0]).toBeLessThan(10)
    expect(rewardRange('C', 'team')).toEqual(t.C!.team)
    expect(rewardRange('B', 'solo')).toEqual(t.B!.solo)
  })
})

describe('冒險區域委託的四人往返路費', () => {
  it.each([
    { birthplace: 'soriel', target: 'whisper_crypt', cost: 600 },
    { birthplace: 'windspeak', target: 'whisper_crypt', cost: 240 },
    { birthplace: 'tidehaven', target: 'tidefall_cave', cost: 400 },
    { birthplace: 'rhineburg', target: 'whisper_crypt', cost: 0 },
  ])('quotes $cost from $birthplace to $target for a fixed party of four', ({ birthplace, target, cost }) => {
    const state = newGame({ name: '測試者', race: 'human', classId: 'fighter', seed: 8, birthplace, tags: ['sailor'] })
    expect(state.party).toHaveLength(1)
    const board = guildQuests(state)
    const clear = board.find((q) => q.kind === 'clear_dungeon' && q.target === target)!
    expect(clear.travel_reward_cc).toBe(cost)
    expect(questReward(state, clear).totalCc).toBe(clear.reward_cc + cost)
    const local = board.find((q) => q.area === 'outskirts')!
    expect(local.travel_reward_cc).toBeUndefined()
    expect(questReward(state, local).totalCc).toBe(local.reward_cc)
  })

  it('pays travel on each commission, once per turn-in even for extra material quantities', () => {
    const state = newGame({ name: '測試者', race: 'human', classId: 'fighter', seed: 8, birthplace: 'soriel', options: { moneyMult: 2 } })
    state.guild!.rank = 'S'
    const clear = guildQuests(state).find((q) => q.kind === 'clear_dungeon' && q.target === 'whisper_crypt')!
    const accepted = acceptQuest(state, clear.id)
    expect(accepted.outcome.summary).toContain('四人往返路費')
    clear.status = 'ready'
    const before = state.money_cc
    const cleared = turnInQuest(state, clear.id)
    expect(cleared.changes.money_cc).toBe(clear.reward_cc * 2 + 600)

    const gather: Quest = {
      id: 'old-gather', title: '採集藥草', kind: 'gather_dungeon', area: 'dungeon', rank: 'E',
      giver: 'soriel', target: 'whisper_crypt', item: '藥草', goal: 2, max: 6, progress: 0,
      reward_cc: 80, status: 'accepted',
    }
    state.quests.push(gather)
    give(state, '藥草', 4)
    expect(questReward(state, gather, 4).totalCc).toBe(920)
    const gathered = turnInQuest(state, gather.id, 4)
    expect(gather.travel_reward_cc).toBe(600)
    expect(gathered.changes.money_parts).toEqual([
      { amount: 320, label: '委託報酬' },
      { amount: 600, label: '四人往返路費' },
    ])
    expect(validate(gathered), JSON.stringify(validate.errors)).toBe(true)
    expect(state.money_cc - before).toBe(clear.reward_cc * 2 + 600 + 920)
    expect(() => turnInQuest(state, gather.id, 4)).toThrow('委託尚未完成')
  })

  it('can quote an old commission whose custom dungeon has been removed', () => {
    const state = game()
    const oldQuest: Quest = {
      id: 'old-clear', title: '清剿', kind: 'clear_dungeon', area: 'dungeon', rank: 'E',
      giver: state.location, target: 'removed-dungeon', goal: 1, progress: 0, reward_cc: 80, status: 'accepted',
    }
    expect(questReward(state, oldQuest).totalCc).toBe(80)
  })
})

describe('層主討伐的隨機額外獎勵', () => {
  const hunt: Quest = {
    id: 'first-hunt', title: '討伐墓穴層主', kind: 'boss_hunt', area: 'dungeon', rank: 'E',
    giver: 'soriel', target: 'whisper_crypt', layer: 'shallow', monster: 'grave_robber_chief',
    goal: 1, max: 3, progress: 3, reward_cc: 100, status: 'ready',
  }

  it('pays each commission for the same boss, including across guilds and old saves', () => {
    const state = game()
    const first = { ...hunt }
    const second: Quest = { ...hunt, id: 'repeat-hunt', giver: 'rhineburg' }
    state.quests.push({ ...hunt, id: 'older-hunt', status: 'completed' }, first, second)
    state.flags['guild_first_boss_hunt:["whisper_crypt","grave_robber_chief"]'] = true
    state.blueprints = Object.keys(gearRules.bases)
    const firstQuote = questReward(state, first)
    expect(firstQuote.bonus?.effect.type).toBe('gear')
    expect(formatQuestReward(firstQuote)).toContain('討伐獎勵')
    const report = turnInQuest(state, first.id)
    expect(validate(report), JSON.stringify(validate.errors)).toBe(true)
    expect(report.changes.money_cc).toBe(900)
    expect(report.changes.items_gained).toHaveLength(1)
    const gear = report.changes.items_gained![0]!
    expect(gear.qty).toBe(1)
    expect(gearSpecOf(state, gear.name)).toEqual(first.bonus_reward?.gear)
    expect(() => turnInQuest(state, first.id)).toThrow('委託尚未完成')

    const loaded = JSON.parse(JSON.stringify(state)) as GameState
    arriveAt(loaded, 'rhineburg')
    const repeated = turnInQuest(loaded, second.id)
    expect(repeated.changes.money_cc).toBe(300)
    expect(repeated.changes.items_gained).toHaveLength(1)
  })

  it('rolls different gear and blueprint rewards within each rank’s catalog range', () => {
    const state = game()
    for (const rank of RANK_ORDER) {
      const [min, max] = questBonusRules.base_price_cc[rank]
      const types = new Set<string>()
      const bases = new Set<string>()
      for (let i = 0; i < 30; i++) {
        const effect = questReward(state, { ...hunt, rank, id: `hunt-${rank}-${i}` }).bonus!.effect
        const base = effect.type === 'gear' ? effect.spec.base : effect.base
        types.add(effect.type)
        bases.add(base)
        expect(gearRules.bases[base]!.price).toBeGreaterThanOrEqual(min)
        expect(gearRules.bases[base]!.price).toBeLessThanOrEqual(max)
      }
      expect(types).toEqual(new Set(['gear', 'blueprint']))
      expect(bases.size).toBeGreaterThan(1)
    }
  })

  it('keeps the published roll after reloading and grants the saved gear if the blueprint was acquired', () => {
    const state = game()
    const offers = Array.from({ length: 30 }, (_, i): Quest => ({
      ...hunt, id: `blueprint-hunt-${i}`, rank: 'D', progress: 0, status: 'available',
    }))
    const q = offers.find((offer) => questReward(state, offer).bonus?.effect.type === 'blueprint')!
    state.quests.push(q)
    state.guild!.rank = 'D'
    const quote = questReward(state, q)
    expect(acceptQuest(state, q.id).outcome.summary).toContain(formatQuestReward(quote))
    const loaded = JSON.parse(JSON.stringify(state)) as GameState
    const reloadedQuest = loaded.quests.find((quest) => quest.id === q.id)!
    expect(questReward(loaded, reloadedQuest)).toEqual(quote)
    loaded.blueprints = [q.bonus_reward!.blueprint!]
    advanceBossHunts(loaded, q.target, [q.monster!])
    expect(questReward(loaded, reloadedQuest).bonus?.effect).toEqual({ type: 'gear', spec: q.bonus_reward!.gear })
    const report = turnInQuest(loaded, q.id)
    expect(gearSpecOf(loaded, report.changes.items_gained![0]!.name)).toEqual(q.bonus_reward!.gear)
    expect(loaded.blueprints).toEqual([q.bonus_reward!.blueprint])
  })
})

describe('material quests', () => {
  it('post gathering and drop quests with the right ranks and a 3x cap', () => {
    const state = game()
    const seen = new Set<string>()
    for (let day = 1; day < 40; day++) {
      state.time.day = day
      state.quests = []
      for (const q of guildQuests(state)) {
        seen.add(q.kind)
        if (q.kind === 'gather_wild') expect(q.rank).toBe('F')
        if (q.kind === 'gather_dungeon') {
          expect(q.rank).toBe('E')
          expect(q.layer).toBe('outskirts')
        }
        if (q.kind === 'drop_wild') expect(['F', 'E']).toContain(q.rank)
        if (q.kind === 'drop_dungeon') {
          expect(RANK_ORDER.indexOf(q.rank)).toBeLessThanOrEqual(RANK_ORDER.indexOf('A'))
          expect(q.rank).toBe(rankForLevel(enemies[q.monster!]!.level, ['F', 'A']))
        }
        // 層主討伐依層主等級 F～S：深淵層的 13 級層主是 S
        if (q.kind === 'boss_hunt') expect(q.rank).toBe(rankForLevel(enemies[q.monster!]!.level, ['F', 'S']))
        if (q.kind.startsWith('gather_') || q.kind.startsWith('drop_') || q.kind === 'boss_hunt') {
          expect(q.max).toBe(q.goal * materialQuestRules.max_multiplier)
        }
      }
    }
    for (const k of ['gather_wild', 'drop_wild', 'gather_dungeon', 'drop_dungeon', 'boss_hunt']) expect(seen, k).toContain(k)
  })

  it('gathers as many as the save rule says (default 2, fractions are a chance)', () => {
    const state = game()
    expect(gatherQty(state)).toBe(2)
    state.options = { ...state.options!, gatherMult: 1 }
    expect(gatherQty(state)).toBe(1)
    state.options = { ...state.options!, gatherMult: 1.5 }
    const seen = new Set(Array.from({ length: 40 }, () => gatherQty(state)))
    expect([...seen].sort()).toEqual([1, 2])
  })

  it('makes sure the outskirts have enough gathering points, and pays more for extra', () => {
    const state = game()
    const q = take(state, (x) => x.kind === 'gather_wild')
    standOn(state, 'gate')
    expect(goOutskirts(state)).toBeUndefined()
    const area = state.areas![`${state.location}/outskirts`]!
    const spots = area.cells.filter((c) => c.kind === 'resource' && c.item === q.item).length
    // 每格採到的份數照存檔規則的採集量（預設 2）
    expect(spots).toBeGreaterThanOrEqual(Math.min(materialQuestRules.max_cells, Math.ceil(q.goal / gameRule(state, 'gatherMult'))))

    give(state, q.item!, q.goal - 1)
    expect(canTurnIn(state, q)).toBe(false)
    give(state, q.item!, q.goal * 5)
    expect(deliverable(state, q)).toBe(q.max)
    enterLocation(state)
    standOn(state, 'guild')
    const money = state.money_cc
    const r = turnInQuest(state, q.id, q.goal * 2)
    expect(validate(r), JSON.stringify(validate.errors)).toBe(true)
    expect(state.money_cc - money).toBe(rewardFor(q, q.goal * 2))
    expect(rewardFor(q, q.goal * 2)).toBe(q.reward_cc * 2)
    expect(state.inventory.find((i) => i.name === q.item)?.qty).toBe(q.goal - 1 + q.goal * 5 - q.goal * 2)
    expect(q.status).toBe('completed')
    expect(q.delivered).toBe(q.goal * 2)
  })

  it('places enough of the target monster in the outskirts for drop quests', () => {
    const state = game()
    const q = take(state, (x) => x.kind === 'drop_wild')
    standOn(state, 'gate')
    goOutskirts(state)
    const area = state.areas![`${state.location}/outskirts`]!
    const fights = area.cells.filter((c) => c.kind === 'encounter' && c.group?.some(([id]) => id === q.monster)).length
    expect(fights).toBeGreaterThanOrEqual(1)
  })

  it('places gathering points and monsters in the right dungeon layer', () => {
    const state = game()
    const gather = take(state, (x) => x.kind === 'gather_dungeon')
    const drop = take(state, (x) => x.kind === 'drop_dungeon')
    for (const q of [gather, drop]) {
      const layer = ['outskirts', 'shallow', 'middle', 'deep', 'abyss'].indexOf(q.layer!)
      const area = withRng(state, (rng) => generateLayer(state, locationById(q.target), layer, rng))
      const n = area.cells.filter((c) => (q.kind === 'gather_dungeon'
        ? c.kind === 'resource' && c.item === q.item
        : c.kind === 'encounter' && c.group?.some(([id]) => id === q.monster))).length
      expect(n, q.title).toBeGreaterThanOrEqual(1)
    }
  })

  it('counts boss kills up to the cap and pays per kill', () => {
    const state = game()
    const q = take(state, (x) => x.kind === 'boss_hunt')
    for (let i = 0; i < 5; i++) advanceBossHunts(state, q.target, [q.monster!])
    expect(q.progress).toBe(q.max)
    expect(q.status).toBe('ready')
    standOn(state, 'guild')
    const money = state.money_cc
    turnInQuest(state, q.id)
    expect(state.money_cc - money).toBe(rewardFor(q, q.max!) + (q.travel_reward_cc ?? 0))
  })
})

describe('high dungeon materials (R12)', () => {
  it('chests in Lv.13-20 dungeons hold tier 4-7 forging materials; older dungeons keep their table', async () => {
    const { chestForgeTable, gearRules } = await import('@/engine/gear')
    expect(chestForgeTable('deep', 16)).toEqual([[5, 0.25], [6, 0.08]])
    expect(chestForgeTable('shallow', 18)).toEqual([[6, 0.2], [7, 0.02]])
    expect(chestForgeTable('outskirts', 13)).toEqual([[4, 0.15]])
    // 舊的地下城最高 Lv.12；底層不在表上，照原本的
    expect(chestForgeTable('deep', 9)).toEqual(gearRules.chests.deep!.forge)
    expect(chestForgeTable('abyss', 13)).toEqual(gearRules.chests.abyss!.forge)
  })

  it('posts boss material quests for tier 4+ forging materials, ranked by the boss, paid at 1.25x the value', async () => {
    const { postDungeonQuests, questTargets } = await import('@/engine/materialQuests')
    const { itemDef } = await import('@/engine/data')
    const { gearRules } = await import('@/engine/gear')
    const state = game()
    const found: Quest[] = []
    for (let i = 0; i < 60 && found.length < 5; i++) {
      found.push(...withRng(state, (rng) => postDungeonQuests(state, rng, ['history_rift'])).filter((q) => q.kind === 'drop_boss'))
    }
    expect(found.length).toBeGreaterThan(0)
    for (const q of found) {
      const tier = gearRules.materials[itemDef(q.item!)!.forge!.materials[0]!]!.tier
      expect(tier, q.item).toBeGreaterThanOrEqual(4)
      expect(enemies[q.monster!]!.level).toBeGreaterThanOrEqual(14)
      expect(q.rank).toBe('S')
      const value = itemDef(q.item!)!.price_cc * q.goal * materialQuestRules.drop_boss!.item_value_mult!
      expect(q.reward_cc).toBeGreaterThanOrEqual(value)
      expect(q.reward_cc).toBeLessThan(value + rewardRange('S')[1] + 1)
      // 層主一層只有一隻：不另外補戰鬥點
      q.status = 'accepted'
      state.quests = [q]
      expect(questTargets(state, 'history_rift', q.layer)).toEqual([])
    }
  })
})
