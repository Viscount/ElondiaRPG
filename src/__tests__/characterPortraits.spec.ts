import 'fake-indexeddb/auto'
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import CharacterDialog from '@/components/party/CharacterDialog.vue'
import CharacterPortraits from '@/components/party/CharacterPortraits.vue'
import { CHAR_TABS } from '@/components/party/memberInfo'
import { newGame } from '@/engine/state'
import { useGame } from '@/stores/game'
import { BUILTIN_PORTRAIT_ID } from '@/stores/portraitLibrary'
import { builtinPortrait, idbPut, portraitKey, usePortraits, versionKey } from '@/stores/portraits'

// fake-indexeddb 使用 Node 的 structuredClone，圖片要用 Node 的 Blob 才能複製。
globalThis.Blob = NodeBlob as unknown as typeof Blob
const file = (version: number) => new NodeFile([new Uint8Array([0x89, 0x50, 0x4e, 0x47, version])], 'portrait.png', { type: 'image/png' }) as unknown as File
let view: VueWrapper | undefined

beforeEach(async () => {
  localStorage.clear()
  setActivePinia(createPinia())
  await usePortraits().pruneExcept(new Set())
})

afterEach(() => {
  view?.unmount()
  view = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  const state = newGame({ name: '冒險者', race: 'human', classId: 'paladin', seed: 32 })
  state.party[0]!.abilities = ['righteous_strike', 'divine_smite']
  useGame().state = state
  return { member: state.party[0]!, key: portraitKey(state, 'pc'), portraits: usePortraits() }
}

function panel(member: ReturnType<typeof setup>['member']) {
  const wrapper = mount(CharacterPortraits, { props: { member } })
  view = wrapper
  return wrapper
}

it('places portraits beside the profile and manages an uploaded image with multiple purposes and abilities', async () => {
  const profile = CHAR_TABS.findIndex((tab) => tab.id === 'profile')
  expect(CHAR_TABS[profile + 1]?.id).toBe('portraits')
  const { member, key, portraits } = setup()
  const wrapper = panel(member)
  const button = (label: string) => wrapper.findAll('button').find((entry) => entry.text() === label)!
  await vi.waitFor(() => expect(button('上傳立繪').element.disabled).toBe(false))
  const input = wrapper.get<HTMLInputElement>('input[aria-label="上傳立繪檔案"]')
  const upload = async (version: number, count: number) => {
    Object.defineProperty(input.element, 'files', { value: [file(version)], configurable: true })
    await input.trigger('change')
    await vi.waitFor(() => {
      expect(wrapper.findAll('[data-portrait-id]')).toHaveLength(count)
      expect(button('主要形象').element.disabled).toBe(false)
    })
    return wrapper.get('[data-portrait-id].is-selected').attributes('data-portrait-id')!
  }
  const first = await upload(1, 1)
  expect((await portraits.loadLibrary(key)).mainId).toBeUndefined()
  await button('主要形象').trigger('click')
  await vi.waitFor(() => expect(button('主要形象').attributes('aria-pressed')).toBe('true'))
  await button('近戰攻擊').trigger('click')
  await vi.waitFor(() => expect(button('近戰攻擊').attributes('aria-pressed')).toBe('true'))

  const query = wrapper.get<HTMLInputElement>('input[type="search"]')
  await query.setValue('正義')
  await wrapper.get('input[value="righteous_strike"]').setValue(true)
  await query.setValue('至聖')
  await wrapper.get('input[value="divine_smite"]').setValue(true)
  await button('儲存綁定').trigger('click')
  await vi.waitFor(() => {
    expect(button('儲存綁定').element.disabled).toBe(true)
    expect(button('上傳立繪').element.disabled).toBe(false)
  })
  expect((await portraits.loadLibrary(key)).bindings.skills).toEqual({ righteous_strike: first, divine_smite: first })

  const second = await upload(2, 2)
  await button('近戰攻擊').trigger('click')
  await vi.waitFor(() => expect(button('近戰攻擊').attributes('aria-pressed')).toBe('true'))
  const data = await portraits.loadLibrary(key)
  expect(data.mainId).toBe(first)
  expect(data.bindings.purposes.melee).toBe(second)
  expect(data.images.map((entry) => entry.portraitId)).toContain(first)
})

it('collects and deletes an image independently of generation history and the main portrait', async () => {
  const { member, key, portraits } = setup()
  await portraits.upload(key, file(1))
  await portraits.upload(key, file(2))
  const mainId = (await portraits.loadLibrary(key)).mainId
  const wrapper = panel(member)
  const button = (label: string) => wrapper.findAll('button').find((entry) => entry.text() === label)!
  await button('生成歷史').trigger('click')
  await vi.waitFor(() => expect(wrapper.findAll('.history article')).toHaveLength(2))
  const draft = wrapper.findAll('.history article').at(-1)!
  await draft.findAll('button').find((entry) => entry.text() === '收錄到立繪庫')!.trigger('click')
  await vi.waitFor(() => expect(wrapper.findAll('[data-portrait-id]')).toHaveLength(2))
  const selected = wrapper.get('[data-portrait-id].is-selected').attributes('data-portrait-id')
  expect(selected).not.toBe(mainId)
  await button('受傷').trigger('click')
  await vi.waitFor(() => expect(button('受傷').attributes('aria-pressed')).toBe('true'))
  vi.stubGlobal('confirm', vi.fn(() => true))
  await button('刪除立繪').trigger('click')
  await vi.waitFor(() => expect(wrapper.findAll('[data-portrait-id]')).toHaveLength(1))
  expect(await portraits.loadLibrary(key)).toMatchObject({ mainId, bindings: { purposes: {}, skills: {} } })
  expect(await portraits.loadVersions(key)).toHaveLength(2)
})

it('gives studio images distinct titles and keeps them when collected from history', async () => {
  const { member, key, portraits } = setup()
  const time = Date.now()
  const first = versionKey(key, time)
  await idbPut(first, { blob: file(1), from: 'studio', time })
  await idbPut(versionKey(key, time + 1), { blob: file(2), portraitId: 'studio-text', from: 'studio', time: time + 1 })
  await idbPut(versionKey(key, time + 2), { blob: file(3), portraitId: 'studio-redraw', from: 'studio', note: '局部重繪', time: time + 2 })
  const firstId = await portraits.collectPortrait(key, first)
  const wrapper = panel(member)
  await vi.waitFor(() => expect(wrapper.get(`[data-portrait-id="${firstId}"] .card-name`).text()).toBe('生成立繪 1'))
  await wrapper.findAll('button').find((button) => button.text() === '生成歷史')!.trigger('click')

  const cards = wrapper.findAll('.history article')
  expect(cards.map((card) => card.get('b').text())).toEqual(['局部重繪 3', '生成立繪 2', '生成立繪 1'])
  await cards[1]!.findAll('button').find((button) => button.text() === '收錄到立繪庫')!.trigger('click')
  await vi.waitFor(() => expect(wrapper.get('[data-portrait-id="studio-text"] .card-name').text()).toBe('生成立繪 2'))
})

it('edits the clicked library title inline and shows the saved name after reopening', async () => {
  const { member, key, portraits } = setup()
  await portraits.upload(key, file(1))
  const { mainId } = await portraits.loadLibrary(key)
  const wrapper = panel(member)
  const nameButton = `[data-portrait-id="${mainId}"] .card-name`
  await vi.waitFor(() => expect(wrapper.find(nameButton).exists()).toBe(true))
  await wrapper.get(nameButton).trigger('click')
  const name = wrapper.get<HTMLInputElement>('input[aria-label="立繪名稱"]')
  expect(name.element.value).toBe('上傳立繪 1')
  await name.setValue('   ')
  expect(wrapper.get<HTMLButtonElement>('.rename-form button[type="submit"]').element.disabled).toBe(true)
  await name.setValue('草稿')
  await name.trigger('keydown', { key: 'Escape' })
  expect(wrapper.get(nameButton).text()).toBe('上傳立繪 1')

  await wrapper.get(nameButton).trigger('click')
  await wrapper.get<HTMLInputElement>('input[aria-label="立繪名稱"]').setValue('  黎明守衛  ')
  await wrapper.get('.rename-form').trigger('submit')
  await vi.waitFor(() => expect(wrapper.get(nameButton).text()).toBe('黎明守衛'))
  await wrapper.findAll('button').find((button) => button.text() === '生成歷史')!.trigger('click')
  expect(wrapper.get('.history article b').text()).toBe('黎明守衛')
  wrapper.unmount()

  const reopened = panel(member)
  await vi.waitFor(() => expect(reopened.get(nameButton).text()).toBe('黎明守衛'))
  expect((await portraits.loadLibrary(key)).mainId).toBe(mainId)
})

it('keeps a fixed NPC original available after selecting and deleting a generated replacement', async () => {
  const { member, portraits } = setup()
  const npc = { ...member, id: 'npc_ael' }
  const key = portraitKey(useGame().state!, npc.id)
  const time = Date.now()
  const version = versionKey(key, time)
  await idbPut(version, { blob: file(1), from: 'studio', time })
  const custom = await portraits.collectPortrait(key, version)
  await portraits.renamePortrait(key, BUILTIN_PORTRAIT_ID, '艾爾原畫')
  const wrapper = panel(npc)
  const original = `[data-portrait-id="${BUILTIN_PORTRAIT_ID}"]`
  const originalUrl = builtinPortrait(npc.id)
  const button = (label: string) => wrapper.findAll('button').find((entry) => entry.text() === label)
  await vi.waitFor(() => expect(wrapper.get(`${original} img`).attributes('src')).toBe(originalUrl))
  expect(wrapper.get(original).text()).toContain('內建原版')
  expect(wrapper.get(`${original} .card-name`).text()).toBe('艾爾原畫')

  await wrapper.get(`[data-portrait-id="${custom}"] .art-thumb`).trigger('click')
  await button('主要形象')!.trigger('click')
  await vi.waitFor(() => expect(button('主要形象')!.attributes('aria-pressed')).toBe('true'))
  expect(portraits.urls[key]).not.toBe(originalUrl)

  await wrapper.get(`${original} .art-thumb`).trigger('click')
  expect(button('刪除立繪')).toBeUndefined()
  await expect(portraits.removeLibraryPortrait(key, BUILTIN_PORTRAIT_ID)).rejects.toThrow('內建原版立繪無法刪除')

  for (const purpose of ['受傷', '近戰攻擊', '遠程攻擊', '法術施放']) {
    await button(purpose)!.trigger('click')
    await vi.waitFor(() => {
      expect(button(purpose)!.attributes('aria-pressed')).toBe('true')
      expect(button(purpose)!.element.disabled).toBe(false)
    })
  }
  expect((await portraits.loadLibrary(key)).mainId).toBe(custom)
  await button('主要形象')!.trigger('click')
  await vi.waitFor(() => expect(button('主要形象')!.attributes('aria-pressed')).toBe('true'))
  expect(portraits.urls[key]).toBe(originalUrl)
  await button('近戰攻擊')!.trigger('click')
  await vi.waitFor(() => {
    expect(button('近戰攻擊')!.attributes('aria-pressed')).toBe('false')
    expect(button('近戰攻擊')!.element.disabled).toBe(false)
  })
  expect((await portraits.loadLibrary(key)).bindings.purposes).toEqual({ injured: BUILTIN_PORTRAIT_ID, ranged: BUILTIN_PORTRAIT_ID, casting: BUILTIN_PORTRAIT_ID })

  const skill = (id: string) => wrapper.get<HTMLInputElement>(`input[type="checkbox"][value="${id}"]`)
  await skill('righteous_strike').setValue(true)
  await skill('divine_smite').setValue(true)
  await button('儲存綁定')!.trigger('click')
  await vi.waitFor(() => {
    expect(wrapper.get(original).text()).toContain('技能專屬')
    expect(skill('righteous_strike').element.disabled).toBe(false)
  })
  expect((await portraits.loadLibrary(key)).bindings.skills).toEqual({ righteous_strike: BUILTIN_PORTRAIT_ID, divine_smite: BUILTIN_PORTRAIT_ID })

  await wrapper.get(`[data-portrait-id="${custom}"] .art-thumb`).trigger('click')
  expect(skill('righteous_strike').element.closest('label')?.textContent).toContain('已綁定其他立繪')
  await skill('righteous_strike').setValue(true)
  await button('儲存綁定')!.trigger('click')
  await vi.waitFor(() => {
    expect(wrapper.get(`[data-portrait-id="${custom}"]`).text()).toContain('技能專屬')
    expect(button('刪除立繪')!.element.disabled).toBe(false)
  })
  expect((await portraits.loadLibrary(key)).bindings.skills).toEqual({ righteous_strike: custom, divine_smite: BUILTIN_PORTRAIT_ID })
  vi.stubGlobal('confirm', vi.fn(() => true))
  await button('刪除立繪')!.trigger('click')
  await vi.waitFor(() => expect(wrapper.findAll('[data-portrait-id]')).toHaveLength(1))
  expect(wrapper.get(`${original} img`).attributes('src')).toBe(originalUrl)
  expect(wrapper.get(`${original} .card-name`).text()).toBe('艾爾原畫')
  expect((await portraits.loadLibrary(key)).bindings.skills).toEqual({ divine_smite: BUILTIN_PORTRAIT_ID })
})

it('keeps the profile portrait in sync with the main image selected in the portrait manager', async () => {
  const { member, key, portraits } = setup()
  await portraits.upload(key, file(1))
  const previous = portraits.urls[key]
  const next = await portraits.addLibraryPortrait(key, { blob: file(2), from: 'upload', time: Date.now() })
  const wrapper = mount(CharacterDialog, {
    props: { open: true, member: member.id, tab: 'profile' },
    global: { stubs: { AppDialog: { template: '<div><slot /></div>' } } },
  })
  view = wrapper
  const mainImage = () => wrapper.get('.profile img[alt="主要形象"]').attributes('src')
  expect(mainImage()).toBe(previous)
  expect(wrapper.find('.profile input[type="file"]').exists()).toBe(false)

  await wrapper.setProps({ tab: 'portraits' })
  await vi.waitFor(() => expect(wrapper.find(`[data-portrait-id="${next}"]`).exists()).toBe(true))
  await wrapper.get(`[data-portrait-id="${next}"] .art-thumb`).trigger('click')
  const main = wrapper.findAll('button').find((button) => button.text() === '主要形象')!
  await main.trigger('click')
  await vi.waitFor(() => expect(main.attributes('aria-pressed')).toBe('true'))

  await wrapper.setProps({ tab: 'profile' })
  expect(mainImage()).toBe(portraits.urls[key])
  expect(mainImage()).not.toBe(previous)
})
