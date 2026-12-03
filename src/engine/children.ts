// 嬰兒（成人向的懷孕之後，docs/FAMILY.md 第 7 節）。
// - 嬰兒不是 NPC：存在 state.children，不進 NPC 登錄，所以不會出現在「這裡的人」、人際關係的互動、性經歷、
//   NPC 私生活、娼館、奴隸市場、拍賣會、調教、戰鬥……任何成人系統。交給 AI 時也只在一般的敘事寫一行。
// - 成年以前住在神殿的育幼院或自己的房子；成年後在養育地的城鎮成為冒險者，保留家庭檔案。
// - 不在隊上的人生的嬰兒自動安排：主角有房子送房子（母親那座城的優先，否則照路程最近的），沒有房子送母親那座城的神殿
//   （那座城沒有神殿時送到最近有神殿的聚落）。

import { gainCondition, pcOf } from './party'
import { findLocation, geography, homeRules, isSettlement, itemDef, locationName, type Location } from './data'
import { hasNursery } from './rooms'
import { familyRules } from './pregMarks'
import { formatMoney } from './money'
import { blockKeys, settlementArea } from './grid'
import { commitReport, START_LOCATION } from './state'
import { generateNpc, hashString } from './npcs'
import { Rng } from './rng'
import { ensureRelationship } from './social'
import { baseReport } from './town'
import { shortestPath } from './world'
import type { ChildPlace, ChildRecord, GameState, Home, Report } from './types'

interface NurseryRules { fee_cc: number; escort_cc_per_day: number }
const nursery = () => familyRules.nursery as NurseryRules

const TAG = '家人'

export function childrenOf(state: GameState): ChildRecord[] {
  return state.children ?? []
}

export function childById(state: GameState, id: string): ChildRecord | undefined {
  return childrenOf(state).find((c) => c.id === id)
}

/** 自己買的房子（主人的家不算） */
export function ownHomes(state: GameState): Home[] {
  return Object.values(state.homes ?? {}).filter((h) => !h.master)
}

/** 這座聚落有沒有神殿 */
export function hasTemple(location: string): boolean {
  const loc = findSettlement(location)
  // 和 storyMods.ts 的 hasFacility 一樣看固定地圖（不引用 storyMods：會循環引用）
  return !!loc && blockKeys(loc.id).some((k) => settlementArea(k, false)?.cells.some((c) => c.kind === 'temple'))
}

function findSettlement(id: string | undefined): Location | undefined {
  const loc = findLocation(id)
  return loc && isSettlement(loc) ? loc : undefined
}

/** 路程（天，取最短的那一端）；走不到時是很大的數 */
function roadDays(from: string, to: string): number {
  return shortestPath(from, to)?.days[0] ?? 1e6
}

/** 離這裡最近、有神殿的聚落（自己有神殿就是自己）；整個世界都沒有神殿時回到原地 */
export function nearestTemple(from: string): string {
  if (hasTemple(from)) return from
  let best: { id: string; days: number } | undefined
  for (const l of geography.locations) {
    if (!isSettlement(l) || !hasTemple(l.id)) continue
    const days = roadDays(from, l.id)
    if (!best || days < best.days) best = { id: l.id, days }
  }
  return best?.id ?? from
}

/** 嬰兒在哪裡的一句話 */
export function placeText(state: GameState, where: ChildPlace): string {
  if (where.kind === 'temple') return `${locationName(where.location)}的神殿育幼院`
  const home = state.homes?.[where.home]
  return home ? `自己的房子「${home.name}」（${locationName(home.location)}）` : '自己的房子'
}

/** 嬰兒所在的聚落 */
export function placeLocation(state: GameState, where: ChildPlace): string | undefined {
  return where.kind === 'temple' ? where.location : state.homes?.[where.home]?.location
}

/**
 * 不在隊上的人生的嬰兒自動送去哪裡（決定 12）：主角有房子送房子（母親那座城的優先，否則照路程最近的），
 * 沒有房子送母親那座城的神殿（沒有神殿時送到最近有神殿的聚落）
 */
export function autoPlace(state: GameState, motherLocation: string): ChildPlace {
  const homes = ownHomes(state)
  if (homes.length) {
    const here = homes.find((h) => h.location === motherLocation)
    const home = here ?? [...homes].sort((a, b) => roadDays(motherLocation, a.location) - roadDays(motherLocation, b.location))[0]!
    return { kind: 'home', home: home.id }
  }
  return templePlace(state, nearestTemple(motherLocation))
}

function templePlace(state: GameState, location: string): ChildPlace {
  return { kind: 'temple', location, since: state.time.day, paidUntil: state.time.day }
}

/** 生產之後可以選的地方：這座城的神殿、這座城自己的房子（都沒有時只能照自動安排） */
export function birthPlaceOptions(state: GameState): { id: string; label: string; place: ChildPlace }[] {
  const loc = state.location
  const out: { id: string; label: string; place: ChildPlace }[] = []
  for (const h of ownHomes(state).filter((x) => x.location === loc)) out.push({ id: h.id, label: `自己的房子「${h.name}」`, place: { kind: 'home', home: h.id } })
  if (hasTemple(loc)) out.push({ id: 'temple', label: `${locationName(loc)}的神殿育幼院（每天 ${formatMoney(nursery().fee_cc)}）`, place: templePlace(state, loc) })
  return out
}

/** 新增一個嬰兒（回傳記錄） */
export function addChild(state: GameState, child: Omit<ChildRecord, 'id'>): ChildRecord {
  const list = (state.children ??= [])
  const n = list.reduce((max, c) => Math.max(max, Number(c.id.slice(1)) || 0), 0) + 1
  const rec: ChildRecord = { id: `c${n}`, ...child }
  list.push(rec)
  return rec
}

export function adulthoodDay(child: ChildRecord): number {
  return child.adult?.day ?? child.born + familyRules.child_growth.adult_days
}

/** 跨過成年日就建立一次冒險者；用家庭檔案保留親子關係與寄養紀錄 */
export function tickChildren(state: GameState) {
  for (const child of childrenOf(state)) {
    const day = adulthoodDay(child)
    if (child.adult || state.time.day < day) continue
    const location = (findSettlement(placeLocation(state, child.where))
      ?? findSettlement(pcOf(state).birthplace)
      ?? findSettlement(state.location))?.id ?? START_LOCATION
    const rng = new Rng(hashString(`${state.seed}:child:${child.id}`))
    const parents = [`母親是${child.mother.name}`, child.father ? `父親是${child.father.name}` : '父親不明'].join('，')
    const rec = generateNpc(state, rng, {
      kind: 'adventurer',
      name: child.name,
      gender: child.gender,
      race: child.race,
      level: 1,
      location,
      haunts: [{ location, zone: 'town', weight: 1 }],
      background: `${parents}。已成年，在${locationName(location)}開始冒險者生涯。`,
    }, 'child')
    rec.adventurerSince = day
    child.adult = { npc: rec.id, day }
    const rel = ensureRelationship(state, rec)
    rel.firstMet = rel.lastSeen = { time: { ...state.time }, location }
    rel.toPlayer = child.mother.id === 'pc' || child.father?.id === 'pc' ? '你的孩子，已成年並成為冒險者。' : '由你照顧長大，已成年並成為冒險者。'
    if (child.mother.id !== 'pc') rel.toOthers[child.mother.id] = '母親'
    if (child.father?.id && child.father.id !== 'pc') rel.toOthers[child.father.id] = '父親'
    ;(state.familyNotices ??= []).push(`${child.name}成年了，在${locationName(location)}成為一名冒險者。`)
  }
}

// ---- 神殿的育幼院 ----

/** 欠了幾天的寄養費（寄養的第一天不收，成年日起停止計費） */
export function owedDays(state: GameState, c: ChildRecord): number {
  return c.where.kind === 'temple' ? Math.max(0, Math.min(state.time.day, adulthoodDay(c) - 1) - c.where.paidUntil) : 0
}

export function owedFee(state: GameState, c: ChildRecord): number {
  return owedDays(state, c) * nursery().fee_cc
}

/** 寄在這座城神殿的嬰兒 */
export function childrenAtTemple(state: GameState, location: string): ChildRecord[] {
  return nurseryAccounts(state, location).filter((c) => !c.adult)
}

function nurseryAccounts(state: GameState, location: string) {
  return childrenOf(state).filter((c) => c.where.kind === 'temple' && c.where.location === location)
}

/** 這座城神殿育幼院欠的寄養費 */
export function templeDebt(state: GameState, location = state.location): number {
  return nurseryAccounts(state, location).reduce((sum, c) => sum + owedFee(state, c), 0)
}

/** 已繳的天數之後還能預繳幾天，最多繳到成年前一天 */
function prepayDays(state: GameState, c: ChildRecord, days: number): number {
  if (c.adult || c.where.kind !== 'temple') return 0
  const left = adulthoodDay(c) - 1 - Math.max(state.time.day, c.where.paidUntil)
  return Math.max(0, Math.min(Math.floor(days), left))
}

export function nurseryPrepayCost(state: GameState, days: number): number {
  const total = childrenAtTemple(state, state.location).reduce((sum, c) => sum + prepayDays(state, c, days), 0)
  return total * nursery().fee_cc
}

/** 神殿的其他服務（治療、解咒、洗刺青、診察）：欠了寄養費要先繳清 */
export function nurseryRefusal(state: GameState): string | undefined {
  const debt = templeDebt(state)
  return debt > 0 ? `先繳清育幼院的寄養費（${formatMoney(debt)}），神殿才肯替你做別的事` : undefined
}

function nurseryReport(state: GameState, hours: number, scene: string): Report {
  const report = baseReport(state, 'social', hours)
  report.location.scene = scene
  report.outcome = { result: 'neutral', tags: [TAG] }
  report.narration = { pov: 'second_person', length: 'short' }
  return report
}

/** 繳寄養費：把欠的繳清，再預繳 days 天 */
export function payNursery(state: GameState, days = 0): Report {
  const accounts = nurseryAccounts(state, state.location)
  if (!accounts.length) throw new Error('這座神殿沒有寄養你的孩子')
  const owed = templeDebt(state)
  const prepay = nurseryPrepayCost(state, days)
  const cost = owed + prepay
  if (cost <= 0) throw new Error('沒有欠寄養費')
  if (state.money_cc < cost) throw new Error('金錢不足')
  for (const c of accounts) {
    if (c.where.kind !== 'temple') continue
    const ahead = prepayDays(state, c, days)
    const through = Math.min(state.time.day, adulthoodDay(c) - 1)
    c.where.paidUntil = Math.max(c.where.paidUntil, through) + ahead
  }
  const report = nurseryReport(state, 0.2, `${locationName(state.location)}的神殿育幼院`)
  report.changes.money_cc = -cost
  report.outcome.summary = `繳了育幼院的寄養費 ${formatMoney(cost)}${prepay ? `（含預繳 ${formatMoney(prepay)}）` : ''}。`
  return commitReport(state, report)
}

/** 這個嬰兒現在能不能探望：人在育幼院那座城（站在神殿裡由畫面決定），或在那棟房子裡 */
export function visitChild(state: GameState, id: string): Report {
  const c = childById(state, id)
  if (!c) throw new Error('沒有這個孩子')
  if (c.adult) throw new Error(`${c.name}已經成年了`)
  if (placeLocation(state, c.where) !== state.location) throw new Error(`${c.name}不在這座城`)
  const pc = pcOf(state)
  const report = nurseryReport(state, 0.5, placeText(state, c.where))
  // 家裡有生效的育嬰室：家人的笑容多持續一次長休（rooms.ts）
  const home = c.where.kind === 'home' ? state.homes?.[c.where.home] : undefined
  gainCondition(pc, home && hasNursery(home) ? homeRules.rooms.nursery_condition : 'family_smile', report)
  report.outcome.summary = `去看了${c.name}。${c.name}睡得很熟，小手抓著你的手指不放。`
  report.narration = { pov: 'second_person', length: 'short', focus: ['看孩子的溫馨片刻'] }
  return commitReport(state, report)
}

/** 搖籃的數量 */
function cribsIn(home: Home): number {
  let n = 0
  for (const a of Object.values(home.areas)) for (const c of a.cells) if (c.furniture && itemDef(c.furniture)?.furniture?.function === 'crib') n++
  return n
}

/** 住在這棟房子的嬰兒 */
export function childrenAtHome(state: GameState, homeId: string): ChildRecord[] {
  return childrenOf(state).filter((c) => !c.adult && c.where.kind === 'home' && c.where.home === homeId)
}

/** 收起搖籃時：搖籃數不能少於住在家裡的嬰兒數 */
export function cribRefusal(state: GameState, home: Home): string | undefined {
  const kids = childrenAtHome(state, home.id).length
  const cribs = cribsIn(home)
  return kids && cribs && cribs <= kids ? '搖籃上睡著孩子，先把孩子送去別的地方' : undefined
}

/**
 * 把嬰兒送到別的地方：to 是 'temple'（某座城的神殿，location）或房子的 id。
 * 同一座城不用錢；別的城由神殿派人護送，費用照路程（escort_cc_per_day × 天數）。原本在育幼院欠的寄養費一起繳清
 */
export function moveChild(state: GameState, id: string, to: ChildDest): Report {
  const c = childById(state, id)
  if (!c) throw new Error('沒有這個孩子')
  if (c.adult) throw new Error(`${c.name}已經成年了`)
  const from = placeLocation(state, c.where)
  if (from !== state.location) throw new Error(`要到${c.name}所在的城裡才能安排`)
  let dest: ChildPlace
  if (to.kind === 'home') {
    const home = state.homes?.[to.home]
    if (!home || home.master) throw new Error('沒有這棟房子')
    if (c.where.kind === 'home' && c.where.home === home.id) throw new Error(`${c.name}已經在這裡了`)
    dest = { kind: 'home', home: home.id }
  } else {
    if (!hasTemple(to.location)) throw new Error(`${locationName(to.location)}沒有神殿`)
    if (c.where.kind === 'temple' && c.where.location === to.location) throw new Error(`${c.name}已經在這裡了`)
    dest = templePlace(state, to.location)
  }
  const target = placeLocation(state, dest)!
  const days = target === from ? 0 : Math.max(1, Math.ceil(roadDays(from, target)))
  const escort = days * nursery().escort_cc_per_day
  const owed = owedFee(state, c)
  const cost = escort + owed
  if (state.money_cc < cost) throw new Error(`金錢不足（要 ${formatMoney(cost)}）`)
  const report = nurseryReport(state, 0.5, placeText(state, c.where))
  if (cost) report.changes.money_cc = -cost
  const where = placeText(state, dest)
  c.where = dest
  const fees = [owed ? `繳清寄養費 ${formatMoney(owed)}` : '', escort ? `請神殿派人護送 ${formatMoney(escort)}` : ''].filter(Boolean).join('、')
  report.outcome.summary = `把${c.name}送到${where}${fees ? `（${fees}）` : ''}。`
  return commitReport(state, report)
}

export type ChildDest = { kind: 'temple'; location: string } | { kind: 'home'; home: string }

/**
 * 可以把這個孩子送去的別的城（玩家回報：在別的城生了孩子，搬不回常住的城）：自己在別的城的房子，
 * 以及那些城、和這座城以外的神殿育幼院（有自己房子的城）。cost 是護送費加上欠的寄養費（moveChild 收的錢）
 */
export function childMoveOptions(state: GameState, c: ChildRecord): { to: ChildDest; label: string; cost: number }[] {
  if (c.adult) return []
  const from = placeLocation(state, c.where)
  if (!from) return []
  const owed = owedFee(state, c)
  const cost = (loc: string) => Math.max(1, Math.ceil(roadDays(from, loc))) * nursery().escort_cc_per_day + owed
  const homes = ownHomes(state).filter((h) => h.location !== from)
  const temples = [...new Set(homes.map((h) => h.location))].filter((l) => hasTemple(l))
  return [
    ...homes.map((h) => ({ to: { kind: 'home' as const, home: h.id }, label: placeText(state, { kind: 'home', home: h.id }), cost: cost(h.location) })),
    ...temples.map((l) => ({ to: { kind: 'temple' as const, location: l }, label: `${locationName(l)}的神殿育幼院`, cost: cost(l) })),
  ]
}

/** 交給 AI 的一般敘事：主角的孩子在哪裡（成人場景的提示詞不送，見 narrator/prompt.ts） */
export function childrenNote(state: GameState): string {
  const list = childrenOf(state).filter((c) => !c.adult)
  if (!list.length) return ''
  const parent = (p: { id?: string; name: string }) => (p.id === 'pc' ? '主角' : p.name)
  const parents = (c: ChildRecord) => `母親${parent(c.mother)}、${c.father ? `父親${parent(c.father)}` : '父親不明'}`
  return `主角照顧的孩子（嬰兒）：${list.map((c) => `${c.name}（${parents(c)}；${placeText(state, c.where)}）`).join('、')}`
}

