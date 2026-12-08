<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { abilities } from '@/engine/data'
import { hideableAbilities } from '@/engine/grantedAbilities'
import type { Character } from '@/engine/types'
import { useContent } from '@/stores/content'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { BUILTIN_PORTRAIT_ID as BUILTIN_ID, PORTRAIT_NAME_LIMIT, PORTRAIT_PURPOSES, type LibraryPortrait, type PortraitLibrary, type PortraitPurpose } from '@/stores/portraitLibrary'
import { builtinPortrait, portraitIdOf, portraitKey, TWEAKS, usePortraits, type PortraitVersion } from '@/stores/portraits'
import AppDialog from '../AppDialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import { TYPE_NAME } from './memberInfo'

const PortraitStudio = defineAsyncComponent(() => import('../PortraitStudio.vue'))
const props = defineProps<{ member: Character }>()
const game = useGame()
const content = useContent()
const image = useImageSettings()
const portraits = usePortraits()
// 角色詳情依存檔與角色 ID 重新掛載此頁面。
const key = portraitKey(game.state!, props.member.id)
const builtin = computed(() => builtinPortrait(props.member.id))
const view = ref<'library' | 'history'>('library')
const library = shallowRef<PortraitLibrary>()
const urls = shallowRef(new Map<string, string>())
const selectedId = ref<string>()
const rename = ref<{ id: string; text: string }>()
const nameInput = useTemplateRef<HTMLInputElement[]>('nameInput')
const uploadInput = ref<HTMLInputElement | null>(null)
const loading = ref(true)
const submitting = ref(false)
const error = ref('')
const preview = ref<{ src: string; title: string }>()
const studio = ref<{ source?: { blob: Blob; prompt?: string } }>()
let read = 0
let disposed = false

const job = computed(() => portraits.jobs[key])
const generating = computed(() => !!job.value && job.value.stage !== 'error')
const busy = computed(() => loading.value || submitting.value || generating.value)
const mainId = computed(() => library.value?.mainId ?? (builtin.value ? BUILTIN_ID : undefined))
const versions = computed(() => [...(portraits.versions[key] ?? [])].reverse())
const libraryImages = computed(() => library.value?.images ?? [])
const DEFAULT_NAME = { generate: '生成立繪', tweak: '微調立繪', studio: '生成立繪', upload: '上傳立繪' }
const portraitNames = computed(() => {
  // 同一張圖在兩個頁籤共用名稱，收錄與切換主要形象也不會改變排序。
  const images = new Map([...versions.value, ...libraryImages.value].map((art) => [portraitIdOf(art), art]))
  const ordered = [...images].sort(([idA, a], [idB, b]) => a.time - b.time || idA.localeCompare(idB))
  return new Map(ordered.map(([id, art], index) => {
    const label = art.note?.trim() || (art.from && DEFAULT_NAME[art.from]) || '角色立繪'
    return [id, savedName(id) ?? `${label} ${index + 1}`]
  }))
})
const entries = computed(() => {
  const result = libraryImages.value.map((art) => ({ id: art.portraitId, name: portraitName(art), src: urls.value.get(art.portraitId), art }))
  return (builtin.value ? [...result, { id: BUILTIN_ID, name: savedName(BUILTIN_ID) ?? '內建形象', src: builtin.value, art: undefined }] : result)
    .sort((a, b) => Number(b.id === mainId.value) - Number(a.id === mainId.value))
})
const selected = computed(() => entries.value.find((entry) => entry.id === selectedId.value))
function savedName(id: string) {
  const names = library.value?.names
  return names && Object.hasOwn(names, id) ? names[id] : undefined
}

function portraitName(art: LibraryPortrait | PortraitVersion) {
  return portraitNames.value.get(portraitIdOf(art))!
}
const portraitDate = (time: number) => new Date(time).toLocaleString()

function clearUrls() {
  for (const url of urls.value.values()) URL.revokeObjectURL(url)
  urls.value = new Map()
}

async function refresh(prefer = selectedId.value) {
  const token = ++read
  try {
    const [data] = await Promise.all([
      portraits.loadLibrary(key),
      portraits.load(key),
      portraits.loadVersions(key),
    ])
    const cached = urls.value
    const assets = await Promise.all(data.images.map(async ({ portraitId }) => ({
      id: portraitId,
      blob: cached.has(portraitId) ? undefined : await portraits.libraryPortraitBlob(key, portraitId),
    })))
    if (token !== read || disposed) return
    const next = new Map<string, string>()
    for (const { id, blob } of assets) {
      const url = cached.get(id) ?? (blob && URL.createObjectURL(blob))
      if (url) next.set(id, url)
    }
    for (const [id, url] of cached) if (!next.has(id)) URL.revokeObjectURL(url)
    urls.value = next
    library.value = data
    selectedId.value = entries.value.find(({ id }) => id === prefer)?.id ?? entries.value[0]?.id
  } catch (cause) {
    if (token === read && !disposed) error.value = errorText(cause)
  } finally {
    if (token === read && !disposed) loading.value = false
  }
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

onMounted(() => void refresh())
watch(() => portraits.imported, () => {
  clearUrls()
  void refresh()
})
onBeforeUnmount(() => {
  disposed = true
  clearUrls()
})

async function submit(action: () => Promise<string | void>) {
  if (busy.value) return
  submitting.value = true
  error.value = ''
  try {
    const focus = await action()
    if (disposed) return
    if (focus) view.value = 'library'
    await refresh(focus ?? selectedId.value)
  } catch (cause) {
    if (!disposed) error.value = errorText(cause)
  } finally {
    submitting.value = false
  }
}

watch([view, selectedId], ([mode, id]) => {
  if (mode !== 'library' || rename.value?.id !== id) rename.value = undefined
})

async function startRename(id: string, name: string) {
  if (busy.value) return
  selectedId.value = id
  rename.value = { id, text: name }
  await nextTick()
  nameInput.value?.[0]?.focus()
  nameInput.value?.[0]?.select()
}

function cancelRename() {
  if (!busy.value) rename.value = undefined
}

function saveName() {
  const draft = rename.value
  const name = draft?.text.trim()
  if (!draft || !name) return
  void submit(async () => {
    await portraits.renamePortrait(key, draft.id, name)
    if (rename.value === draft) rename.value = undefined
  })
}

function generate() {
  const state = game.state!
  const id = props.member.id
  void submit(async () => {
    const version = await portraits.generate(state, id, { makeCurrent: false })
    if (version) return portraits.collectPortrait(key, version)
  })
}

function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void submit(() => portraits.addLibraryPortrait(key, { blob: file, from: 'upload', time: Date.now() }))
}

function collect(version: PortraitVersion) {
  void submit(() => portraits.collectPortrait(key, version.vkey))
}

function collected(id: string) {
  studio.value = undefined
  view.value = 'library'
  void refresh(id)
}

async function closeStudio() {
  studio.value = undefined
  await refresh()
}

function editSelected() {
  const entry = selected.value
  if (!entry?.src) return
  void submit(async () => {
    const blob = await portraits.libraryPortraitBlob(key, entry.id)
    if (!blob?.type.startsWith('image/')) throw new Error('讀不到這張底圖')
    if (!disposed) studio.value = { source: { blob, prompt: entry.art?.prompt } }
  })
}

const tweakPreset = ref('variation')
const tweakText = ref('')
watch(selectedId, () => { tweakPreset.value = 'variation'; tweakText.value = '' })
function tweakSelected() {
  const id = selectedId.value
  if (!id) return
  void submit(async () => {
    const version = await portraits.tweak(game.state!, props.member.id, tweakPreset.value, tweakText.value, {
      makeCurrent: false,
      source: id === BUILTIN_ID ? 'builtin' : { portraitId: id },
    })
    if (version) return portraits.collectPortrait(key, version)
  })
}

function assigned(purpose: PortraitPurpose) {
  return purpose === 'main' ? mainId.value : library.value?.bindings.purposes[purpose]
}

function assignedPurposes(id: string) {
  return PORTRAIT_PURPOSES.filter((purpose) => assigned(purpose.id) === id)
}

function assignPurpose(purpose: PortraitPurpose) {
  const id = selectedId.value
  if (!id) return
  const target = assigned(purpose) === id ? null : id
  void submit(async () => {
    // 換主圖前先保留現有的自訂形象，之後可以直接在立繪庫選回來。
    if (purpose === 'main' && library.value?.mainId !== undefined) await portraits.collectPortrait(key)
    await portraits.setPortraitPurpose(key, purpose, target)
  })
}

function removeSelected() {
  const entry = selected.value
  if (!entry?.art || entry.id === mainId.value) return
  if (confirm('刪除這張立繪及其用途與技能綁定？')) {
    void submit(() => portraits.removeLibraryPortrait(key, entry.id))
  }
}

function removeVersion(version: PortraitVersion) {
  if (confirm('刪除這筆生成歷史？')) void submit(() => portraits.removeVersion(key, version.vkey))
}

const skillBindings = computed(() => library.value?.bindings.skills ?? {})
const chosenSkills = computed(() => Object.entries(skillBindings.value)
  .filter(([, id]) => id === selectedId.value).map(([skill]) => skill))
const skillDraft = ref<string[]>([])
const query = ref('')
watch([selectedId, () => JSON.stringify(chosenSkills.value)], () => {
  skillDraft.value = [...chosenSkills.value]
})
watch(selectedId, () => { query.value = '' })
const skillsChanged = computed(() => skillDraft.value.length !== chosenSkills.value.length
  || skillDraft.value.some((id) => !chosenSkills.value.includes(id)))

const shownSkills = computed(() => {
  void content.version
  const available = hideableAbilities(props.member)
  const ids = new Set([...available, ...chosenSkills.value])
  const search = query.value.trim().toLocaleLowerCase()
  return [...ids].map((id) => {
    const def = Object.hasOwn(abilities, id) ? abilities[id] : undefined
    return { id, name: def?.name ?? id, type: def && TYPE_NAME[def.type], available: available.has(id), image: skillBindings.value[id] }
  }).filter((skill) => !search || `${skill.name} ${skill.id}`.toLocaleLowerCase().includes(search))
})

function saveSkills() {
  const id = selectedId.value
  if (id && skillsChanged.value) {
    const skills = [...skillDraft.value]
    void submit(() => portraits.setPortraitSkills(key, id, skills))
  }
}
</script>

<template>
  <section class="portrait-manager" aria-label="立繪管理">
    <header class="manager-bar">
      <nav class="manager-tabs" aria-label="立繪來源">
        <button type="button" class="small ghost" :aria-pressed="view === 'library'" @click="view = 'library'">立繪庫</button>
        <button type="button" class="small ghost" :aria-pressed="view === 'history'" @click="view = 'history'">生成歷史</button>
      </nav>
      <div class="row tools">
        <button type="button" class="small" :disabled="busy || !image.ready()" :title="image.ready() ? undefined : '請先設定插圖生成服務'" @click="generate"><GameIcon name="sparkles" :size="15" />快速生成</button>
        <button type="button" class="small" :disabled="loading || submitting" @click="studio = {}"><GameIcon name="sliders" :size="15" />立繪工作台</button>
        <button type="button" class="small primary" :disabled="busy" @click="uploadInput?.click()"><GameIcon name="upload" :size="15" />上傳立繪</button>
        <input ref="uploadInput" type="file" accept="image/*" aria-label="上傳立繪檔案" hidden @change="upload" />
      </div>
    </header>
    <div v-if="generating" class="row small" role="status">
      <span>{{ job?.stage === 'tags' ? '整理角色描述中…' : '生成立繪中…' }}</span>
      <button type="button" class="small" @click="portraits.cancel(key)">取消</button>
    </div>
    <p v-if="error || job?.error" class="small problem" role="alert">{{ error || job?.error }}</p>
    <p v-if="loading" class="muted small" role="status">讀取立繪中…</p>

    <div v-else-if="view === 'library'" class="workspace">
      <div v-if="entries.length" class="portrait-grid" role="group" aria-label="立繪庫">
        <article v-for="entry in entries" :key="entry.id" class="art-card" :class="{ 'is-selected': entry.id === selectedId }" :data-portrait-id="entry.id" @click="selectedId = entry.id">
          <button type="button" class="art-thumb" :aria-label="`選取${entry.name}`" :aria-pressed="entry.id === selectedId">
            <img v-if="entry.src" :src="entry.src" alt="" loading="lazy" /><GameIcon v-else name="image" :size="27" />
          </button>
          <div class="card-info">
            <form v-if="rename?.id === entry.id" class="rename-form" @submit.prevent="saveName" @keydown.esc.stop.prevent="cancelRename">
              <input ref="nameInput" v-model="rename.text" type="text" :maxlength="PORTRAIT_NAME_LIMIT" :disabled="busy" aria-label="立繪名稱" />
              <div class="row">
                <button type="submit" class="small primary" :disabled="busy || !rename.text.trim()">儲存</button>
                <button type="button" class="small ghost" :disabled="busy" @click="cancelRename">取消</button>
              </div>
            </form>
            <button v-else type="button" class="card-name ghost" title="點選修改立繪名稱" :disabled="busy" @click="startRename(entry.id, entry.name)">
              <span>{{ entry.name }}</span><GameIcon name="edit" :size="12" />
            </button>
            <span v-if="entry.art" class="small muted">{{ portraitDate(entry.art.time) }}</span>
            <span class="purpose-tags">
              <span v-if="entry.id === BUILTIN_ID" class="tag" title="系統內建立繪，無法刪除">內建原版</span>
              <span v-for="purpose in assignedPurposes(entry.id)" :key="purpose.id" class="tag" :class="{ main: purpose.id === 'main' }">{{ purpose.label }}</span>
              <span v-if="Object.values(skillBindings).includes(entry.id)" class="tag skill-tag">技能專屬</span>
            </span>
          </div>
        </article>
      </div>
      <div v-else class="empty">
        <GameIcon name="image" :size="30" />
        <p>還沒有立繪</p>
        <p class="small muted">上傳圖片、開始生成，或從生成歷史收錄一張。</p>
      </div>

      <aside v-if="selected" class="portrait-editor" aria-label="立繪用途與技能">
        <div class="editor-head">
          <button v-if="selected.src" type="button" class="preview-thumb" aria-label="放大立繪" @click="preview = { src: selected.src, title: selected.name }"><img :src="selected.src" alt="" /></button>
          <div class="editor-title">
            <h3>{{ selected.name }}</h3>
            <div class="row small tools">
              <button v-if="selected.src" type="button" class="small" :disabled="busy" @click="editSelected"><GameIcon name="wand" :size="14" />以此圖重繪</button>
              <button v-if="selected.art" type="button" class="small danger" :disabled="busy || selected.id === mainId" :title="selected.id === mainId ? '請先切換主要形象' : undefined" @click="removeSelected">刪除立繪</button>
            </div>
          </div>
        </div>
        <details v-if="selected.src" class="editor-block tweak">
          <summary>快速微調</summary>
          <form class="tweak-form" @submit.prevent="tweakSelected">
            <label>預設
              <select v-model="tweakPreset">
                <option v-for="(preset, id) in TWEAKS" :key="id" :value="id">{{ preset.label }}</option>
              </select>
            </label>
            <label>描述想改的地方<input v-model="tweakText" placeholder="例如換成披著斗篷" /></label>
            <button type="submit" class="small" :disabled="busy || !image.ready()">生成微調版</button>
          </form>
        </details>
        <div class="editor-block">
          <h4>立繪用途</h4>
          <div class="row purposes" role="group" aria-label="立繪用途">
            <button
              v-for="purpose in PORTRAIT_PURPOSES" :key="purpose.id"
              type="button" class="small" :aria-pressed="assigned(purpose.id) === selected.id"
              :title="assigned(purpose.id) && assigned(purpose.id) !== selected.id ? '點選會改用這張立繪' : undefined"
              :disabled="busy || (purpose.id === 'main' && selected.id === BUILTIN_ID && mainId === BUILTIN_ID)" @click="assignPurpose(purpose.id)"
            >{{ purpose.label }}</button>
          </div>
        </div>
        <div class="editor-block">
          <div class="binding-head">
            <h4>技能專屬立繪</h4>
            <button type="button" class="small primary" :disabled="busy || !skillsChanged" @click="saveSkills">儲存綁定</button>
          </div>
          <input v-model="query" type="search" aria-label="搜尋技能" placeholder="搜尋技能" />
          <div v-if="shownSkills.length" class="skill-options" role="group" aria-label="可綁定的技能">
            <label v-for="skill in shownSkills" :key="skill.id" class="skill-option">
              <input v-model="skillDraft" type="checkbox" :value="skill.id" :disabled="busy" />
              <span>{{ skill.name }}</span>
              <small v-if="!skill.available" class="muted">目前未持有</small>
              <small v-else-if="skill.image && skill.image !== selected.id" class="muted">已綁定其他立繪</small>
              <small v-else class="muted">{{ skill.type }}</small>
            </label>
          </div>
          <p v-else class="small muted">{{ query ? '找不到符合搜尋的技能。' : '目前沒有可綁定的技能。' }}</p>
        </div>
      </aside>
    </div>

    <div v-else-if="versions.length" class="portrait-grid history" aria-label="生成歷史">
      <article v-for="version in versions" :key="version.vkey" class="art-card">
        <button v-if="portraits.versionUrls[version.vkey]" type="button" class="art-thumb" :aria-label="`查看${portraitName(version)}`" @click="preview = { src: portraits.versionUrls[version.vkey]!, title: portraitName(version) }">
          <img :src="portraits.versionUrls[version.vkey]" alt="" loading="lazy" />
        </button>
        <div class="card-info">
          <b>{{ portraitName(version) }}</b>
          <span class="small muted">{{ portraitDate(version.time) }}</span>
          <div class="row">
            <button type="button" class="small" :disabled="busy" @click="collect(version)">收錄到立繪庫</button>
            <button type="button" class="small ghost" :disabled="busy || version.time === portraits.records[key]?.time" aria-label="刪除這筆生成歷史" @click="removeVersion(version)"><GameIcon name="trash" :size="14" /></button>
          </div>
        </div>
      </article>
    </div>
    <div v-else class="empty">
      <GameIcon name="image" :size="30" />
      <p>還沒有生成歷史</p>
    </div>

    <AppDialog v-if="preview" :open="true" :title="preview.title" icon="image" width="760px" @close="preview = undefined">
      <img class="large-preview" :src="preview.src" :alt="preview.title" />
    </AppDialog>
    <PortraitStudio v-if="studio" :id="member.id" :name="member.name" :source="studio.source" collectable @collected="collected" @close="closeStudio" />
  </section>
</template>

<style scoped>
.portrait-manager { display: grid; gap: 14px; min-width: 0; }
.manager-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; border-bottom: 1px solid var(--border); padding-bottom: 9px; }
.manager-tabs, .tools { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.tools button { display: inline-flex; align-items: center; gap: 5px; }
.manager-tabs button[aria-pressed='true'] { color: var(--title); border-color: var(--accent); background: var(--panel-2); }
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) minmax(285px, .65fr); gap: 16px; align-items: start; }
.portrait-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(132px, 100%), 1fr)); gap: 9px; align-items: start; }
.history { grid-template-columns: repeat(auto-fill, minmax(min(180px, 100%), 1fr)); }
.art-card { min-width: 0; display: grid; padding: 0; gap: 0; overflow: hidden; border-radius: 5px; border: 1px solid var(--border); background: var(--panel-2); text-align: left; }
.art-card.is-selected { border-color: var(--accent); outline: 1px solid var(--accent); }
.art-thumb { display: grid; width: 100%; aspect-ratio: 2 / 3; place-items: center; padding: 0; border: 0; border-radius: 0; overflow: hidden; background: #3c2d20; color: #e9d6aa; }
.art-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center 25%; }
.card-info { display: grid; min-width: 0; gap: 2px; padding: 6px 8px 7px; overflow-wrap: anywhere; }
.card-name.ghost { display: flex; align-items: baseline; gap: 4px; min-width: 0; padding: 0; border: 0; color: var(--title); font-weight: 700; text-align: left; white-space: normal; }
.card-name span { min-width: 0; }
.card-name :deep(.game-icon) { flex: none; color: var(--muted); }
.rename-form { display: grid; gap: 4px; }
.rename-form input { box-sizing: border-box; width: 100%; min-width: 0; }
.purpose-tags { display: flex; gap: 3px; flex-wrap: wrap; }
.purpose-tags:empty { display: none; }
.purpose-tags .tag { margin: 0; }
.purpose-tags .main { color: var(--title); border-color: var(--accent); }
.skill-tag { color: var(--accent-2); }
.portrait-editor { display: grid; min-width: 0; gap: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 5px; background: var(--panel); }
.editor-head { display: flex; align-items: center; gap: 10px; }
.editor-title { min-width: 0; overflow-wrap: anywhere; }
.editor-head h3 { margin: 0 0 5px; }
.preview-thumb { flex: none; width: 60px; aspect-ratio: 2 / 3; padding: 0; overflow: hidden; cursor: zoom-in; }
.preview-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center 25%; }
.editor-block { display: grid; gap: 7px; min-width: 0; padding-top: 9px; border-top: 1px solid var(--border); }
.editor-block h4 { margin: 0; }
.tweak-form { display: grid; gap: 6px; padding-top: 6px; }
.tweak-form label { display: grid; gap: 3px; }
.tweak-form button { justify-self: start; }
.purposes { gap: 5px; }
.purposes button[aria-pressed='true'] { border-color: var(--primary-border); color: var(--primary-text); background: var(--primary-bg); }
.binding-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 5px; }
.skill-options { display: grid; max-height: 206px; overflow-y: auto; border: 1px solid var(--border); border-radius: 3px; }
.skill-option { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 6px; padding: 5px 7px; }
.skill-option + .skill-option { border-top: 1px solid var(--border); }
.skill-option input { margin: 0; }
.skill-option span { overflow-wrap: anywhere; }
.empty { display: grid; justify-items: center; align-content: center; gap: 5px; min-height: 160px; padding: 14px; border: 1px dashed var(--border); border-radius: 5px; color: var(--muted); text-align: center; }
.empty p, .problem, .editor-block p { margin: 0; }
.problem { color: var(--danger); }
.large-preview { display: block; max-width: 100%; max-height: 74vh; margin: auto; object-fit: contain; }
@media (max-width: 720px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .portrait-grid { grid-template-columns: repeat(auto-fill, minmax(min(104px, 100%), 1fr)); }
  .history { grid-template-columns: repeat(auto-fill, minmax(min(140px, 100%), 1fr)); }
}
</style>
