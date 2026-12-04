// 插圖生成：服務的模板（ChatGPT、NovelAI、ComfyUI）、角色形象插圖的提示詞、生圖提示詞的預處理（交給大語言模型改寫）。
// 送出請求的程式在 imageProviders.ts；設定存在瀏覽器（stores/image.ts），見 docs/PORTRAITS.md。

import { itemLabel } from '@/engine/itemKey'
import { bodyImageNotes } from '@/engine/pregnancy'
import { className, genderName, lewdRules, raceImageName } from '@/engine/data'
import { currentRegion, exposureAt, lewdOf, npcLewd, vacuumSides } from '@/engine/lewd'
import { gearName, gearRules, isExtraSlot } from '@/engine/gear'
import { npcOutfit } from '@/engine/outfits'
import { appearanceOf, npcRecord, npcTitle } from '@/engine/npcs'
import { placeName, tattooDesc, tattooName, tattoosOf } from '@/engine/tattoos'
import type { EquippedGear, GameState, GearSlot } from '@/engine/types'
import { isLayout, layoutText, parseLayout, portraitBox, type ShotSize } from './mossLayout'
import type { Prompt } from './prompt'

export type ImageServiceId = 'openai' | 'novelai' | 'comfyui'

/** 一個生圖服務的設定（每個服務各自保存，切換服務不會弄丟 key） */
export interface ImageServiceConfig {
  apiKey: string
  baseURL: string
  /** OpenAI：模型；NovelAI：模型（ComfyUI 的模型與參數改放在設定組合裡，見 comfy.ts；這裡的舊值只用來轉換） */
  model: string
  width: number
  height: number
  steps: number
  /** CFG（提示詞的影響力） */
  scale: number
  sampler: string
  /** 負面提示詞（OpenAI 不支援） */
  negative: string
  /** 舊版 ComfyUI 的工作流程（升級時轉成設定組合） */
  workflow: string
  /** 額外的請求參數（JSON，合併進請求；NovelAI 合併進 parameters） */
  extra: string
}

export interface ImageServiceInfo {
  id: ImageServiceId
  name: string
  /** 預設的設定 */
  defaults: Omit<ImageServiceConfig, 'apiKey'>
  keyOptional?: boolean
  /** 預設用哪一份預處理指示（空字串是不預處理） */
  preprocess: string
  /** 設定畫面的說明 */
  note: string
  /** 可以選的尺寸（寬 × 高） */
  sizes: [number, number][]
}

export const NEGATIVE = 'lowres, bad anatomy, bad hands, missing fingers, extra digits, fewer digits, cropped, worst quality, low quality, jpeg artifacts, text, signature, watermark, username, blurry'

/** ComfyUI 的預設工作流程（API 格式）：一般的文生圖。代號會換成設定與提示詞 */
export const DEFAULT_COMFY_WORKFLOW = JSON.stringify({
  3: {
    class_type: 'KSampler',
    inputs: {
      seed: '%seed%', steps: '%steps%', cfg: '%scale%', sampler_name: '%sampler%', scheduler: 'normal', denoise: 1,
      model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0],
    },
  },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '%model%' } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: '%width%', height: '%height%', batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%', clip: ['4', 1] } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: '%negative%', clip: ['4', 1] } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { filename_prefix: 'elondia', images: ['8', 0] } },
}, null, 2)

export const IMAGE_SERVICES: ImageServiceInfo[] = [
  {
    id: 'openai',
    name: 'ChatGPT（OpenAI 圖片 API）',
    defaults: { baseURL: 'https://api.openai.com/v1', model: 'gpt-image-1', width: 1024, height: 1536, steps: 0, scale: 0, sampler: '', negative: '', workflow: '', extra: '' },
    preprocess: '',
    note: '用 OpenAI 的 /images/generations。看得懂一般的句子描述（不需要 Danbooru 標籤）；不支援負面提示詞。也可以填相容的服務網址。',
    sizes: [[1024, 1536], [1024, 1024], [1536, 1024]],
  },
  {
    id: 'novelai',
    name: 'NovelAI',
    defaults: {
      baseURL: 'https://image.novelai.net', model: 'nai-diffusion-4-5-full', width: 832, height: 1216, steps: 28, scale: 5,
      sampler: 'k_euler_ancestral', negative: NEGATIVE, workflow: '', extra: '',
    },
    preprocess: 'danbooru',
    note: '用 NovelAI 的 /ai/generate-image（key 是帳號設定裡的 Persistent API Token）。動漫模型只看得懂 Danbooru 標籤，建議用「Danbooru 標籤」預處理。瀏覽器直接呼叫被擋（CORS）時，把網址換成自己的轉送代理。',
    sizes: [[832, 1216], [1024, 1024], [1216, 832]],
  },
  {
    id: 'comfyui',
    name: 'ComfyUI（自架）',
    defaults: {
      baseURL: 'http://127.0.0.1:8188', model: 'model.safetensors', width: 832, height: 1216, steps: 28, scale: 6,
      sampler: 'euler_ancestral', negative: NEGATIVE, workflow: DEFAULT_COMFY_WORKFLOW, extra: '',
    },
    keyOptional: true,
    preprocess: 'danbooru',
    note: '自己架的 ComfyUI：啟動時要加 --enable-cors-header。先在「伺服器」連線讀取清單，再到「設定組合」選模型（Checkpoint、UNet、MOSS-Image 只用 ComfyUI 內建的節點，也可以貼上自己的工作流程）；「匯入」可以把跑得動的工作流程變成一組設定。',
    sizes: [[832, 1216], [1024, 1024], [1216, 832], [512, 768]],
  },
]

export function imageServiceInfo(id: ImageServiceId): ImageServiceInfo {
  return IMAGE_SERVICES.find((s) => s.id === id) ?? IMAGE_SERVICES[0]!
}

// ---- 角色形象插圖的提示詞 ----

/** 畫一個角色需要的資料 */
export interface PortraitSubject {
  id: string
  name: string
  gender: string
  race: string
  /** 職業或身分 */
  role: string
  level?: number
  appearance: string
  personality: string
  background: string
  gear: string[]
  /** 刺青與印記：「部位：名稱（外觀）」 */
  tattoos: string[]
  /** 構圖：刺青、腿部飾品、露出的內褲在下半身時拉遠（full body、cowboy shot），否則 upper body */
  composition?: string
  /** 慾望的氣質：淫亂、曝露名聲達到門檻時的一句英文描述（lewd.json 的 portrait） */
  allure?: string
}

/** 淫亂、曝露名聲（目前的地區）換成形象圖的氣質描述：各取達到的最高一句 */
export function portraitAllure(lewdness: number, exposure: number): string {
  const r = lewdRules.portrait
  const pick = (rows: [number, string][] | undefined, v: number) => [...(rows ?? [])].reverse().find(([min]) => v >= min)?.[1]
  return [pick(r.lewdness, lewdness), pick(r.exposure, exposure)].filter(Boolean).join(', ')
}

// 下半身的刺青部位與裝備欄位：形象圖要拉遠才畫得到。
// 只算正面看得到的部位：形象圖是面向觀眾的，臀部、背部的刺青在正面的鏡頭裡本來就看不到，
// 為它們拉遠構圖只會讓預處理把刺青硬塞到看得到的地方（臀部的刺青被畫到小腹上）
const FULL_BODY_PLACES = new Set(['left_thigh', 'right_thigh', 'left_calf', 'right_calf'])
const WAIST_PLACES = new Set(['belly'])
/** 在身體背面的部位：交給預處理時標出來，正面的鏡頭不畫 */
export const BACK_PLACES = new Set(['back', 'hips'])

/** 依刺青與裝備決定構圖（見 PortraitSubject.composition）；背面的部位（BACK_PLACES）不影響 */
export function portraitComposition(places: string[], slots: string[]): string {
  if (places.some((p) => FULL_BODY_PLACES.has(p)) || slots.includes('leg_accessory')) return 'full body'
  if (places.some((p) => WAIST_PLACES.has(p)) || slots.includes('underwear_bottom')) return 'cowboy shot'
  return 'upper body'
}

/** 真空的一側給生圖的寫法 */
const VACUUM_IMAGE: Record<'top' | 'bottom', string> = { top: '沒穿內衣（no bra）', bottom: '沒穿內褲（no panties）' }

/**
 * 身上的裝備（名稱）：內衣、內褲被上身、下身的衣物蓋住時標「穿在裡面」；回傳露在外面的欄位。
 * 種族改名的欄位照它收的部位算（人馬族的「後蹄」是鞋子：不會被蓋住，也不會拉成腰部的構圖）
 */
function wornGear(gear: Partial<Record<GearSlot, EquippedGear>> | undefined, race?: string): { names: string[]; visible: string[] } {
  const names: string[] = []
  const visible: string[] = []
  const cover: Partial<Record<GearSlot, GearSlot>> = { underwear_top: 'body', underwear_bottom: 'legs' }
  const relabel = (race && gearRules.races[race]?.relabel) || {}
  for (const [raw, g] of Object.entries(gear ?? {}) as [GearSlot, EquippedGear | undefined][]) {
    if (!g?.name) continue
    const slot = (relabel[raw]?.as as GearSlot | undefined) ?? raw
    const over = cover[slot]
    const hidden = !!over && !!gear?.[over]
    names.push(hidden ? `${g.name}（穿在裡面）` : g.name)
    // 額外飾品欄：照底材原本的部位（腿部飾品要拉遠構圖）
    if (!hidden) visible.push(isExtraSlot(slot) ? gearRules.bases[g.spec?.base ?? '']?.slot ?? slot : slot)
  }
  return { names, visible }
}

/** 隊伍成員或登場過的 NPC 的形象資料 */
export function portraitSubject(state: GameState, id: string): PortraitSubject | undefined {
  const m = state.party.find((x) => x.id === id)
  const rec = npcRecord(state, id)
  if (!m && !rec) return undefined
  const gender = m?.gender ?? rec?.gender
  // 主角的性別是自由輸入的文字；NPC 是性別 id
  const genderText = !gender ? '' : m?.isPlayer ? gender : genderName(gender)
  const worn = wornGear(m ? m.gear : rec?.character?.gear, m?.race ?? rec?.race)
  // 真空：只寫會走光的那一側（no bra / no panties）
  const gear = [...worn.names, ...(m ? vacuumSides(m).map((v) => VACUUM_IMAGE[v]) : [])]
  // 還沒有戰鬥資料的人（普通人、還沒登場的冒險者）：內容頁籤指定的裝備，沒有時依身分穿的服裝
  const defGear = gear.length ? [] : rec?.gear ? Object.values(rec.gear).filter((g) => !!g).map((g) => gearName(g!)) : rec ? wornGear(npcOutfit(rec, rec.class ? undefined : state.time.day), rec.race).names : []
  const tattoos = tattoosOf(m ?? rec?.character)
  return {
    id,
    name: m?.name ?? rec!.name,
    gender: genderText,
    // 種族附上一定要畫出來的特徵（attributes.json 的 image_tags）
    race: raceImageName(m?.race ?? rec!.race),
    role: m ? className(m.class) : npcTitle(rec!),
    level: m?.level ?? rec?.level,
    // 懷孕（中期以後）與泌乳：接在外貌後面（docs/FAMILY.md）
    appearance: [appearanceOf(id, m?.appearance ?? rec?.appearance), ...bodyImageNotes(state, id)].filter(Boolean).join('；'),
    personality: m?.personality ?? rec?.personality ?? '',
    background: m?.background ?? rec?.background ?? '',
    // 自訂裝備的鍵帶著看不見的雜湊（engine/itemKey.ts）：生圖的描述只用顯示的名字（ChatGPT 生圖預設不預處理，描述會原樣送出）
    gear: [...gear, ...defGear].map(itemLabel),
    tattoos: tattoos.map((t) => {
      const name = tattooName(t)
      const desc = tattooDesc(t).slice(0, 60)
      // 背面的部位標出來：預處理照鏡頭決定要不要畫（正面的圖不畫，也不能搬到別的部位）
      return `${placeName(t.place)}${BACK_PLACES.has(t.place) ? '（身體背面）' : ''}：${name || desc}${name && desc ? `（${desc}）` : ''}`
    }),
    composition: portraitComposition(tattoos.map((t) => t.place), worn.visible),
    allure: portraitAllure((m ?? rec?.character ? lewdOf((m ?? rec!.character)!) : npcLewd(rec!)).lewdness, m ? exposureAt(state, m.id, currentRegion(state)) : 0),
  }
}

/** 加上 {allure} 之前的預設模板（讀設定時換成新的預設） */
const PORTRAIT_TEMPLATE_V2 = [
  'A single-character portrait illustration for a fantasy role-playing game.',
  'Character: {name}, {gender} {race}, {role}.',
  'Appearance: {appearance}',
  'Outfit and equipment: {gear}',
  'Tattoos and marks: {tattoos}',
  'Personality, shown through expression and pose: {personality}',
  'Background story hints: {background}',
  'Composition: {composition}, facing the viewer, simple softly lit fantasy background, only one person, no text, no watermark.',
  'Art style: {style}',
].join('\n')

/** 預設的形象插圖提示詞（{代號} 會換成角色的資料；值是空的那一行整行拿掉） */
export const DEFAULT_PORTRAIT_TEMPLATE = [
  'A single-character portrait illustration for a fantasy role-playing game.',
  'Character: {name}, {gender} {race}, {role}.',
  'Appearance: {appearance}',
  'Outfit and equipment: {gear}',
  'Tattoos and marks: {tattoos}',
  'Personality, shown through expression and pose: {personality}',
  'Allure: {allure}',
  'Background story hints: {background}',
  'Composition: {composition}, facing the viewer, simple softly lit fantasy background, only one person, no text, no watermark.',
  'Art style: {style}',
].join('\n')

/** 以前的預設模板（構圖寫死 upper body）：讀設定時換成新的預設 */
export const LEGACY_PORTRAIT_TEMPLATES = [PORTRAIT_TEMPLATE_V2.replace('{composition}', 'upper body'), PORTRAIT_TEMPLATE_V2]

export const DEFAULT_STYLE = 'detailed anime-style fantasy illustration, painterly shading, soft lighting'

/** 把模板的代號換成角色的資料 */
export function portraitPrompt(subject: PortraitSubject, template: string, style: string): string {
  const values: Record<string, string> = {
    name: subject.name, gender: subject.gender, race: subject.race, role: subject.role,
    level: subject.level ? String(subject.level) : '', appearance: subject.appearance, personality: subject.personality,
    background: subject.background.slice(0, 200), gear: subject.gear.join('、'), tattoos: (subject.tattoos ?? []).join('；'), style,
    composition: subject.composition ?? 'upper body',
    allure: subject.allure ?? '',
  }
  // 自訂的模板沒有 {composition}：寫死的 upper body 換成需要的構圖（下半身的刺青、腿部飾品才畫得到）
  if (!template.includes('{composition}') && values.composition !== 'upper body') template = template.replace(/upper[ -]body/gi, values.composition!)
  return template
    .split('\n')
    // 只有空值的代號：整行拿掉；有內容的照填
    .filter((line) => { const keys = [...line.matchAll(/\{(\w+)\}/g)].map((x) => x[1]!); return !keys.length || keys.some((k) => (values[k] ?? '').trim()) })
    .map((line) => line.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? ''))
    .map((line) => line.replace(/ {2,}/g, ' ').replace(/,\s*,/g, ',').replace(/\s+([,.])/g, '$1').trim())
    .filter(Boolean)
    .join('\n')
}

// ---- 生圖提示詞預處理 ----
// 送給生圖服務之前，先請大語言模型照一份「預處理指示」改寫角色描述：轉成 Danbooru 標籤、英文句子、JSON……
// 指示有內建的幾份，玩家也可以自己建立；output 決定怎麼整理模型的回覆。

/**
 * 模型回覆的整理方式：tags 整理成逗號分隔的標籤（去掉重複）；text 只拿掉程式碼框與前後空白，原樣送出（句子、JSON）；
 * layout 讀成相對版面（MOSS-Image：每個框佔畫面的百分比，程式修正、送出前換算座標，narrator/mossLayout.ts）
 */
export type PreprocessOutput = 'tags' | 'text' | 'layout'

export interface ImagePreprocessor {
  id: string
  name: string
  /** 交給大語言模型的指示（system） */
  instructions: string
  output: PreprocessOutput
  /** 內建的（不能修改，可以複製成自訂的） */
  builtin?: boolean
}

/**
 * 先鏡頭、再人體、最後才是細節（所有內建的預處理指示與日誌插圖的分鏡共用）。
 * 生圖模型會把寫進提示詞的東西都畫出來：看不到的部位上的刺青寫了，就會被搬到看得到的地方；
 * 為了讓小東西入鏡而安排的動作，會把姿勢與人物之間的互動扭壞。所以先定鏡頭與身體，再依鏡頭篩掉看不到的素材
 */
export const CAMERA_FIRST_RULES = [
  '先鏡頭、再人體、最後才是細節（照這個順序決定，後一步不能推翻前一步）：',
  'A. 鏡頭：照描述的 Composition 決定入鏡範圍（upper body 是頭頂到腰、cowboy shot 是頭頂到大腿中段、full body 是頭頂到腳），以及觀眾看到這個人的哪一面（沒有特別理由時是正面）。不要為了讓某個刺青、飾品或裝備入鏡而改鏡頭或朝向。',
  'B. 人體：在這個鏡頭裡排一個最自然、最正常的身體：一個主動作，兩隻手各做一件簡單的事或自然垂放，四肢與關節的方向正常。不要為了展示某個細節去指、去掀衣服、轉身或抬腿；有其他人時，互動要簡單合理，不要為了讓某件東西出現而安排多餘的動作或接觸。',
  'C. 素材篩選：描述給的是「這個角色有什麼」，不是「這張圖要畫什麼」。外貌、服裝、配件、武器、刺青與印記逐一檢查：在入鏡範圍內嗎？在看得到的那一面嗎（正面看不到背部與臀部，標「身體背面」的刺青就是；背面看不到臉、胸前、小腹）？沒有被衣服蓋住嗎（標「穿在裡面」的內衣、衣服底下的刺青）？沒有被姿勢或別的東西擋住嗎？任何一題答「否」就完全不寫：不要搬到別的部位（正面的圖寫了臀部的刺青，會被畫到小腹上）、不要寫 hidden、not visible、under the clothes 這類字（寫了反而會畫出來）、也不要回頭改鏡頭或姿勢。',
  'D. 通過篩選的才寫，並寫出部位。髮色、眼睛、種族特徵、體型與主要的服裝只要入鏡就一定要寫；不重要的小東西寫了會讓畫面變吵、或需要特別安排姿勢時，寧可省略。',
].join('\n')

/** 預設的 Danbooru 標籤指示 */
export const DEFAULT_TAG_INSTRUCTIONS = [
  '你是 AI 繪圖提示詞的轉換器。把使用者給的角色形象描述轉成 Danbooru 標籤格式的提示詞，給動漫風格的生圖模型（NovelAI、Stable Diffusion 的動漫模型等）使用。',
  '規則：',
  '1. 只輸出一行英文標籤，用「, 」分隔；不要任何說明、編號、引號或程式碼框。',
  '2. 順序：人數與性別（1girl、1boy、1other……）→ 外貌（髮色、髮型、眼睛顏色、膚色、體型、種族特徵，例如 pointy ears、cat ears、animal ears、tail、horns）→ 服裝與裝備 → 表情與姿勢 → 構圖（upper body、looking at viewer）→ 背景 → 畫質（masterpiece, best quality, very aesthetic）。',
  '3. 只用 Danbooru 上實際存在的標籤，空格不要換成底線；描述沒寫到的細節可以依角色設定合理補上，不要和描述衝突。',
  '4. 不要寫出角色名字或作品名稱。',
  '5. 大約 20～40 個標籤。',
  '6. 構圖照描述的 Composition（upper body、cowboy shot、full body）。刺青、印記與裝備照下面的順序決定要不要寫；要寫的保留成標籤並寫出部位（例如 butterfly tattoo, thigh tattoo）。',
  '7. 種族名稱後面括號裡的英文標籤是這個種族一定要畫出來的特徵（例如 fish tail, shark tail），原樣保留，不要省略或改寫（尾巴這類在背後的特徵，正面的圖寫成從身後露出來）。',
  CAMERA_FIRST_RULES,
].join('\n')

/**
 * MOSS-Image 的寫法（形象圖的預處理與日誌插圖的分鏡共用）：整理自玩家實測的經驗（docs/PORTRAITS.md 第 5.1 節）。
 * 重點：鏡頭寫具體、配色寫主次、不要的物件不寫進正面（寫「沒有」反而畫出來，放負面）、方向一致、手與道具各一個框
 */
export const MOSS_WRITING_RULES = [
  'caption 的寫法（英文）：',
  '- 開頭一行 Danbooru 標籤：人數與性別 → 外貌 → 服裝 → 動作與姿勢 → 構圖與鏡頭 → 場景（畫質詞與畫風由程式另外接，不要寫）。',
  '- 接著一句話總述這張圖（誰、在哪裡、在做什麼）。',
  '- 再分段寫自然語言，每段以標題開頭：Composition & Pose:（鏡頭距離、角度、人物在畫面的位置與姿勢）、Hair & Head Accessories:、Face & Expression:、Clothing & Details:（服裝逐件寫顏色、花紋、位置；刺青與印記寫出部位）、Lighting & Color:（光從哪來；配色寫主次：主色、輔色、點綴色，誰是最暗、誰是最亮的形狀）、Background:。',
  '- 鏡頭寫具體，例如 seen from a high angle from her left side, about 60 degrees off the front；a wide straight-on shot, horizontals level and verticals straight。不要寫 photograph（會畫成照片裡的照片）。',
  '- 不想出現的物件不要寫進 caption，連「沒有」「without」都不要寫（寫了反而會畫出來），放進 negative。屬性可以在 caption 糾正，同時把錯的版本放進 negative，例如 caption 寫 an armband (purple, not red)、negative 放 red armband；寫 her hands are bare、negative 放 gloves；只有一邊馬尾時寫 one single side ponytail on the left; the right side has no ponytail，negative 放 twintails, two ponytails。',
  '- 一陣風、一道光這類故事錨點要讓頭髮、衣物、落葉往同一個方向。',
].join('\n')

/** MOSS-Image 版面的框怎麼寫 */
export const MOSS_LAYOUT_RULES = [
  'items（框）的寫法：',
  '- 每個框佔畫面的範圍用百分比寫：x 是 [左, 右]、y 是 [上, 下]，原點在畫面左上角，0～100。不要寫像素。',
  '- label 只能是 character（人）、object（物件、身體部位、場景元素）、text（畫面上要出現的字，另外加 "text" 欄位寫那串字）。',
  '- 每個人一個 character 框，caption 寫這個人在這個鏡頭看得到的外觀、服裝、表情與姿勢（看不到的部位與素材不寫）。臉、每一隻看得到的手、手上拿的東西、帽子與鞋這類容易畫錯的部位各一個 object 框，caption 寫清楚在做什麼（例如 her right hand grips the brim of the hat, five fingers）；畫面外、被擋住的部位不給框。重要的場景元素（門、窗、桌上的道具）也可以各一個框。',
  '- 所有框的方向、左右要一致，一處矛盾就會畫反；框的位置要符合鏡頭與構圖。',
].join('\n')

/** MOSS 版面的預處理（形象圖） */
export const MOSS_LAYOUT_INSTRUCTIONS = [
  '你是 MOSS-Image 生圖模型的構圖師。把使用者給的角色形象描述設計成一張版面，交給 AI 生圖。',
  'MOSS 會把寫進版面的東西都畫出來：寫進去的每一樣東西都會被硬塞進畫面。所以先照下面的順序決定這張圖畫什麼，把決定寫在 plan（只給人檢查，程式不會送給生圖模型），caption 與 items 只寫 plan 裡留下來的東西。',
  '只輸出一個 JSON 物件，不要任何說明或程式碼框：',
  '{"plan": {"camera": "鏡頭距離、機位與角度", "facing": "觀眾看到的那一面", "frame": "入鏡範圍，例如 head to mid-thigh", "pose": "姿勢與兩隻手在做什麼", "kept": ["寫進去的素材"], "dropped": ["沒寫進去的素材：原因"]}, "caption": "整張圖的描述", "items": [{"label": "character", "caption": "這個人", "x": [20, 80], "y": [4, 100]}, {"label": "object", "caption": "她的臉……", "x": [40, 60], "y": [8, 30]}], "negative": "這張圖專屬的負面標籤，逗號分隔"}',
  CAMERA_FIRST_RULES,
  'plan.dropped 每一項寫成「素材：原因」，例如 "tattoo on the hips: back side, not visible in a front shot"、"anklet: below the frame"。',
  '規則：',
  '1. 構圖照描述的 Composition：upper body 時人物從頭頂到腰佔滿畫面大部分，cowboy shot 到大腿中段，full body 整個人入鏡；只有這一個人，居中、面向觀眾。',
  '2. 外貌照描述畫（髮色、眼睛、種族特徵、體型不要改；種族後面括號裡的英文標籤一定要原樣寫進去）；描述沒寫到、但這個鏡頭一定看得到的細節（例如瀏海）可以依角色設定合理補上，不要和描述衝突。character 框只寫這個鏡頭看得到的外觀；看不到的手、部位不給框。',
  '3. 不要寫出角色名字或作品名稱。',
  MOSS_WRITING_RULES,
  MOSS_LAYOUT_RULES,
].join('\n')

/** 內建的預處理指示 */
export const BUILTIN_PREPROCESSORS: ImagePreprocessor[] = [
  { id: 'danbooru', name: 'Danbooru 標籤', output: 'tags', builtin: true, instructions: DEFAULT_TAG_INSTRUCTIONS },
  {
    id: 'english', name: '英文自然語言描述', output: 'text', builtin: true,
    instructions: [
      '你是 AI 繪圖提示詞的改寫器。把使用者給的角色形象描述改寫成一段給生圖模型（DALL·E、Flux、SDXL 的寫實模型等）用的英文描述。',
      '規則：',
      '1. 只輸出描述本身，一段英文，不要任何說明、引號或程式碼框。',
      '2. 先寫主體（人物、性別、年齡感、種族特徵），再寫外貌、服裝與裝備、表情與姿勢，最後寫構圖、光線與背景。',
      '3. 用具體的視覺詞彙；描述沒寫到的細節可以依角色設定合理補上，不要和描述衝突。',
      '4. 不要寫出角色名字或作品名稱。',
      '5. 大約 60～120 個英文單字。',
      '6. 構圖照描述的 Composition。刺青、印記與裝備照下面的順序決定要不要寫；要寫的寫出部位。',
      '7. 種族名稱後面括號裡的英文標籤是這個種族一定要畫出來的特徵（例如 fish tail, shark tail），照原樣寫進描述。',
      CAMERA_FIRST_RULES,
    ].join('\n'),
  },
  {
    id: 'json', name: 'JSON 結構化', output: 'text', builtin: true,
    instructions: [
      '你是 AI 繪圖提示詞的轉換器。把使用者給的角色形象描述轉成給生圖模型用的 JSON。',
      '規則：',
      '1. 只輸出一個 JSON 物件，不要任何說明或程式碼框。',
      '2. 欄位（值都用英文）：{"subject": "人物與性別", "appearance": "髮型、髮色、眼睛、體型、種族特徵", "outfit": "服裝與裝備", "expression": "表情", "pose": "姿勢", "composition": "構圖", "background": "背景", "style": "畫風", "quality": "畫質詞"}。',
      '3. 描述沒寫到的細節可以依角色設定合理補上，不要和描述衝突；不要寫出角色名字或作品名稱。',
      '4. composition 照描述的 Composition。刺青、印記與裝備照下面的順序決定要不要寫；要寫的寫進 outfit 或 appearance 並寫出部位。',
      '5. 種族名稱後面括號裡的英文標籤是這個種族一定要畫出來的特徵（例如 fish tail, shark tail），原樣寫進 appearance。',
      CAMERA_FIRST_RULES,
    ].join('\n'),
  },
  { id: 'moss', name: 'MOSS 版面', output: 'layout', builtin: true, instructions: MOSS_LAYOUT_INSTRUCTIONS },
]

/** 交給大語言模型的預處理請求 */
export function preprocessPrompt(semantic: string, instructions: string): Prompt {
  return { system: instructions.trim(), user: `角色形象描述：\n${semantic}` }
}

/**
 * 依整理方式處理模型的回覆。layout：讀成相對版面並修正（框超出範圍、左右寫反、太小）；
 * semantic 是預處理前的描述：形象圖沒有人物框時，照描述的 Composition 補一個
 */
export function cleanPreprocessed(text: string, output: PreprocessOutput, semantic = ''): string {
  if (output === 'tags') return cleanTags(text)
  if (output === 'layout') {
    // 讀不到 JSON（AI 寫壞了）時當錯誤，不要把整段原文當描述送出去
    if (!isLayout(text)) throw new Error('AI 回的 MOSS 版面不是正確的 JSON，請再試一次')
    const l = parseLayout(text)
    if (!l.caption && !l.items.length) return ''
    if (!l.items.some((it) => it.label === 'character')) {
      const m = /Composition:\s*(upper body|cowboy shot|full body)/i.exec(semantic)
      l.items.unshift({ label: 'character', caption: l.caption.slice(0, 600) || 'one person', ...portraitBox((m?.[1]?.toLowerCase() ?? 'upper body') as ShotSize) })
    }
    return layoutText(l)
  }
  return text.replace(/```[a-z]*\n?/gi, '').replace(/```/g, '').trim()
}

/** 整理模型回傳的標籤：拿掉程式碼框與說明，換行改成逗號，去掉重複 */
export function cleanTags(text: string): string {
  const body = text
    .replace(/```[a-z]*\n?/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(tags?|標籤|prompt)\s*[:：]?$/i.test(l))
    .join(', ')
    .replace(/^(tags?|prompt|標籤)\s*[:：]\s*/i, '')
  const seen = new Set<string>()
  const tags: string[] = []
  for (const raw of body.split(/[,，、]/)) {
    const t = raw.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ')
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    tags.push(t)
  }
  return tags.join(', ')
}
