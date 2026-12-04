// 這個存檔的規則（state.options）：開新遊戲時選，之後可以在設定的「遊戲規則」與「成人內容」頁改（標著「存檔」的項目）。
// 每一項都有預設值（和沒有這項規則時一樣），讀的時候一律夾在範圍內；舊存檔沒有的欄位就是預設。
// 戰敗掉落（defeatLoot）另外在 expedition.ts；難度（difficulty）的係數在下面。說明見 docs/SAVES.md 第 7 節。

import type { CustomDifficulty, Difficulty, DifficultyCoefs, GameOptions, GameState } from './types'
import { className, companionRules, combatRules, enemies, isLayerBoss, itemRules, monsterTraits, MINION_TIERS, minionTier, type MinionTier } from './data'
// 直接讀 JSON：security.ts 會用到這裡，避免循環引用
import securityJson from '@data/rules/security.json'
import slaveryJson from '@data/rules/slavery.json'
import parasitesJson from '@data/rules/parasites.json'
import lewdJson from '@data/rules/lewd.json'
import familyJson from '@data/rules/family.json'
import gearJson from '@data/rules/gear.json'
import progressionJson from '@data/rules/progression.json'

const sinks = (progressionJson as unknown as { xp_sinks: Record<'perk' | 'attr' | 'ability', { base: number; mult: number; min_level: number }> }).xp_sinks

/** 數值類的存檔規則（戰敗掉落與難度不是數值，各自有自己的選單） */
export type NumericRule = Exclude<keyof GameOptions, 'defeatLoot' | 'difficulty' | 'customDifficulty' | 'tagChange' | 'trapLure' | 'naturalCrit' | 'classWeapons' | 'parasiteLures'>

/** 存檔規則的分類（設定與開新遊戲依這個分組顯示） */
export type RuleGroup = 'combat' | 'growth' | 'time' | 'adventure' | 'town' | 'lust' | 'adult_events' | 'lewd' | 'rut'

export const RULE_GROUPS: { id: RuleGroup; name: string; adult?: boolean }[] = [
  { id: 'combat', name: '戰鬥' },
  { id: 'growth', name: '成長與報酬' },
  { id: 'time', name: '時間與休息' },
  { id: 'adventure', name: '冒險與事件' },
  { id: 'town', name: '城鎮與交易' },
  { id: 'lust', name: '慾望戰鬥', adult: true },
  { id: 'adult_events', name: '成人向事件', adult: true },
  { id: 'lewd', name: '慾望指標', adult: true },
  { id: 'rut', name: '怪物發情', adult: true },
]

export interface RuleDef {
  group: RuleGroup
  label: string
  hint: string
  default: number
  min: number
  max: number
  step: number
  /** 顯示的單位（倍、小時、天……） */
  unit: string
  /** 設成 0 時的意思（例如「不限期限」） */
  zero?: string
}

export const RULE_DEFS: Record<NumericRule, RuleDef> = {
  rutBasePct: { group: 'rut', label: '怪物發情的基礎機率', hint: '每隻符合條件的怪物開戰時獨立判定。基礎機率加上參戰隊員的女性占比、最高穿著曝露度與平均魅力調整值，再乘以所在地魅氣倍率，最高 50%。設為 0 時隊伍加成仍然生效。', default: monsterTraits.rut_roll.base_pct, min: 0, max: 50, step: 1, unit: '%' },
  xpMult: { group: 'growth', label: '經驗值倍率', hint: '所有經驗值（戰鬥、委託、事件）乘上這個倍率（預設 0.5；2026-11 以前是 1）。', default: 0.5, min: 0.1, max: 5, step: 0.05, unit: '倍' },
  // 多出來的經驗的用途（xpSinks.ts）：第一次的花費與每次的倍率，三種各算各的
  xpPerkBase: { group: 'growth', label: '鑽研特質的起始花費', hint: `用經驗換一次學特質的機會，第一次要多少經驗（預設 ${sinks.perk.base}）；之後每換一次乘上下面的倍率。`, default: sinks.perk.base, min: 100, max: 100000, step: 100, unit: '經驗' },
  xpPerkMult: { group: 'growth', label: '鑽研特質的花費倍率', hint: `每鑽研一次特質，下一次的花費乘上這個倍率（預設 ${sinks.perk.mult}）。1 表示每次一樣。`, default: sinks.perk.mult, min: 1, max: 5, step: 0.1, unit: '倍' },
  xpAttrBase: { group: 'growth', label: '苦練屬性的起始花費', hint: `${sinks.attr.min_level} 級以上用經驗換一點屬性點，第一次要多少經驗（預設 ${sinks.attr.base}）；之後每換一次乘上下面的倍率。`, default: sinks.attr.base, min: 100, max: 100000, step: 100, unit: '經驗' },
  xpAttrMult: { group: 'growth', label: '苦練屬性的花費倍率', hint: `每苦練一次屬性，下一次的花費乘上這個倍率（預設 ${sinks.attr.mult}）。1 表示每次一樣。`, default: sinks.attr.mult, min: 1, max: 5, step: 0.1, unit: '倍' },
  xpAbilityBase: { group: 'growth', label: '鑽研技能的起始花費', hint: `用經驗多學一個技能（三選一），第一次要多少經驗（預設 ${sinks.ability.base}）；之後每換一次乘上下面的倍率。`, default: sinks.ability.base, min: 100, max: 100000, step: 100, unit: '經驗' },
  xpAbilityMult: { group: 'growth', label: '鑽研技能的花費倍率', hint: `每鑽研一次技能，下一次的花費乘上這個倍率（預設 ${sinks.ability.mult}）。1 表示每次一樣。`, default: sinks.ability.mult, min: 1, max: 5, step: 0.1, unit: '倍' },
  moneyMult: { group: 'growth', label: '報酬與戰利品的錢', hint: '委託報酬、特殊任務與事件給的錢、戰鬥與寶箱撿到的錢乘上這個倍率；賣東西與打工的收入、物價不變。', default: 1, min: 0.25, max: 5, step: 0.25, unit: '倍' },
  ambushMult: { group: 'time', label: '休息時被襲擊的機率', hint: `在野外、地下城、旅途上休息時被魔物襲擊的機率乘上這個倍率（預設：近郊 ${pct(companionRules.rest.ambush.wild)}、冒險區域 ${pct(companionRules.rest.ambush.dungeon)}、旅途 ${pct(companionRules.rest.ambush.road)}）。0 表示不會被襲擊；安全房與城裡一直是 0。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會被襲擊' },
  travelEventMult: { group: 'adventure', label: '旅途事件的頻率', hint: '旅途上每天發生事件的機率乘上這個倍率（預設依路況 25%～55%，最高 100%）。0 表示一路平安。', default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '一路平安' },
  deadlineMult: { group: 'time', label: '委託的期限', hint: '公會委託的期限乘上這個倍率（預設城內 3 天、近郊 5 天、冒險區域 7 天＋路程每天 2 天）。0 表示不限期限。只影響之後接的委託；特殊任務的期限不變。', default: 1, min: 0, max: 5, step: 0.25, unit: '倍', zero: '不限期限' },
  shortRestHours: { group: 'time', label: '短休的時間', hint: `短休花幾小時（預設 ${companionRules.rest.short_hours}）。`, default: companionRules.rest.short_hours, min: 0.5, max: 4, step: 0.5, unit: '小時' },
  longRestHours: { group: 'time', label: '長休的時間', hint: `長休花幾小時（預設 ${companionRules.rest.long_hours}）。住旅店照樣住到隔天早上。`, default: companionRules.rest.long_hours, min: 2, max: 12, step: 1, unit: '小時' },
  alertDecayDays: { group: 'town', label: '衛兵警戒多久降一級', hint: `犯案被目擊後，城裡的警戒每隔幾天降 1（預設 ${securityJson.alert.decay_days}）。`, default: securityJson.alert.decay_days, min: 1, max: 30, step: 1, unit: '天' },
  sellRatio: { group: 'town', label: '賣給商店的價格', hint: `把東西賣給商店時拿到基本價的幾 %（預設 ${pct(itemRules.sell_ratio)}）。打造材料與採集品照舊全價收購；地點物價、行情、殺價、聲望、收購遞減照常再乘上去。有店家的折扣（親密度、談來的長期折扣）時，超過約 65% 就可能在同一間店低買高賣、穩賺不賠。`, default: Math.round(itemRules.sell_ratio * 100), min: 10, max: 100, step: 5, unit: '%' },
  sellGlutPct: { group: 'town', label: '收購遞減', hint: '同一間店收購同一類東西（礦石與金屬、皮革與毛皮……）時，每收一件，下一件的收購價降這麼多（最多降 50%），每天慢慢回復，讓跑商不會無限賺。0 表示不遞減。', default: 3, min: 0, max: 10, step: 1, unit: '%', zero: '不遞減' },
  blackMarketGear: { group: 'town', label: '黑市每天的珍品', hint: '地下街裡的黑市每天刷新幾件獨特裝備（物品勾了「也會出現在黑市」的）。0 表示黑市不賣裝備。', default: 3, min: 0, max: 10, step: 1, unit: '件', zero: '不賣裝備' },
  recipeCostMult: { group: 'town', label: '配方的耗材費', hint: '依配方製作（煉金、烹飪……）時，材料表以外另外要的耗材費（瓶子、溶劑、基本食材）乘上這個倍率。0 表示不收耗材費；工坊租金與當場補買的材料照算。調低之後自己做再賣給商店可能有賺頭。', default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不收耗材費' },
  masterEventMult: { group: 'adult_events', label: '主人事件的機率', hint: `被主人帶著時，主人突發事件的機率乘上這個倍率（預設：走動每一步 ${pct(slaveryJson.master_events.step_chance)}、旅行每趟 ${pct(slaveryJson.master_events.travel_chance)}）。0 表示主人不會突然提出要求（離家逾期的「主人要回家」照樣會發生）。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發生' },
  slaveEventMult: { group: 'adult_events', label: '奴隸主動找你的機率', hint: `帶著自己的奴隸時，奴隸主動來找你的機率乘上這個倍率（預設：走動每一步 ${pct(slaveryJson.slave_events.step_chance)}、旅行每趟 ${pct(slaveryJson.slave_events.travel_chance)}）。0 表示奴隸不會主動找你。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發生' },
  parasiteMult: { group: 'adult_events', label: '寄生發作的機率', hint: `身上的寄生物（寄生裝備、淫紋、寄生種子）發作的機率乘上這個倍率（預設：走動每一步 ${pct(parasitesJson.step_chance)}、旅途每天 ${pct(parasitesJson.travel_chance)}、長休之後 ${pct(parasitesJson.rest_chance)}；支配階段加倍）。0 表示不會發作。成人向內容。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發作' },
  dungeonEventMult: { group: 'adventure', label: '地下城事件的機率', hint: '地下城與近郊的事件（觸發陷阱、打開寶箱、採集、安全房長休）的機率乘上這個倍率，普通與成人向的事件都算。0 表示不會發生。', default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發生' },
  adultDungeonMult: { group: 'adult_events', label: '成人地下城事件的比重', hint: '地下城與近郊的成人向事件（色情陷阱、擬態寶箱、花粉、夜襲……）比普通的事件更容易遇到：抽事件時的權重，以及遇到事件的機率裡成人向的那一份，乘上這個倍率。1 表示和普通事件一樣。成人向內容。', default: 1, min: 1, max: 8, step: 0.5, unit: '倍' },
  parasiteEventBoost: { group: 'adult_events', label: '寄生事件的比重', hint: '會帶來寄生物的地下城事件（寶箱裡的黑色內衣、魅魔之箱、夢魔的夜訪、寄生植物的種子……），在主角還沒有那種寄生物時比較容易遇到：抽事件時的權重，以及遇到事件的機率裡那一份，乘上這個倍率（和「成人地下城事件的比重」相乘）。已經有那種寄生物時照常。1 表示不另外加權。成人向內容。', default: 3, min: 1, max: 10, step: 0.5, unit: '倍' },
  exposureDecay: { group: 'lewd', label: '曝露名聲每天淡掉多少', hint: `曝露名聲每天、每個地區淡掉幾點（預設 ${lewdJson.daily.exposure_decay}）。每天一次的頻率不變；0 表示不會淡掉。在城裡穿著曝露的服裝累積、相鄰地區的傳播照舊。成人向內容。`, default: lewdJson.daily.exposure_decay, min: 0, max: 10, step: 1, unit: '點', zero: '不會淡掉' },
  submissionDecay: { group: 'lewd', label: '順從每次回落多少', hint: `沒有奴隸契約時，順從每 ${lewdJson.daily.free_submission_every} 天回落一次，每次幾點（預設 1）。頻率不變；0 表示不會回落。成人向內容。`, default: 1, min: 0, max: 10, step: 1, unit: '點', zero: '不會回落' },
  lewdnessDecay: { group: 'lewd', label: '淫亂每次回落多少', hint: `${lewdJson.daily.idle_days} 天以上沒有親密場景時，淫亂每天回落一次，每次幾點（預設 1），降到預設為止。頻率不變；0 表示不會回落。成人向內容。`, default: 1, min: 0, max: 10, step: 1, unit: '點', zero: '不會回落' },
  sensitivityDecay: { group: 'lewd', label: '敏感每次回落多少', hint: `${lewdJson.daily.sensitivity_idle_days} 天以上沒有親密場景、也沒在戰鬥中高潮時，敏感每天回落一次，每次幾點（預設 1），降到預設為止。頻率不變；0 表示不會回落。成人向內容。`, default: 1, min: 0, max: 10, step: 1, unit: '點', zero: '不會回落' },
  brothelEventMult: { group: 'adult_events', label: '娼館事件的機率', hint: `在娼館打工（接客）結束時發生事件的機率乘上這個倍率（預設 ${pct(lewdJson.brothel.work_event.base)}，淫亂越高越容易，最高 ${pct(lewdJson.brothel.work_event.max)}）。0 表示不會發生。成人向內容。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發生' },
  conceptionMult: { group: 'adult_events', label: '受孕機率', hint: `親密場景之後受孕的機率乘上這個倍率（預設每次 ${pct(familyJson.conception.base)}，依次數與種族加減，最高 ${pct(familyJson.conception.max)}）。只在設定的內容篩選打開「懷孕」時才會受孕；0 表示不會受孕。成人向內容。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會受孕' },
  pregnancyDays: { group: 'adult_events', label: '孕期天數', hint: '懷孕到生產要幾天（預設 40），各階段照比例縮放。只影響之後才懷上的。成人向內容。', default: 40, min: 10, max: 120, step: 1, unit: '天' },
  broodMult: { group: 'adult_events', label: '苗床的機率', hint: `色情戰敗事件沒能擺脫（${pct(parasitesJson.brood_rules?.defeat.fail ?? 0)}）或吃了大虧（${pct(parasitesJson.brood_rules?.defeat.fumble ?? 0)}）時，怪物讓主角變成苗床的機率乘上這個倍率。只在設定的內容篩選打開「怪物的苗床」時才會；0 表示不會。成人向內容。`, default: 1, min: 0, max: 3, step: 0.25, unit: '倍', zero: '不會發生' },
  eventDc: { group: 'adventure', label: '事件檢定的難度', hint: '地下城事件（普通與成人向的都算）與寄生物發作的檢定 DC 加減（這兩種事件的 DC 本來就依層、主角等級與侵蝕度的階段調整）。負數比較容易。', default: 0, min: -10, max: 10, step: 1, unit: 'DC' },
  lustMult: { group: 'lust', label: '慾望戰鬥', hint: '戰鬥中所有慾望增加的倍率（慾望攻擊、媚毒、自己增加的慾望……）。慾望滿了會高潮：我方停止行動一回合、失去一部分生命（不會因此死亡，一場高潮三次倒下）；敵方受到一部分生命的真實傷害（比例見下面三項）。0 表示關閉：沒有慾望條，色情技能不能用，敵人也不用慾望攻擊。成人向內容。', default: 1, min: 0, max: 2, step: 0.25, unit: '倍', zero: '關閉' },
  climaxHpParty: { group: 'lust', label: '高潮扣的生命：我方', hint: `我方（主角、夥伴、在場的友方）慾望滿了高潮時，失去最大生命的這個百分比（預設 ${pct(combatRules.lust.party_climax_hp)}）。最多扣到剩 1，不會因此死亡；一場戰鬥第 ${combatRules.lust.down_after} 次高潮照樣倒下。0 表示高潮不扣生命。成人向內容。`, default: Math.round(combatRules.lust.party_climax_hp * 100), min: 0, max: 100, step: 1, unit: '%', zero: '不扣生命' },
  climaxHpMinion: { group: 'lust', label: '高潮扣的生命：小怪', hint: `一般的怪物與 NPC 敵人慾望滿了高潮時，受到最大生命這個百分比的真實傷害（預設 ${pct(combatRules.lust.enemy_climax_hp)}；不看抗性、減傷，可以致死，最後一擊是高潮算慾望勝利）。0 表示敵人高潮不扣生命，只能靠一般傷害打倒。成人向內容。`, default: Math.round(combatRules.lust.enemy_climax_hp * 100), min: 0, max: 100, step: 1, unit: '%', zero: '不扣生命' },
  bossLustPct: { group: 'lust', label: '頭目的慾望上限', hint: '頭目（BOSS 格的主角、地下城的層主、有低血大招的特殊任務頭目）的慾望條長度：同等級一般怪物的慾望上限 × √(頭目生命 ÷ 一般怪物生命) × 這個百分比（預設 100%）。例如 13 級的頭目大約 250、20 級大約 360。覺得靠魅惑打不滿就調低，想要更耐就調高。成人向內容。', default: 100, min: 25, max: 400, step: 5, unit: '%' },
  climaxHpBoss: { group: 'lust', label: '高潮扣的生命：頭目', hint: `頭目（BOSS 格的主角、地下城的層主、有低血大招的特殊任務頭目）慾望滿了高潮時，受到最大生命這個百分比的真實傷害（預設 ${pct(combatRules.lust.boss_climax_hp)}）。頭目的慾望上限照生命比例（開根號）放大，不會一下子就滿。0 表示頭目高潮不扣生命。成人向內容。`, default: Math.round(combatRules.lust.boss_climax_hp * 100), min: 0, max: 100, step: 1, unit: '%', zero: '不扣生命' },
  extraSlots: { group: 'combat', label: '額外飾品欄的格數', hint: '裝備欄最後的額外飾品欄有幾格（預設 2，最多 8）：首飾、戒指、穿孔、腿部飾品與任何部位的拘束具都能放；放在這裡的拘束具：附魔、材料特性、正的屬性與檢定加值不生效；減值、慾望指標與雙面效應照算（全身上限見慾望戰鬥的「拘束具增益上限」）。開新遊戲一律是預設格數，進遊戲後再調。調少時，超出的格子裡的裝備自動收進行囊（被鎖住的留在身上）。', default: 2, min: 0, max: 8, step: 1, unit: '格', zero: '沒有額外飾品欄' },
  bindCapStat: { group: 'lust', label: '拘束具增益上限：命中、迴避、豁免、傷害、減傷', hint: '修了慾望流派的人，上鎖的拘束具在戰鬥中的增益（雙面效應）全身加總後，命中、迴避、豁免、傷害、減傷每一項最多到這個數（預設 3）。0 表示這幾項沒有增益。成人向內容。', default: 3, min: 0, max: 20, step: 1, unit: '點', zero: '沒有增益' },
  bindCapAp: { group: 'lust', label: '拘束具增益上限：行動點回復', hint: '上鎖的拘束具在戰鬥中給的每回合行動點回復，全身加總最多到這個數（預設 1）。行動點回復對輸出影響很大，調高要小心。0 表示沒有。成人向內容。', default: 1, min: 0, max: 5, step: 1, unit: '點', zero: '沒有增益' },
  bindCapInit: { group: 'lust', label: '拘束具增益上限：先攻', hint: '上鎖的拘束具在戰鬥中給的先攻，全身加總最多到這個數（預設 5）。0 表示沒有。成人向內容。', default: 5, min: 0, max: 20, step: 1, unit: '點', zero: '沒有增益' },
  skillLoadout: { group: 'combat', label: '技能攜帶上限', hint: '每個角色戰鬥時最多帶幾個技能與法術（戲法不算）。學會的能力都留在技能庫，在角色詳情的「能力」頁勾選要帶哪些，戰鬥以外隨時可以換；超過上限時先帶最近學會的。0 表示不限，全部帶上。', default: 12, min: 0, max: 30, step: 1, unit: '個', zero: '不限' },
  gatherMult: { group: 'growth', label: '採集量', hint: '近郊、地下城與特殊地圖的採集點，每一格採到幾份材料（小數的部分是機率，例如 1.5 是一半的機會多 1 份）。古錢的金額不受影響（看「報酬與戰利品的錢」）。', default: 2, min: 1, max: 5, step: 0.5, unit: '份' },
  escapeDc: { group: 'combat', label: '逃跑與撤退的難度', hint: `戰鬥中撤退（預設 DC ${combatRules.flee_dc}）與地下城緊急撤退的 DC 加減。負數比較容易。`, default: 0, min: -10, max: 10, step: 1, unit: 'DC' },
}

/** 存檔規則「職業武器限制」：每個職業的主手能拿哪些武器類型（gear.json 的 classes[].weapons；說明小框用表格列出，見 ClassWeaponsHint.vue） */
export const CLASS_WEAPONS: { cls: string; weapons: string }[] = Object.entries(gearJson.classes as Record<string, { weapons?: string[] }>)
  .filter(([, c]) => c && typeof c === 'object' && c.weapons)
  .map(([id, c]) => ({ cls: className(id), weapons: c.weapons!.length ? c.weapons!.join('、') : '不拿武器' }))

function pct(n: number): string {
  return `${Math.round(n * 100)}%`
}

// ---- 難度（combat.json 的 difficulty）：怪物的生命與輸出的係數，普通 = 1 ----

export type DifficultyCoef = DifficultyCoefs

export interface DifficultyDef extends DifficultyCoef {
  id: Difficulty
  name: string
  /** 小怪的係數，依小怪最淺出現的區域分開（1 人的城郊和 4 人的中層以下差很多）；hp、damage、lust 是頭目的 */
  minions: Record<MinionTier, DifficultyCoef>
  desc: string
}

/** 選單裡的難度（自訂放最後） */
export const DIFFICULTY_IDS: Difficulty[] = ['story', 'easy', 'normal', 'hard', 'epic', 'custom']
/** combat.json 寫好的難度 */
const PRESET_IDS = DIFFICULTY_IDS.filter((id) => id !== 'custom')

/** 自訂難度每一格的範圍 */
export const CUSTOM_COEF = { min: 0.25, max: 5, step: 0.01 }
export const COEF_KEYS = ['hp', 'damage', 'lust'] as const
export const COEF_NAME: Record<(typeof COEF_KEYS)[number], string> = { hp: '生命', damage: '傷害', lust: '慾望上限' }
export const TIER_NAME: Record<MinionTier, string> = { wild: '城郊', outskirts: '地下城周邊', shallow: '淺層', deep: '中層以下' }

function presetDef(id: Difficulty): DifficultyDef {
  const d = combatRules.difficulty.levels.find((l) => l.id === id)
  const hp = d?.hp ?? 1
  const damage = d?.damage ?? 1
  const lust = d?.lust ?? 1
  const minions = Object.fromEntries(MINION_TIERS.map((t) => {
    const m = d?.minions?.[t]
    return [t, { hp: m?.hp ?? hp, damage: m?.damage ?? damage, lust: m?.lust ?? lust }]
  })) as Record<MinionTier, DifficultyCoef>
  return { id, name: d?.name ?? id, hp, damage, lust, minions, desc: d?.desc ?? '' }
}

/** 各難度的係數（照 combat.json 的順序；資料裡沒寫的難度用普通的係數補）。自訂的這裡是普通的係數，存檔裡填的見 difficultyRule */
export const DIFFICULTY_DEFS: Record<Difficulty, DifficultyDef> = {
  ...Object.fromEntries(PRESET_IDS.map((id) => [id, presetDef(id)])),
  custom: { ...presetDef('normal'), id: 'custom', name: '自訂', desc: '自己調頭目與各區域小怪的生命、傷害、慾望上限係數。' },
} as Record<Difficulty, DifficultyDef>

export const DEFAULT_DIFFICULTY: Difficulty =
  (PRESET_IDS as string[]).includes(combatRules.difficulty.default) ? combatRules.difficulty.default as Difficulty : 'normal'

/** 這個存檔的難度（舊存檔沒有、寫壞了都算普通） */
export function difficultyOf(state: Pick<GameState, 'options'> | null | undefined): Difficulty {
  const d = state?.options?.difficulty
  return d && DIFFICULTY_DEFS[d] ? d : DEFAULT_DIFFICULTY
}

/** 一格係數：數字夾在範圍內、對齊步進；不是數字時用 fallback */
function coef(v: unknown, fallback: number): number {
  const n = Number(v)
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return fallback
  const c = Math.max(CUSTOM_COEF.min, Math.min(CUSTOM_COEF.max, n))
  return Math.round(Math.round(c / CUSTOM_COEF.step) * CUSTOM_COEF.step * 100) / 100
}

/** 一組難度係數：從某個難度複製（自訂難度的起點） */
export function customFrom(id: Difficulty): CustomDifficulty {
  const d = DIFFICULTY_DEFS[id] ?? DIFFICULTY_DEFS.normal
  const pick = (c: DifficultyCoef): DifficultyCoefs => ({ hp: c.hp, damage: c.damage, lust: c.lust })
  return { ...pick(d), minions: Object.fromEntries(MINION_TIERS.map((t) => [t, pick(d.minions[t])])) as CustomDifficulty['minions'] }
}

/** 整理存檔裡的自訂難度：每一格夾在範圍內，缺的用普通的係數補 */
export function sanitizeCustomDifficulty(raw: unknown): CustomDifficulty {
  const base = customFrom('normal')
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<string, unknown>> & { minions?: Record<string, Record<string, unknown>> }
  const fix = (src: Record<string, unknown> | undefined, fb: DifficultyCoefs): DifficultyCoefs =>
    Object.fromEntries(COEF_KEYS.map((k) => [k, coef(src?.[k], fb[k])])) as unknown as DifficultyCoefs
  return {
    ...fix(r as Record<string, unknown>, base),
    minions: Object.fromEntries(MINION_TIERS.map((t) => [t, fix(r.minions?.[t], base.minions[t])])) as CustomDifficulty['minions'],
  }
}

/** 這個存檔的難度係數（自訂的照存檔裡填的） */
export function difficultyRule(state: Pick<GameState, 'options'> | null | undefined): DifficultyDef {
  const id = difficultyOf(state)
  if (id !== 'custom') return DIFFICULTY_DEFS[id]
  const c = sanitizeCustomDifficulty(state?.options?.customDifficulty)
  return { ...DIFFICULTY_DEFS.custom, hp: c.hp, damage: c.damage, lust: c.lust, minions: c.minions }
}

/** 一隻怪物在這個難度的係數：層主與有低血大招的特殊任務頭目用頭目的係數，其他小怪依最淺出現的區域 */
export function difficultyFor(def: DifficultyDef, enemyId: string): DifficultyCoef {
  if (isLayerBoss(enemyId) || Object.keys(enemies[enemyId]?.ability_hp_below ?? {}).length) return def
  return def.minions[minionTier(enemyId)]
}

/** 選單上的一行說明：頭目與各區域小怪的係數（慾望上限是 1 的不寫） */
export function difficultySummary(def: DifficultyDef): string {
  const f = (c: DifficultyCoef) => `生命 ×${c.hp}、傷害 ×${c.damage}${c.lust !== 1 ? `、慾望上限 ×${c.lust}` : ''}`
  const m = def.minions
  const same = MINION_TIERS.every((t) => m[t].hp === def.hp && m[t].damage === def.damage && m[t].lust === def.lust)
  if (same) return `怪物${f(def)}`
  return `頭目${f(def)}；小怪 郊外${f(m.wild)}・周邊${f(m.outskirts)}・淺層${f(m.shallow)}・中層以下${f(m.deep)}`
}

/** 存檔規則「黑市賣寄生物的引子」：預設賣（舊存檔沒有這一項也算賣），只有明確關掉才不賣 */
export function parasiteLuresOn(state: Pick<GameState, 'options'> | null | undefined): boolean {
  return state?.options?.parasiteLures !== false
}

/** 讀一項存檔規則（沒有設定、不是數字時用預設，超出範圍的夾回來） */
export function gameRule(state: Pick<GameState, 'options'> | null | undefined, key: NumericRule): number {
  const d = RULE_DEFS[key]
  const v = Number(state?.options?.[key])
  if (state?.options?.[key] === undefined || !Number.isFinite(v)) return d.default
  // 整數的規則（步進是整數）取整數
  return Math.max(d.min, Math.min(d.max, Number.isInteger(d.step) ? Math.round(v) : v))
}

/** 整理存檔規則：數值夾在範圍內，和預設一樣的不存 */
export function sanitizeRules(raw: Partial<Record<NumericRule, unknown>> | undefined): Partial<Pick<GameOptions, NumericRule>> {
  const out: Partial<Pick<GameOptions, NumericRule>> = {}
  for (const key of Object.keys(RULE_DEFS) as NumericRule[]) {
    const v = raw?.[key]
    if (v === undefined || v === null || v === '') continue
    const n = gameRule({ options: { defeatLoot: 'half', [key]: Number(v) } }, key)
    if (n !== RULE_DEFS[key].default) out[key] = n
  }
  return out
}

/** 報酬類的錢乘上倍率（委託報酬、戰利品）；負數（花費）不變 */
export function rewardMoney(state: Pick<GameState, 'options'>, cc: number): number {
  return cc > 0 ? Math.round(cc * gameRule(state, 'moneyMult')) : cc
}
