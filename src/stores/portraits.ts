// 角色的形象插圖：存在這個瀏覽器的 IndexedDB（圖片太大，放不進 localStorage）。
// 匯出存檔時可以選擇附上（轉成 data URL）；沒有任何存檔用到的局（種子）的圖會被清掉。
// 依「這一局（種子）＋角色 id」保存，所以不同存檔的主角不會互相蓋掉。
//
// 同一個資料庫裡的 key（見 docs/PORTRAITS.md 第 4 節）：
// - `種子:角色id`：目前的形象圖（隊伍、關係裡顯示的那張）
// - `種子:角色id~時間`：生成過的每一版（最多 MAX_VERSIONS 版；目前的形象圖那版不會被擠掉）
// - `種子:角色id!desc`：玩家改過、要記住的描述（之後「重新生成」也用）
// - `種子:角色id!art:立繪id`：正式收錄的立繪
// - `種子:角色id!library`：立繪的用途與技能綁定
// - `種子:@scene:日誌id`：日誌插圖（stores/scenes.ts）
// 附圖匯出包含主要形象、正式收錄的立繪、綁定與日誌插圖。
//
// 固定 NPC 的內建形象圖（src/assets/portraits/<npc id>.webp，tools/portraits/finalize.py 轉出來的）：
// 玩家還沒有自己的圖時顯示，也可以當微調的底圖、日誌插圖的參考圖；不存進資料庫、不跟著存檔匯出。
//
// 兩層操作：
// - 一般（PortraitBox）：生成、重新生成、✨ 微調（選一個預設或寫一句想改什麼，以這張為底重畫）、翻看舊版
// - 進階（PortraitStudio）：改預處理前的描述或送出的提示詞重送、負面提示詞、種子、以圖生圖的強度與遮罩

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { cleanPreprocessed, portraitPrompt, portraitSubject, preprocessPrompt, type ImageServiceId } from '@/narrator/imageInfo'
import { appendPrompt } from '@/narrator/mossLayout'
import { renderImage, type ImageInit, type ImageRequest, type ImageResult } from '@/narrator/imageProviders'
import { fitImage } from '@/narrator/imageUtils'
import type { GameState } from '@/engine/types'
import { OTHER_USAGE, useGame } from './game'
import { useImageSettings } from './image'
import { BUILTIN_PORTRAIT_ID, PORTRAIT_NAME_LIMIT, PORTRAIT_PURPOSES, type LibraryPortrait, type PortraitArchive, type PortraitBindings, type PortraitLibrary, type PortraitLibraryFile, type PortraitLibrarySettings, type PortraitPurpose } from './portraitLibrary'
import { useSettings } from './settings'

const DB = 'elondia-portraits'
const STORE = 'portraits'
/** 每個角色保留幾版 */
export const MAX_VERSIONS = 8

export interface PortraitRecord {
  blob: Blob
  /** 舊版留空，使用該角色原有的版本時間作為穩定 ID。 */
  portraitId?: string
  /** 生成時送出的提示詞（上傳的圖片沒有） */
  prompt?: string
  /** 有預處理時，預處理前的語意描述 */
  semantic?: string
  service?: string
  /** 用的種子（OpenAI 沒有） */
  seed?: number
  /** 這次另外指定的負面提示詞 */
  negative?: string
  /** 怎麼來的：生成、微調（以圖生圖）、進階、上傳 */
  from?: 'generate' | 'tweak' | 'studio' | 'upload'
  /** 微調時選的、寫的 */
  note?: string
  time: number
}

export type PortraitMeta = Omit<PortraitRecord, 'blob'>

/** 一版：key 與說明（圖片網址另外放在 versionUrls） */
export interface PortraitVersion extends PortraitMeta {
  vkey: string
}

/** 正在生成：預處理提示詞（stage tags）、生成圖片，或出錯 */
export interface PortraitJob {
  stage: 'tags' | 'image' | 'error'
  error?: string
  semantic?: string
  tags?: string
}

let dbPromise: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('這個瀏覽器不能保存圖片（沒有 IndexedDB）'))
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('打不開圖片資料庫'))
    })
  }
  return dbPromise
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('圖片資料庫出錯'))
  })
}

async function portraitTransaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const transaction = (await db()).transaction(STORE, mode)
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('圖片資料庫操作已取消'))
  })
  try {
    const [result] = await Promise.all([run(transaction.objectStore(STORE)), completed])
    return result
  } catch (error) {
    try { transaction.abort() } catch { /* 已經結束 */ }
    await completed.catch(() => undefined)
    throw error
  }
}

async function storedKeys(store: IDBObjectStore, range?: IDBKeyRange): Promise<string[]> {
  return (await request(store.getAllKeys(range))).map(String)
}

/** 讀、寫、刪一筆（日誌插圖也用同一個資料庫） */
export const idbGet = <T>(key: string) => portraitTransaction<T | undefined>('readonly', (s) => request(s.get(key)))
export const idbPut = (key: string, value: unknown) => portraitTransaction('readwrite', (s) => request(s.put(value, key)))
export const idbDelete = (key: string) => portraitTransaction('readwrite', (s) => request(s.delete(key)))
export const idbKeys = () => portraitTransaction('readonly', storedKeys)

/** 固定 NPC 的內建形象圖：npc id → 網址 */
const BUILTIN: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob<string>('../assets/portraits/*.webp', { eager: true, query: '?url', import: 'default' }))
    .map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.webp'.length), url]),
)

/** 這個角色的內建形象圖（只有固定 NPC 可能有） */
export function builtinPortrait(id: string): string | undefined {
  return Object.hasOwn(BUILTIN, id) ? BUILTIN[id] : undefined
}

/** 圖片 key 對應的內建形象圖（日誌插圖、舊版、描述的 key 沒有） */
function builtinFor(key: string): string | undefined {
  if (isSideKey(key) || key.includes(':@')) return undefined
  return builtinPortrait(key.slice(key.indexOf(':') + 1))
}

/** 目前的形象圖：自己的圖，沒有時是內建形象圖（微調的底圖、日誌插圖的參考圖用） */
export async function currentPortraitBlob(key: string): Promise<Blob | undefined> {
  const rec = await idbGet<PortraitRecord>(key).catch(() => undefined)
  if (rec?.blob) return rec.blob
  return builtinPortraitBlob(key)
}

async function builtinPortraitBlob(key: string): Promise<Blob | undefined> {
  const url = builtinFor(key)
  if (!url) return undefined
  const res = await fetch(url)
  return res.ok ? res.blob() : undefined
}

/** 這一局、這個角色的圖片 key */
export function portraitKey(state: Pick<GameState, 'seed'>, id: string): string {
  return `${state.seed}:${id}`
}

const ART = '!art:'
const LIBRARY = '!library'
/** 舊版、描述與正式立繪庫的附屬記錄 */
export const isSideKey = (key: string) => key.includes('~') || key.endsWith('!desc') || key.includes(ART) || key.endsWith(LIBRARY)
export const versionKey = (key: string, time: number) => `${key}~${time}`
const descKey = (key: string) => `${key}!desc`

const artKey = (key: string, id: string) => `${key}${ART}${id}`
const bindingKey = (key: string) => `${key}${LIBRARY}`
const validCustomPortraitId = (id: unknown): id is string =>
  typeof id === 'string' && id !== BUILTIN_PORTRAIT_ID && /^[a-zA-Z0-9_-]+$/.test(id)
export const portraitIdOf = (rec: Pick<PortraitMeta, 'portraitId' | 'time'>) =>
  validCustomPortraitId(rec.portraitId) ? rec.portraitId : `legacy-${rec.time}`
const newPortraitId = () => `p-${crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('')}`
const emptySettings = (): PortraitLibrarySettings => ({ purposes: {}, skills: {} })
const getRecord = <T>(store: IDBObjectStore, key: string) => request<T | undefined>(store.get(key))

function isCharacterKey(key: string) {
  const split = key.indexOf(':')
  const id = key.slice(split + 1)
  return split > 0 && Number.isFinite(Number(key.slice(0, split))) && !!id && !id.startsWith('@') && !isSideKey(key)
}

function requireCharacterKey(key: string) {
  if (isCharacterKey(key)) return
  throw new Error('找不到這個角色的立繪庫')
}

async function readLibrarySettings(store: IDBObjectStore, key: string) {
  return await getRecord<PortraitLibrarySettings>(store, bindingKey(key)) ?? emptySettings()
}

function cleanBindings(bindings: Partial<PortraitBindings>, ids: ReadonlySet<string>, key: string): PortraitBindings {
  const hasBuiltin = !!builtinFor(key)
  const matches = (id: unknown): id is string => typeof id === 'string'
    && (ids.has(id) || (id === BUILTIN_PORTRAIT_ID && hasBuiltin))
  const purposes: PortraitBindings['purposes'] = {}
  for (const { id } of PORTRAIT_PURPOSES) {
    if (id === 'main') continue
    const image = bindings.purposes?.[id]
    if (matches(image)) purposes[id] = image
  }
  const skills = Object.fromEntries(Object.entries(bindings.skills ?? {}).filter(([skill, id]) => skill.trim() && matches(id)))
  return { purposes, skills }
}

function cleanPortraitNames(names: unknown, ids: ReadonlySet<string>, key: string) {
  if (!names || typeof names !== 'object' || Array.isArray(names)) return undefined
  const valid: [string, string][] = []
  for (const [id, value] of Object.entries(names as Record<string, unknown>)) {
    if (!ids.has(id) && (id !== BUILTIN_PORTRAIT_ID || !builtinFor(key))) continue
    if (typeof value !== 'string') continue
    const name = value.trim().slice(0, PORTRAIT_NAME_LIMIT)
    if (name) valid.push([id, name])
  }
  return valid.length ? Object.fromEntries(valid) : undefined
}

/** 放進匯出存檔的形象圖：圖片轉成 data URL */
export interface PortraitFile extends PortraitMeta {
  data: string
}

async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`
}

function fromDataUrl(url: string): Blob {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url)
  if (!m || !m[2] || !m[1]!.startsWith('image/')) throw new Error('形象圖的資料壞掉了')
  const bin = atob(m[3]!)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: m[1] })
}

interface LibraryRecords {
  images: Map<string, PortraitRecord>
  settings: PortraitLibrarySettings
}

interface PortraitArchiveRecords {
  pictures: Map<string, PortraitRecord>
  libraries: Map<string, LibraryRecords>
}

function libraryRecords(libraries: PortraitArchiveRecords['libraries'], key: string): LibraryRecords {
  let library = libraries.get(key)
  if (!library) {
    library = { images: new Map(), settings: emptySettings() }
    libraries.set(key, library)
  }
  return library
}

async function readArchiveRecords(store: IDBObjectStore, keys: string[]): Promise<PortraitArchiveRecords> {
  const pictures = new Map<string, PortraitRecord>()
  const libraries = new Map<string, LibraryRecords>()
  await Promise.all(keys.map(async (key) => {
    if (key.endsWith(LIBRARY)) {
      const characterKey = key.slice(0, -LIBRARY.length)
      libraryRecords(libraries, characterKey).settings = await readLibrarySettings(store, characterKey)
      return
    }
    const index = key.indexOf(ART)
    if (index < 0 && isSideKey(key)) return
    const record = await getRecord<PortraitRecord>(store, key)
    if (!record?.blob) return
    if (index < 0) pictures.set(key, record)
    else if (record.portraitId !== BUILTIN_PORTRAIT_ID) libraryRecords(libraries, key.slice(0, index)).images.set(portraitIdOf(record), record)
  }))
  return { pictures, libraries }
}

function countArchiveRecords({ pictures, libraries }: PortraitArchiveRecords) {
  let count = pictures.size
  for (const [key, library] of libraries) {
    const main = pictures.get(key)
    count += library.images.size - (main && library.images.has(portraitIdOf(main)) ? 1 : 0)
  }
  return count
}

async function encodePortrait(record: PortraitRecord): Promise<PortraitFile> {
  const { blob, ...meta } = record
  return { ...meta, data: await toDataUrl(blob) }
}

function decodePortrait(file: PortraitFile): PortraitRecord {
  const { data, ...meta } = file
  const time = Number(meta.time)
  return { ...meta, blob: fromDataUrl(data), time: Number.isFinite(time) ? time : Date.now() }
}

/** 一般模式的微調：選一個（或自己寫一句），以目前的圖為底重畫 */
export interface TweakPreset {
  label: string
  /** 重繪強度 */
  strength: number
  /** 加在提示詞後面的英文（標籤或短語） */
  add: string
  /** 另外加進負面提示詞 */
  negative?: string
}

export const TWEAKS: Record<string, TweakPreset> = {
  variation: { label: '小幅變化', strength: 0.35, add: '' },
  smile: { label: '微笑', strength: 0.5, add: 'smile, happy' },
  shy: { label: '害羞', strength: 0.5, add: 'blush, shy, embarrassed' },
  angry: { label: '生氣', strength: 0.5, add: 'angry, frown' },
  sad: { label: '難過', strength: 0.5, add: 'sad, teary eyes' },
  fix: { label: '修正崩壞', strength: 0.3, add: 'detailed face, detailed hands', negative: 'bad hands, bad anatomy, deformed, extra fingers' },
}
/** 自己寫想改什麼時的重繪強度 */
export const TWEAK_TEXT_STRENGTH = 0.55

/** OpenAI 的改圖是照文字指示改：把微調寫成指示 */
export function editInstruction(change: string): string {
  return [
    change ? `Edit this image: ${change}.` : 'Redraw this image with small natural variations.',
    'Keep the same character, face, hairstyle, outfit, art style and composition.',
  ].join(' ')
}

/** 進階模式的一次生成 */
export interface StudioRequest {
  /** 預處理前的描述（沒有 prompt 時預處理這段） */
  semantic?: string
  /** 直接送出的提示詞（不再預處理） */
  prompt?: string
  negative?: string
  seed?: number
  /** 以圖生圖：底圖用哪一版（vkey）或上傳的檔案、強度、遮罩 */
  base?: { vkey?: string; file?: Blob; strength: number; mask?: Blob }
}

export const usePortraits = defineStore('portraits', () => {
  /** key → 圖片網址（object URL）；null 表示查過了、沒有圖 */
  const urls = ref<Record<string, string | null>>({})
  const records = ref<Record<string, PortraitMeta>>({})
  const jobs = ref<Record<string, PortraitJob>>({})
  /** key → 生成過的各版（舊的在前）；versionUrls：vkey → 圖片網址 */
  const versions = ref<Record<string, PortraitVersion[]>>({})
  const versionUrls = ref<Record<string, string>>({})
  /** key → 玩家記住的描述 */
  const descs = ref<Record<string, string>>({})
  /** 匯入存檔還原圖片時加一（日誌插圖據此重新讀取） */
  const imported = ref(0)
  const controllers = new Map<string, AbortController>()

  /** 換掉顯示的圖；沒有自己的圖時顯示內建形象圖（records 沒有，所以看得出不是自己的） */
  function show(key: string, rec: PortraitRecord | undefined) {
    const old = urls.value[key]
    if (old?.startsWith('blob:')) URL.revokeObjectURL(old)
    urls.value[key] = rec ? URL.createObjectURL(rec.blob) : builtinFor(key) ?? null
    if (rec) {
      const { blob: _b, ...meta } = rec
      records.value[key] = meta
    } else delete records.value[key]
  }

  /** 讀取一張圖（第一次顯示時）與記住的描述 */
  async function load(key: string) {
    if (key in urls.value) return
    urls.value[key] = null
    try {
      show(key, await idbGet<PortraitRecord>(key))
      const d = await idbGet<{ text: string }>(descKey(key))
      if (d?.text) descs.value[key] = d.text
    } catch {
      // 讀不到就當作沒有圖
    }
  }

  /** 換掉目前的形象圖（不新增一版） */
  async function put(key: string, rec: PortraitRecord) {
    await idbPut(key, rec)
    show(key, rec)
  }

  async function remove(key: string) {
    await idbDelete(key)
    show(key, undefined)
  }

  // ---- 各版 ----

  /** 讀出這個角色的各版；舊資料只有目前的圖時，把它補成第一版 */
  async function loadVersions(key: string): Promise<PortraitVersion[]> {
    const prefix = `${key}~`
    const keys = (await idbKeys()).filter((k) => k.startsWith(prefix))
    const list: PortraitVersion[] = []
    for (const vkey of keys) {
      const rec = await idbGet<PortraitRecord>(vkey)
      if (!rec?.blob) continue
      const { blob, ...meta } = rec
      list.push({ ...meta, vkey })
      if (!versionUrls.value[vkey]) versionUrls.value[vkey] = URL.createObjectURL(blob)
    }
    const current = await idbGet<PortraitRecord>(key)
    if (current?.blob && !list.some((v) => v.time === current.time)) {
      const vkey = versionKey(key, current.time)
      await idbPut(vkey, current)
      const { blob, ...meta } = current
      list.push({ ...meta, vkey })
      versionUrls.value[vkey] = URL.createObjectURL(blob)
    }
    list.sort((a, b) => a.time - b.time)
    versions.value[key] = list
    return list
  }

  /** 新增一版（makeCurrent：同時換成目前的形象圖）；超過上限時刪掉最舊的（目前的那版不刪） */
  async function addVersion(key: string, rec: PortraitRecord, makeCurrent: boolean): Promise<string> {
    const list = await loadVersions(key)
    // 各版用時間當 key，也用時間認出目前的那版：同一毫秒已經有一版時往後挪，不蓋掉它
    let time = rec.time
    while (list.some((v) => v.time === time)) time += 1
    rec = { ...rec, portraitId: rec.portraitId ?? newPortraitId(), time }
    const vkey = versionKey(key, rec.time)
    await idbPut(vkey, rec)
    if (makeCurrent) await put(key, rec)
    const currentTime = records.value[key]?.time
    const all = [...list, { ...rec, vkey }]
    for (const v of all.filter((x) => x.time !== currentTime).slice(0, Math.max(0, all.length - MAX_VERSIONS))) {
      await idbDelete(v.vkey)
      dropUrl(v.vkey)
    }
    await loadVersions(key)
    return vkey
  }

  function dropUrl(vkey: string) {
    const u = versionUrls.value[vkey]
    if (u) URL.revokeObjectURL(u)
    delete versionUrls.value[vkey]
  }

  /** 把某一版設成目前的形象圖 */
  async function useVersion(key: string, vkey: string) {
    const rec = await idbGet<PortraitRecord>(vkey)
    if (!rec?.blob) throw new Error('找不到這一版')
    await put(key, rec)
  }

  /** 刪掉一版（目前的形象圖那版不能刪） */
  async function removeVersion(key: string, vkey: string) {
    const v = versions.value[key]?.find((x) => x.vkey === vkey)
    if (v && v.time === records.value[key]?.time) throw new Error('這一版是目前的形象圖，先換成別張再刪')
    await idbDelete(vkey)
    dropUrl(vkey)
    await loadVersions(key)
  }

  /**
   * 刪掉目前的形象圖那一版，換成相鄰的一版（先找前一版，沒有時找後一版）；只剩這一版時就沒有形象圖了。
   * 回傳換上的那一版（沒有時 undefined）
   */
  async function removeCurrent(key: string): Promise<PortraitVersion | undefined> {
    const list = await loadVersions(key)
    const time = records.value[key]?.time
    const i = list.findIndex((v) => v.time === time)
    const next = i < 0 ? list.at(-1) : list[i - 1] ?? list[i + 1]
    if (next) await useVersion(key, next.vkey)
    else await remove(key)
    if (i >= 0) {
      await idbDelete(list[i]!.vkey)
      dropUrl(list[i]!.vkey)
    }
    await loadVersions(key)
    return next
  }

  /** 一版的圖片 */
  async function versionBlob(vkey: string): Promise<Blob> {
    const rec = await idbGet<PortraitRecord>(vkey)
    if (!rec?.blob) throw new Error('找不到這一版')
    return rec.blob
  }

  /** 上傳自己的圖片（也算一版） */
  async function upload(key: string, file: File) {
    if (!file.type.startsWith('image/')) throw new Error('只能上傳圖片')
    await addVersion(key, { blob: file, from: 'upload', time: Date.now() }, true)
  }

  // ---- 正式收錄的立繪 ----

  function libraryImageMeta(rec: PortraitRecord): LibraryPortrait {
    const { blob: _blob, ...meta } = rec
    return { ...meta, portraitId: portraitIdOf(rec) }
  }

  function loadLibrary(key: string): Promise<PortraitLibrary> {
    requireCharacterKey(key)
    return portraitTransaction('readonly', async (store) => {
      const prefix = `${key}${ART}`
      const [current, collected, settings] = await Promise.all([
        getRecord<PortraitRecord>(store, key),
        request<PortraitRecord[]>(store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
        readLibrarySettings(store, key),
      ])
      const images = new Map(collected.filter((record) => record.portraitId !== BUILTIN_PORTRAIT_ID)
        .map((record) => [portraitIdOf(record), libraryImageMeta(record)]))
      const mainId = current?.blob ? portraitIdOf(current) : undefined
      if (mainId && current) images.set(mainId, libraryImageMeta(current))
      const ids = new Set(images.keys())
      const names = cleanPortraitNames(settings.names, ids, key)
      return {
        mainId,
        images: [...images.values()].sort((a, b) => b.time - a.time),
        bindings: cleanBindings(settings, ids, key),
        ...(names ? { names } : {}),
      }
    })
  }

  async function findLibraryImage(store: IDBObjectStore, key: string, id: string): Promise<PortraitRecord | undefined> {
    if (!validCustomPortraitId(id)) return undefined
    const current = await getRecord<PortraitRecord>(store, key)
    if (current?.blob && portraitIdOf(current) === id) return current
    return getRecord<PortraitRecord>(store, artKey(key, id))
  }

  async function libraryPortraitBlob(key: string, id: string): Promise<Blob | undefined> {
    requireCharacterKey(key)
    if (id === BUILTIN_PORTRAIT_ID) return builtinPortraitBlob(key)
    return portraitTransaction('readonly', async (store) => (await findLibraryImage(store, key, id))?.blob)
  }

  async function renamePortrait(key: string, id: string, name: string) {
    requireCharacterKey(key)
    const title = name.trim()
    if (!title || title.length > PORTRAIT_NAME_LIMIT) throw new Error(`立繪名稱需為 1 到 ${PORTRAIT_NAME_LIMIT} 字`)
    await portraitTransaction('readwrite', async (store) => {
      const exists = id === BUILTIN_PORTRAIT_ID ? builtinFor(key) : (await findLibraryImage(store, key, id))?.blob
      if (!exists) throw new Error('找不到這張立繪')
      const settings = await readLibrarySettings(store, key)
      settings.names = { ...settings.names, [id]: title }
      await request(store.put(settings, bindingKey(key)))
    })
  }

  /** 直接收錄新圖（用於指定用途的生成或上傳）。 */
  async function addLibraryPortrait(key: string, record: PortraitRecord): Promise<string> {
    requireCharacterKey(key)
    if (!record.blob.type.startsWith('image/')) throw new Error('只能收錄圖片')
    const id = newPortraitId()
    await idbPut(artKey(key, id), { ...record, portraitId: id })
    return id
  }

  /** 將主要形象或一筆生成歷史收錄到正式立繪庫。重複收錄同一張圖時沿用 ID。 */
  function collectPortrait(key: string, sourceKey = key): Promise<string> {
    requireCharacterKey(key)
    if (sourceKey !== key && !sourceKey.startsWith(`${key}~`)) throw new Error('這張形象圖不屬於此角色')
    return portraitTransaction('readwrite', async (store) => {
      const record = await getRecord<PortraitRecord>(store, sourceKey)
      if (!record?.blob) throw new Error('找不到這張形象圖')
      const id = portraitIdOf(record)
      await request(store.put({ ...record, portraitId: id }, artKey(key, id)))
      return id
    })
  }

  /** 自訂立繪收入立繪庫，內建原版沿用遊戲圖檔。 */
  async function keepLibraryImage(store: IDBObjectStore, key: string, id: string) {
    if (id === BUILTIN_PORTRAIT_ID) {
      if (!builtinFor(key)) throw new Error('這個角色沒有內建立繪')
      return undefined
    }
    const record = await findLibraryImage(store, key, id)
    if (!record?.blob) throw new Error('找不到這張立繪')
    const collected = { ...record, portraitId: id }
    await request(store.put(collected, artKey(key, id)))
    return collected
  }

  async function setPortraitPurpose(key: string, purpose: PortraitPurpose, id: string | null) {
    requireCharacterKey(key)
    const current = await portraitTransaction('readwrite', async (store) => {
      if (purpose === 'main') {
        const record = id ? await keepLibraryImage(store, key, id) : undefined
        if (record) await request(store.put(record, key))
        else await request(store.delete(key))
        return record
      }
      const bindings = await readLibrarySettings(store, key)
      if (id) {
        await keepLibraryImage(store, key, id)
        bindings.purposes[purpose] = id
      } else delete bindings.purposes[purpose]
      await request(store.put(bindings, bindingKey(key)))
    })
    if (purpose === 'main') show(key, current)
  }

  /** 儲存這張圖綁定的所有技能；同一個技能重新指定時換到新圖。 */
  async function setPortraitSkills(key: string, id: string, skillIds: readonly string[]) {
    requireCharacterKey(key)
    await portraitTransaction('readwrite', async (store) => {
      const bindings = await readLibrarySettings(store, key)
      await keepLibraryImage(store, key, id)
      const skills = Object.entries(bindings.skills).filter(([, image]) => image !== id)
      for (const skill of skillIds) if (skill.trim()) skills.push([skill, id])
      bindings.skills = Object.fromEntries(skills)
      await request(store.put(bindings, bindingKey(key)))
    })
  }

  async function removeLibraryPortrait(key: string, id: string) {
    requireCharacterKey(key)
    if (id === BUILTIN_PORTRAIT_ID) throw new Error('內建原版立繪無法刪除')
    if (!validCustomPortraitId(id)) return
    await portraitTransaction('readwrite', async (store) => {
      const current = await getRecord<PortraitRecord>(store, key)
      if (current?.blob && portraitIdOf(current) === id) throw new Error('這張立繪是主要形象，請先切換主要形象')
      const bindings = await readLibrarySettings(store, key)
      for (const { id: purpose } of PORTRAIT_PURPOSES) {
        if (purpose !== 'main' && bindings.purposes[purpose] === id) delete bindings.purposes[purpose]
      }
      bindings.skills = Object.fromEntries(Object.entries(bindings.skills).filter(([, image]) => image !== id))
      if (bindings.names) delete bindings.names[id]
      await request(store.put(bindings, bindingKey(key)))
      await request(store.delete(artKey(key, id)))
    })
  }

  // ---- 描述 ----

  /** 依角色資料與提示詞模板組成的描述 */
  function baseDescription(state: GameState, id: string): string {
    const subject = portraitSubject(state, id)
    if (!subject) throw new Error('找不到這個角色')
    const image = useImageSettings()
    return portraitPrompt(subject, image.template, image.style)
  }

  /** 這個角色的語意描述：記住的描述優先，沒有時依提示詞模板與畫風組成 */
  function describe(state: GameState, id: string): string {
    return descs.value[portraitKey(state, id)] || baseDescription(state, id)
  }

  /** 記住（text 有內容）或忘掉這個角色改過的描述 */
  async function setDescription(key: string, text: string | null) {
    if (text?.trim()) {
      await idbPut(descKey(key), { text: text.trim(), time: Date.now() })
      descs.value[key] = text.trim()
    } else {
      await idbDelete(descKey(key))
      delete descs.value[key]
    }
  }

  // ---- 生成 ----

  /** 預處理：請大語言模型依這個服務的指示改寫描述；沒有選預處理時原樣回傳 */
  async function preprocess(semantic: string, service: ImageServiceId, signal: AbortSignal, usageKey = OTHER_USAGE): Promise<string> {
    const image = useImageSettings()
    const pre = image.preprocessorFor(service)
    if (!pre) return semantic
    const settings = useSettings()
    const game = useGame()
    const src = settings.sourceFor('tags')
    if (!settings.sourceReady(src.index)) throw new Error(`「插圖提示詞預處理」的模型來源（${src.name}）還沒設定好`)
    const collector = game.usageCollector(game.originOf('tags', src))
    const { completeText } = await import('@/narrator/providers')
    const text = await completeText(src.provider, src.config, preprocessPrompt(semantic, pre.instructions), signal, collector.onUsage)
    collector.flush(usageKey)
    const out = cleanPreprocessed(text, pre.output, semantic)
    if (!out) throw new Error(`模型沒有回傳預處理的結果（${pre.name}）`)
    return out
  }

  /** 用這個服務出圖（ComfyUI 用目前的設定組合） */
  async function render(service: ImageServiceId, req: ImageRequest): Promise<ImageResult> {
    const image = useImageSettings()
    if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 🎨 插圖生成）')
    return renderImage(service, image.configs[service], { ...req, ...(service === 'comfyui' ? { comfy: req.comfy ?? image.preset() } : {}) })
  }

  /** 生成的流程：記下工作狀態、可以取消、出錯時留下訊息 */
  async function withJob<T>(key: string, job: PortraitJob, fn: (signal: AbortSignal, step: (patch: Partial<PortraitJob>) => void) => Promise<T>): Promise<T | undefined> {
    if (jobs.value[key] && jobs.value[key]!.stage !== 'error') return undefined
    const controller = new AbortController()
    controllers.set(key, controller)
    jobs.value[key] = job
    try {
      const out = await fn(controller.signal, (patch) => { jobs.value[key] = { ...jobs.value[key]!, ...patch } })
      delete jobs.value[key]
      return out
    } catch (e) {
      if (controller.signal.aborted) delete jobs.value[key]
      else jobs.value[key] = { ...jobs.value[key]!, stage: 'error', error: e instanceof Error ? e.message : String(e) }
      return undefined
    } finally {
      controllers.delete(key)
    }
  }

  /** 生成新的一版。立繪庫新增圖片時可保留目前的主要形象。 */
  async function generate(state: GameState, id: string, { makeCurrent = true } = {}) {
    const key = portraitKey(state, id)
    const image = useImageSettings()
    const service = image.service
    return withJob(key, { stage: 'tags', semantic: describe(state, id) }, async (signal, step) => {
      const semantic = jobs.value[key]!.semantic!
      if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 🎨 插圖生成）')
      const prompt = await preprocess(semantic, service, signal)
      if (prompt !== semantic) step({ tags: prompt })
      step({ stage: 'image' })
      const out = await render(service, { prompt, signal })
      return addVersion(key, {
        blob: out.blob, prompt, ...(prompt !== semantic ? { semantic } : {}), service, ...(out.seed !== undefined ? { seed: out.seed } : {}),
        from: 'generate', time: Date.now(),
      }, makeCurrent)
    })
  }

  // ---- 第一次產生關係時自動畫（插圖設定的 portraitAuto）：一張一張排隊 ----
  let autoQueue: Promise<void> = Promise.resolve()
  const autoQueued = new Set<string>()

  /** 這些人第一次出現在人際關係裡：沒有形象圖（內建的或畫過的）就排隊畫一張 */
  function autoPortraits(state: GameState, ids: string[]) {
    const image = useImageSettings()
    if (!image.portraitAuto || !image.ready()) return
    for (const id of ids) {
      const key = portraitKey(state, id)
      if (autoQueued.has(key) || builtinPortrait(id)) continue
      autoQueued.add(key)
      autoQueue = autoQueue.then(async () => {
        try {
          if (await currentPortraitBlob(key)) return
          await generate(state, id)
        } finally {
          autoQueued.delete(key)
        }
      })
    }
  }

  /**
   * 這個人的樣子整個變了（歡愉的惡作劇改了性別）：目前的形象圖退成舊版（不刪，畫了新的之後可以翻回來或在進階裡挑）、
   * 記住的描述清掉（之後照新的資料寫），設定開了自動畫時排隊畫一張新的。
   */
  async function retire(state: GameState, id: string) {
    const key = portraitKey(state, id)
    if (await idbGet<PortraitRecord>(key).catch(() => undefined)) {
      await loadVersions(key) // 目前的圖還不是一版時先補成一版
      await remove(key)
    }
    await setDescription(key, null)
    autoPortraits(state, [id])
  }

  /** 以圖生圖的底圖：縮放成這個服務的尺寸 */
  async function initFrom(blob: Blob, service: ImageServiceId, strength: number, mask?: Blob): Promise<ImageInit> {
    const { width, height } = useImageSettings().sizeFor(service)
    return { image: await fitImage(blob, width, height), strength, ...(mask ? { mask: await fitImage(mask, width, height) } : {}) }
  }

  /**
   * 一般模式的微調：以目前的形象圖為底重畫。preset 是 TWEAKS 的一個；text 是玩家自己寫的想改什麼（中文也可以）。
   * 寫了文字而且有預處理時，把「這次要改的」接在描述後面重新預處理；OpenAI 照文字指示改圖
   */
  async function tweak(state: GameState, id: string, preset: string, text = '', opts: { makeCurrent?: boolean; source?: { portraitId: string } | 'builtin' } = {}) {
    const key = portraitKey(state, id)
    const selected = opts.source
    const rec = typeof selected === 'object'
      ? await portraitTransaction('readonly', (store) => findLibraryImage(store, key, selected.portraitId))
      : selected ? undefined : await idbGet<PortraitRecord>(key)
    const base = rec?.blob ?? (typeof selected === 'object' ? undefined : await builtinPortraitBlob(key))
    if (!base) throw new Error('還沒有形象圖可以微調')
    const image = useImageSettings()
    const service = image.service
    const p = TWEAKS[preset]
    const change = text.trim()
    const note = [p && preset !== 'variation' ? p.label : '', change].filter(Boolean).join('・') || (p?.label ?? '')
    return withJob(key, { stage: 'image' }, async (signal, step) => {
      if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 🎨 插圖生成）')
      let prompt: string
      let semantic: string | undefined
      if (service === 'openai') prompt = editInstruction([p?.add, change].filter(Boolean).join(', '))
      else if (change && image.preprocessorFor(service)) {
        semantic = `${rec?.semantic ?? describe(state, id)}\nChange in this version (must be reflected): ${change}`
        step({ stage: 'tags', semantic })
        prompt = await preprocess(semantic, service, signal)
        prompt = appendPrompt(prompt, p?.add)
        step({ stage: 'image', tags: prompt })
      } else prompt = appendPrompt(rec?.prompt ?? describe(state, id), p?.add, change)
      const strength = change ? TWEAK_TEXT_STRENGTH : p?.strength ?? 0.4
      const negative = p?.negative ? [image.negativeFor(service), p.negative].filter(Boolean).join(', ') : undefined
      const out = await render(service, { prompt, signal, init: await initFrom(base, service, strength), ...(negative ? { negative } : {}) })
      return addVersion(key, {
        blob: out.blob, prompt, ...(semantic ? { semantic } : rec?.semantic ? { semantic: rec.semantic } : {}), service,
        ...(out.seed !== undefined ? { seed: out.seed } : {}), ...(negative ? { negative } : {}), from: 'tweak', note, time: Date.now(),
      }, opts.makeCurrent ?? true)
    })
  }

  /** 進階：只預處理，不生圖（看看會改成什麼） */
  async function preprocessOnly(key: string, semantic: string): Promise<string | undefined> {
    const service = useImageSettings().service
    return withJob(key, { stage: 'tags', semantic }, async (signal) => preprocess(semantic, service, signal))
  }

  /** 進階：照玩家改過的描述或提示詞生成；成為新的一版，不換掉目前的形象圖（回傳新版的 vkey） */
  async function studioGenerate(key: string, req: StudioRequest): Promise<string | undefined> {
    const image = useImageSettings()
    const service = image.service
    return withJob(key, { stage: req.prompt ? 'image' : 'tags', ...(req.semantic ? { semantic: req.semantic } : {}) }, async (signal, step) => {
      if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 🎨 插圖生成）')
      const semantic = req.prompt ? undefined : req.semantic?.trim()
      if (!req.prompt && !semantic) throw new Error('描述是空的')
      const prompt = req.prompt?.trim() || await preprocess(semantic!, service, signal)
      step({ stage: 'image', tags: prompt })
      let init: ImageInit | undefined
      if (req.base) {
        const blob = req.base.file ?? (req.base.vkey ? await versionBlob(req.base.vkey) : undefined)
        if (!blob) throw new Error('要選一張底圖')
        init = await initFrom(blob, service, req.base.strength, req.base.mask)
      }
      const negative = req.negative?.trim()
      const out = await render(service, {
        prompt, signal, ...(negative ? { negative } : {}), ...(req.seed !== undefined ? { seed: req.seed } : {}), ...(init ? { init } : {}),
      })
      return addVersion(key, {
        blob: out.blob, prompt, ...(semantic && semantic !== prompt ? { semantic } : {}), service, ...(out.seed !== undefined ? { seed: out.seed } : {}),
        ...(negative ? { negative } : {}), from: 'studio', ...(init ? { note: init.mask ? '局部重繪' : '以圖生圖' } : {}), time: Date.now(),
      }, false)
    })
  }

  // ---- 跟著存檔匯出、匯入；清理沒有存檔用到的圖 ----

  /** 讀出這一局的圖片與綁定，快照中的主要形象與立繪庫資料屬於同一次讀取。 */
  function snapshotArchive(seed: number) {
    return portraitTransaction('readonly', async (store) => {
      const prefix = `${seed}:`
      const keys = await storedKeys(store, IDBKeyRange.bound(prefix, `${prefix}\uffff`))
      return readArchiveRecords(store, keys)
    })
  }

  async function countFor(seed: number): Promise<number> {
    try {
      return countArchiveRecords(await snapshotArchive(seed))
    } catch {
      return 0
    }
  }

  /** 同一張圖同時是主要形象與收藏時，匯出檔裡只放一份圖片資料。 */
  async function exportFor(seed: number): Promise<PortraitArchive> {
    const { pictures, libraries } = await snapshotArchive(seed)
    const prefixLength = `${seed}:`.length
    const portraits: [string, PortraitFile][] = []
    for (const [key, record] of pictures) portraits.push([key.slice(prefixLength), await encodePortrait(record)])
    const portraitLibrary: [string, PortraitLibraryFile][] = []
    for (const [key, library] of libraries) {
      const current = pictures.get(key)
      const mainId = current && portraitIdOf(current)
      const imageIds = new Set(library.images.keys())
      const bindings = cleanBindings(library.settings, imageIds, key)
      const names = cleanPortraitNames(library.settings.names, mainId ? new Set([...imageIds, mainId]) : imageIds, key)
      if (!library.images.size && !Object.keys(bindings.purposes).length && !Object.keys(bindings.skills).length && !names) continue
      const images: [string, PortraitFile | null][] = []
      for (const [id, image] of library.images) images.push([id, id === mainId ? null : await encodePortrait(image)])
      portraitLibrary.push([key.slice(prefixLength), {
        images: Object.fromEntries(images),
        ...bindings,
        ...(names ? { names } : {}),
      }])
    }
    return {
      ...(portraits.length ? { portraits: Object.fromEntries(portraits) } : {}),
      ...(portraitLibrary.length ? { portraitLibrary: Object.fromEntries(portraitLibrary) } : {}),
    }
  }

  /** 整批驗證圖片與綁定後寫入。同角色的綁定依新檔還原，已有的收藏依 ID 合併。 */
  async function importFor(seed: number, archive: PortraitArchive): Promise<number> {
    const pictures = new Map<string, PortraitRecord>()
    const libraries = new Map<string, LibraryRecords>()
    for (const [id, file] of Object.entries(archive.portraits ?? {})) {
      if (!id || isSideKey(id) || typeof file?.data !== 'string') continue
      pictures.set(`${seed}:${id}`, decodePortrait(file))
    }
    for (const [id, library] of Object.entries(archive.portraitLibrary ?? {})) {
      const key = `${seed}:${id}`
      if (!isCharacterKey(key) || !library?.images || typeof library.images !== 'object') continue
      const current = pictures.get(key)
      const images = new Map<string, PortraitRecord>()
      for (const [imageId, file] of Object.entries(library.images)) {
        if (!validCustomPortraitId(imageId)) continue
        if (file === null && current && portraitIdOf(current) === imageId) {
          images.set(imageId, { ...current, portraitId: imageId })
        } else if (typeof file?.data === 'string') {
          images.set(imageId, { ...decodePortrait(file), portraitId: imageId })
        }
      }
      const imageIds = new Set(images.keys())
      const names = cleanPortraitNames(library.names, current ? new Set([...imageIds, portraitIdOf(current)]) : imageIds, key)
      libraries.set(key, { images, settings: { ...cleanBindings(library, imageIds, key), ...(names ? { names } : {}) } })
    }
    await portraitTransaction('readwrite', async (store) => {
      const writes: Promise<IDBValidKey>[] = []
      for (const [key, record] of pictures) writes.push(request(store.put(record, key)))
      for (const [key, library] of libraries) {
        for (const [id, image] of library.images) writes.push(request(store.put(image, artKey(key, id))))
        writes.push(request(store.put(library.settings, bindingKey(key))))
      }
      await Promise.all(writes)
    })
    for (const [key, record] of pictures) show(key, record)
    const n = countArchiveRecords({ pictures, libraries })
    if (n || libraries.size) imported.value++
    return n
  }

  /** 刪掉不屬於這些局（種子）的圖；回傳刪掉的張數 */
  async function pruneExcept(seeds: Set<number>): Promise<number> {
    const keep = new Set([...seeds].map(String))
    const { keys, count } = await portraitTransaction('readwrite', async (store) => {
      const keys = (await storedKeys(store)).filter((key) => !keep.has(key.split(':')[0]!))
      const count = countArchiveRecords(await readArchiveRecords(store, keys))
      await Promise.all(keys.map((key) => request(store.delete(key))))
      return { keys, count }
    })
    for (const key of keys) {
      if (key in urls.value) show(key, undefined)
      if (key in versionUrls.value) dropUrl(key)
    }
    return count
  }

  function cancel(key: string) {
    controllers.get(key)?.abort()
  }

  function clearError(key: string) {
    if (jobs.value[key]?.stage === 'error') delete jobs.value[key]
  }

  return {
    urls, records, jobs, versions, versionUrls, descs, imported,
    load, upload, remove, describe, baseDescription, setDescription, generate, autoPortraits, retire, tweak, preprocessOnly, studioGenerate,
    loadVersions, useVersion, removeVersion, removeCurrent, versionBlob, preprocess, render, withJob,
    loadLibrary, libraryPortraitBlob, renamePortrait, addLibraryPortrait, collectPortrait, setPortraitPurpose, setPortraitSkills, removeLibraryPortrait,
    cancel, clearError, countFor, exportFor, importFor, pruneExcept,
  }
})
