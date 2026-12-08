import 'fake-indexeddb/auto'
import { editableWorld } from './testWorld'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { applyContent, emptyMods } from '@/engine/mods'
import { useContent, VANILLA, VANILLA_NAME } from '@/stores/content'
import { useGame } from '@/stores/game'
import { idbGet, idbPut, MAX_VERSIONS, portraitKey, usePortraits, type PortraitRecord } from '@/stores/portraits'
import { currentStore, preloadCurrent } from '@/stores/saves'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 250, 251])
// fake-indexeddb 用 Node 的 structuredClone：happy-dom 的 Blob 存進去會變成普通物件，改用 Node 的 Blob
globalThis.Blob = NodeBlob as unknown as typeof Blob
const image = () => new Blob([PNG], { type: 'image/png' }) as File

async function clearDb() {
  const g = useGame()
  for (const m of await (await import('@/stores/saves')).slotStore().list()) await g.deleteSlot(m.id)
  await currentStore().clear()
  await usePortraits().pruneExcept(new Set())
}

beforeEach(async () => {
  localStorage.clear()
  setActivePinia(createPinia())
  await clearDb()
  setActivePinia(createPinia())
})
afterEach(() => applyContent(emptyMods()))

describe('current game in IndexedDB', () => {
  it('writes the auto-save to IndexedDB and reads it back on the next start', async () => {
    const g = useGame()
    g.start('艾倫', 'human', 'fighter')
    await g.flushed()
    expect(currentStore().kind).toBe('indexeddb')
    expect(localStorage.getItem('elondia.save')).toBeNull()
    await preloadCurrent()
    setActivePinia(createPinia())
    // 啟動時不會自動進入遊戲：首頁按「繼續」才載入
    const next = useGame()
    expect(next.state).toBeNull()
    expect(next.resumeMeta?.pcName).toBe('艾倫')
    expect(next.continueGame()).toBe(true)
    expect(next.state!.party[0]!.name).toBe('艾倫')
  })
})

describe('exported saves carry custom content and portraits', () => {
  it('bundles the custom content and, when asked, this game’s portraits', async () => {
    const g = useGame()
    const c = editableWorld()
    c.saveItem('月光草', { category: 'material', price_cc: 5, tags: [], custom: true })
    g.start('艾倫', 'human', 'fighter')
    const portraits = usePortraits()
    await portraits.upload(portraitKey(g.state!, 'pc'), image())
    await portraits.upload('999:pc', image())

    const plain = JSON.parse((await g.exportFile())!.text)
    expect(plain.content.items['月光草']).toMatchObject({ custom: true })
    expect(plain.portraits).toBeUndefined()
    expect(JSON.parse((await g.exportFile(undefined, { content: false }))!.text).content).toBeUndefined()

    const full = JSON.parse((await g.exportFile(undefined, { portraits: true }))!.text)
    // 只有這一局的圖
    expect(Object.keys(full.portraits)).toEqual(['pc'])
    expect(full.portraits.pc.data).toMatch(/^data:image\/png;base64,/)
  })

  it('leaves uploaded icons out of save slots and exports, and still recognises the same world on import', async () => {
    const g = useGame()
    const c = editableWorld()
    const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    c.saveItem('月光草', { category: 'material', price_cc: 5, tags: [], custom: true, icon: ICON })
    c.saveCategoryIcon('food', ICON)
    expect(c.mods.items['月光草']!.icon).toBe(ICON)
    g.start('艾倫', 'human', 'fighter')
    await g.saveToSlot('有圖示')
    const slot = g.slots.find((m) => m.name === '有圖示')!
    // 存檔欄位本身也不帶
    const { slotStore } = await import('@/stores/saves')
    expect(JSON.stringify((await slotStore().get(slot.id))!.content)).not.toContain('data:image')
    const text = (await g.exportFile(slot.id))!.text
    expect(text).not.toContain('data:image')
    const out = JSON.parse(text)
    expect(out.content.items['月光草']).toMatchObject({ custom: true })
    expect(out.content.categoryIcons).toEqual({})
    // 世界本身的圖示還在；首頁匯入同一個世界的存檔時不會因為少了圖示而另建世界
    expect(c.mods.items['月光草']!.icon).toBe(ICON)
    g.state = null
    expect(g.previewImport(text).newWorld).toBeUndefined()
  })

  it('records the world name, and exports a vanilla save without any content', async () => {
    const g = useGame()
    const c = editableWorld()
    c.renameWorld(c.active, '月光世界')
    c.saveItem('月光草', { category: 'material', price_cc: 5, tags: [], custom: true })
    g.start('艾倫', 'human', 'fighter')
    const own = JSON.parse((await g.exportFile())!.text)
    expect(own.state.world).toEqual({ id: c.active, name: '月光世界' })
    expect(own.content.items['月光草']).toBeTruthy()
    // 原版世界的存檔：標明原版、不附目前世界的內容
    await g.saveToSlot('月光')
    g.state = null
    g.start('貝拉', 'elf', 'ranger', undefined, {}, VANILLA)
    await g.saveToSlot('原版')
    g.state = null
    c.switchWorld(c.worlds[0]!.id)
    const slot = g.slots.find((m) => m.name === '原版')!
    const vanilla = JSON.parse((await g.exportFile(slot.id))!.text)
    expect(vanilla.state.world).toEqual({ id: VANILLA, name: VANILLA_NAME })
    expect(vanilla.content).toBeUndefined()
  })

  it('refuses an in-game import from another world, and turns a home import into a new world', async () => {
    const g = useGame()
    const c = editableWorld()
    c.renameWorld(c.active, '月光世界')
    c.saveItem('月光草', { category: 'material', price_cc: 5, tags: [], custom: true })
    g.start('艾倫', 'human', 'fighter')
    const text = (await g.exportFile())!.text
    const moonlight = c.active

    // 另一個世界的遊戲中：拒絕，請回首頁匯入
    g.state = null
    c.switchWorld(c.createWorld('別的世界'))
    g.start('貝拉', 'elf', 'ranger')
    expect(g.previewImport(text).blocked).toContain('請回首頁匯入')
    const before = g.slots.length
    await g.importFile(text, 'save.json')
    expect(g.error).toContain('請回首頁匯入')
    expect(g.slots).toHaveLength(before)
    g.error = null

    // 首頁：世界存在而且內容一樣，照舊指向它
    g.state = null
    expect(g.previewImport(text).newWorld).toBeUndefined()
    // 世界的內容改過：用附帶的內容建立新世界，同名時加 4 位數字（預覽的名稱就是實際建立的）
    c.switchWorld(moonlight)
    c.saveItem('月光草', { category: 'material', price_cc: 9, tags: [], custom: true })
    const worlds = c.worlds.length
    const preview = g.previewImport(text).newWorld
    expect(preview).toMatch(/^月光世界\d{4}$/)
    await g.importFile(text, 'save.json')
    expect(c.worlds).toHaveLength(worlds + 1)
    const created = c.worlds.at(-1)!
    expect(created.name).toBe(preview)
    expect(created.mods.items['月光草']!.price_cc).toBe(5)
    const slot = await (await import('@/stores/saves')).slotStore().get(g.slots.find((m) => m.name === 'save')!.id)
    expect(slot!.state.world).toEqual({ id: created.id, name: created.name })
    // 目前的世界沒有被動到
    expect(c.worlds.find((w) => w.id === moonlight)!.mods.items['月光草']!.price_cc).toBe(9)
    // 同一個檔案再匯入一次：沿用剛建立的世界，不再多建一個
    expect(g.previewImport(text).newWorld).toBeUndefined()
    await g.importFile(text, 'again.json')
    expect(c.worlds).toHaveLength(worlds + 1)
    const again = await (await import('@/stores/saves')).slotStore().get(g.slots.find((m) => m.name === 'again')!.id)
    expect(again!.state.world).toEqual({ id: created.id, name: created.name })

    // 世界不存在：用存檔世界的名字建立
    c.deleteWorld(moonlight)
    c.deleteWorld(created.id)
    await g.importFile(text, 'save2.json')
    expect(c.worlds.at(-1)!.name).toBe('月光世界')

    // 沒有記世界的舊匯出檔，但附了自訂內容：一樣建立新的世界，內容不會被丟掉
    const legacy = JSON.parse(text)
    delete legacy.state.world
    legacy.content.items['月光草'].price_cc = 7
    await g.importFile(JSON.stringify(legacy), 'legacy.json')
    const made = c.worlds.at(-1)!
    expect(made.name).toBe('匯入的世界')
    expect(made.mods.items['月光草']!.price_cc).toBe(7)
    const old = await (await import('@/stores/saves')).slotStore().get(g.slots.find((m) => m.name === 'legacy')!.id)
    expect(old!.state.world).toEqual({ id: made.id, name: '匯入的世界' })
  })

  it('restores bundled portraits and cleans up portraits no save uses', async () => {
    const g = useGame()
    g.start('艾倫', 'human', 'fighter')
    const seed = g.state!.seed
    const portraits = usePortraits()
    await portraits.upload(portraitKey(g.state!, 'pc'), image())
    const text = (await g.exportFile(undefined, { portraits: true }))!.text
    expect(g.previewImport(text).portraits).toBe(1)

    // 開新的一局：上一局沒有存檔，形象圖被清掉
    g.start('貝拉', 'elf', 'ranger')
    await new Promise((r) => setTimeout(r, 50))
    expect(await portraits.countFor(seed)).toBe(0)

    // 匯入附有圖片的存檔：還原
    await g.importFile(text, 'save.json', { portraits: true })
    expect(await portraits.countFor(seed)).toBe(1)
    expect(g.notice).toContain('還原 1 張形象圖')
    const back = await (await import('@/stores/saves')).slotStore().get(g.slots[0]!.id)
    // 圖片不留在存檔欄位裡
    expect(back!.portraits).toBeUndefined()
    // 還原的圖一個位元都沒變
    const again = JSON.parse((await g.exportFile(g.slots[0]!.id, { portraits: true }))!.text)
    expect(again.portraits.pc.data).toBe(JSON.parse(text).portraits.pc.data)

    // 刪掉那個存檔欄位：圖也跟著清掉
    await g.deleteSlot(g.slots[0]!.id)
    expect(await portraits.countFor(seed)).toBe(0)
    expect(g.notice).toContain('清掉 1 張')
  })

  it('round-trips collected portraits and bindings without duplicating the main portrait or exporting drafts', async () => {
    const game = useGame()
    game.start('艾倫', 'human', 'fighter')
    const { seed } = game.state!
    const key = portraitKey(game.state!, 'pc')
    const portraits = usePortraits()
    await portraits.upload(key, image())
    await portraits.upload(key, image())
    const main = await portraits.collectPortrait(key)
    const attack = await portraits.addLibraryPortrait(key, { blob: image(), time: 123 })
    await portraits.renamePortrait(key, attack, '晨曦斬')
    await portraits.setPortraitPurpose(key, 'melee', attack)
    await portraits.setPortraitSkills(key, attack, ['righteous_strike', 'divine_smite'])
    const scene = `${seed}:@scene:report-1`
    await idbPut(scene, { blob: image(), time: 456 })

    const plain = JSON.parse((await game.exportFile())!.text)
    expect(plain.portraits).toBeUndefined()
    expect(plain.portraitLibrary).toBeUndefined()
    const text = (await game.exportFile(undefined, { portraits: true }))!.text
    const attached = JSON.parse(text)
    expect(Object.keys(attached.portraits).sort()).toEqual(['@scene:report-1', 'pc'])
    expect(attached.portraitLibrary.pc).toEqual({
      images: { [main]: null, [attack]: expect.objectContaining({ data: expect.stringMatching(/^data:image\/png;base64,/) }) },
      purposes: { melee: attack },
      skills: { righteous_strike: attack, divine_smite: attack },
      names: { [attack]: '晨曦斬' },
    })
    expect(game.previewImport(text).portraits).toBe(3)
    expect(await portraits.countFor(seed)).toBe(3)

    await portraits.pruneExcept(new Set())
    await game.importFile(text, '無圖.json', { portraits: false })
    expect(await portraits.countFor(seed)).toBe(0)
    await game.importFile(text, '附圖.json', { portraits: true })
    expect(await portraits.countFor(seed)).toBe(3)
    const restored = await portraits.loadLibrary(key)
    expect(restored).toMatchObject({
      mainId: main,
      bindings: { purposes: { melee: attack }, skills: { righteous_strike: attack, divine_smite: attack } },
      names: { [attack]: '晨曦斬' },
    })
    expect(restored.images).toHaveLength(2)
    expect(new Uint8Array(await (await portraits.libraryPortraitBlob(key, attack))!.arrayBuffer())).toEqual(PNG)
    expect(await idbGet<PortraitRecord>(scene)).toMatchObject({ time: 456 })
    const slot = game.slots.find((entry) => entry.name === '附圖')!
    const saved = await (await import('@/stores/saves')).slotStore().get(slot.id)
    expect(saved?.portraitLibrary).toBeUndefined()
    expect(JSON.parse((await game.exportFile(slot.id, { portraits: true }))!.text).portraitLibrary).toEqual(attached.portraitLibrary)
  })

  it('round-trips a renamed built-in portrait without exporting the built-in image', async () => {
    const game = useGame()
    game.start('艾倫', 'human', 'fighter')
    const key = portraitKey(game.state!, 'npc_ael')
    const portraits = usePortraits()
    await portraits.renamePortrait(key, 'builtin', '旅途中的艾爾')
    const text = (await game.exportFile(undefined, { portraits: true }))!.text
    expect(JSON.parse(text).portraitLibrary.npc_ael).toMatchObject({ images: {}, names: { builtin: '旅途中的艾爾' } })
    expect(game.previewImport(text)).toMatchObject({ portraits: 0, hasPortraitLibrary: true })

    await portraits.pruneExcept(new Set())
    await game.importFile(text, '內建形象名稱.json', { portraits: true })
    expect(await portraits.loadLibrary(key)).toMatchObject({ images: [], names: { builtin: '旅途中的艾爾' } })
  })

  it('round-trips uses assigned to a built-in portrait without exporting any images', async () => {
    const game = useGame()
    game.start('艾倫', 'human', 'fighter')
    const { seed } = game.state!
    const key = `${seed}:npc_ael`
    const portraits = usePortraits()
    await expect(portraits.setPortraitPurpose(`${seed}:pc`, 'injured', 'builtin')).rejects.toThrow('沒有內建立繪')
    await portraits.setPortraitPurpose(key, 'injured', 'builtin')
    await portraits.setPortraitPurpose(key, 'casting', 'builtin')
    const text = (await game.exportFile(undefined, { portraits: true }))!.text
    expect(JSON.parse(text).portraitLibrary.npc_ael).toEqual({ images: {}, purposes: { injured: 'builtin', casting: 'builtin' }, skills: {} })
    expect(game.previewImport(text)).toMatchObject({ portraits: 0, hasPortraitLibrary: true })

    await portraits.pruneExcept(new Set())
    await game.importFile(text, '內建立繪用途.json', { portraits: true })
    expect((await portraits.loadLibrary(key)).bindings.purposes).toEqual({ injured: 'builtin', casting: 'builtin' })
  })

  it('round-trips skill bindings to a built-in portrait without exporting any images', async () => {
    const game = useGame()
    game.start('艾倫', 'human', 'fighter')
    const { seed } = game.state!
    const key = `${seed}:npc_ael`
    const portraits = usePortraits()
    await expect(portraits.setPortraitSkills(`${seed}:pc`, 'builtin', ['divine_smite'])).rejects.toThrow('沒有內建立繪')
    await portraits.setPortraitSkills(key, 'builtin', ['righteous_strike', 'divine_smite'])
    const text = (await game.exportFile(undefined, { portraits: true }))!.text
    const skills = { righteous_strike: 'builtin', divine_smite: 'builtin' }
    expect(JSON.parse(text).portraitLibrary.npc_ael).toEqual({ images: {}, purposes: {}, skills })
    expect(game.previewImport(text)).toMatchObject({ portraits: 0, hasPortraitLibrary: true })

    await portraits.pruneExcept(new Set())
    await game.importFile(text, '內建立繪技能.json', { portraits: true })
    expect((await portraits.loadLibrary(key)).bindings.skills).toEqual(skills)
    await portraits.setPortraitSkills(key, 'builtin', [])
    expect((await portraits.loadLibrary(key)).bindings.skills).toEqual({})
  })

  it('ignores imported library images using the reserved built-in ID', async () => {
    const portraits = usePortraits()
    const seed = 113
    const key = `${seed}:npc_ael`
    const imageFile = { data: `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`, time: 1 }
    expect(await portraits.importFor(seed, {
      portraitLibrary: { npc_ael: { images: { builtin: imageFile, custom: imageFile }, purposes: {}, skills: {} } },
    })).toBe(1)
    expect((await portraits.loadLibrary(key)).images.map(({ portraitId }) => portraitId)).toEqual(['custom'])
  })

  it('offers to restore a file containing collected portraits without a custom main portrait', async () => {
    const game = useGame()
    game.start('艾倫', 'human', 'fighter')
    const key = portraitKey(game.state!, 'pc')
    const portraits = usePortraits()
    const casting = await portraits.addLibraryPortrait(key, { blob: image(), time: 1 })
    await portraits.setPortraitPurpose(key, 'casting', casting)
    const text = (await game.exportFile(undefined, { portraits: true }))!.text
    expect(JSON.parse(text).portraits).toBeUndefined()
    expect(game.previewImport(text).portraits).toBe(1)
    await portraits.pruneExcept(new Set())
    await game.importFile(text, '立繪庫.json', { portraits: true })
    expect((await portraits.loadLibrary(key)).bindings.purposes.casting).toBe(casting)
  })
})

describe('character portrait library', () => {
  it('loads a legacy main portrait and preserves collected versions when generation history rolls over', async () => {
    const portraits = usePortraits()
    const key = '111:pc'
    await idbPut(key, { blob: image(), time: 0 })
    const { mainId } = await portraits.loadLibrary(key)
    expect(mainId).toBe('legacy-0')
    const version = (await portraits.loadVersions(key))[0]!
    expect(await portraits.collectPortrait(key, version.vkey)).toBe(mainId)
    expect(await portraits.collectPortrait(key)).toBe(mainId)
    await Promise.all([
      portraits.setPortraitPurpose(key, 'injured', mainId!),
      portraits.setPortraitPurpose(key, 'ranged', mainId!),
      portraits.setPortraitSkills(key, mainId!, ['aimed_shot', 'righteous_strike']),
    ])
    const shared = await portraits.exportFor(111)
    await portraits.importFor(112, shared)
    expect((await portraits.loadLibrary('112:pc')).mainId).toBe(mainId)
    expect((await portraits.loadLibrary('112:pc')).bindings.purposes.injured).toBe(mainId)

    for (let i = 0; i <= MAX_VERSIONS; i++) await portraits.upload(key, image())
    expect((await portraits.loadVersions(key)).some((entry) => entry.vkey === version.vkey)).toBe(false)
    const library = await portraits.loadLibrary(key)
    expect(library.mainId).not.toBe(mainId)
    expect(library.images).toHaveLength(2)
    expect(library.bindings).toEqual({
      purposes: { injured: mainId, ranged: mainId },
      skills: { aimed_shot: mainId, righteous_strike: mainId },
    })
    expect(await portraits.countFor(111)).toBe(2)
    expect(await portraits.pruneExcept(new Set([111]))).toBe(1)
    expect(await portraits.countFor(111)).toBe(2)
    expect(await portraits.countFor(112)).toBe(0)
    expect((await portraits.loadLibrary('112:pc')).bindings.skills).toEqual({})
  })

  it('keeps one active image per purpose and skill and clears references on removal', async () => {
    const portraits = usePortraits()
    const key = '111:pc'
    const first = await portraits.addLibraryPortrait(key, { blob: image(), time: 1 })
    const second = await portraits.addLibraryPortrait(key, { blob: image(), time: 2 })
    await portraits.setPortraitPurpose(key, 'main', first)
    expect(await idbGet<PortraitRecord>(key)).toMatchObject({ portraitId: first })
    await expect(portraits.removeLibraryPortrait(key, first)).rejects.toThrow('主要形象')
    await portraits.setPortraitPurpose(key, 'casting', first)
    await portraits.setPortraitPurpose(key, 'casting', second)
    await portraits.setPortraitSkills(key, first, ['fireball', 'fire_bolt'])
    await portraits.setPortraitSkills(key, second, ['fireball'])
    expect((await portraits.loadLibrary(key)).bindings).toEqual({
      purposes: { casting: second },
      skills: { fireball: second, fire_bolt: first },
    })
    await expect(portraits.setPortraitPurpose(key, 'casting', 'missing')).rejects.toThrow('找不到這張立繪')
    await portraits.removeLibraryPortrait(key, second)
    expect((await portraits.loadLibrary(key)).bindings).toEqual({ purposes: {}, skills: { fire_bolt: first } })
  })

  it('leaves the local library intact when an import contains an invalid image', async () => {
    const portraits = usePortraits()
    const key = '111:pc'
    const id = await portraits.addLibraryPortrait(key, { blob: image(), time: 1 })
    await portraits.setPortraitSkills(key, id, ['fireball'])
    const before = await portraits.loadLibrary(key)
    await expect(portraits.importFor(111, {
      portraits: { pc: { data: 'data:image/png;base64,AAA=', time: 2 } },
      portraitLibrary: { pc: { images: { invalid: { data: 'broken', time: 3 } }, purposes: {}, skills: {} } },
    })).rejects.toThrow('資料壞掉了')
    expect(await portraits.loadLibrary(key)).toEqual(before)
  })
})
