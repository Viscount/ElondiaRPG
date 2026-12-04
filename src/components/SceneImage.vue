<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { usePortraits } from '@/stores/portraits'
import { SCENE_TWEAKS, useScenes } from '@/stores/scenes'
import { queueText, useImageQueue } from '@/stores/imageQueue'
import GameIcon from './ui/GameIcon.vue'

// 一張日誌插圖：插在正文的段落之間（分段插圖），或放在正文最後（以前的整則插圖、正文改過對不上的）。
// 可以放大、重畫這一張（分鏡照舊、換一個種子）、✨ 微調（以這張為底重畫）、翻看各版、進階（改提示詞、以圖生圖、遮罩）、刪除。
// stale：正文重寫過，這張是舊的經過畫的。見 docs/PORTRAITS.md 第 7.1 節
const PortraitStudio = defineAsyncComponent(() => import('./PortraitStudio.vue'))
const props = defineProps<{ imageKey: string; stale?: boolean }>()
const game = useGame()
const scenes = useScenes()
const url = computed(() => scenes.urls[props.imageKey])
const job = computed(() => scenes.jobs[props.imageKey])
const plan = computed(() => scenes.plans[props.imageKey])
/** 這則日誌正在整理分鏡或畫插圖：先不能重畫或刪除單張（整則的工作會換掉這些圖） */
const logBusy = computed(() => {
  const j = scenes.jobs[props.imageKey.split('#')[0]!]
  return !!j && j.stage !== 'error'
})
const zoom = ref(false)
const queue = useImageQueue()
const ahead = computed(() => queue.ahead(props.imageKey))
const image = useImageSettings()
const portraits = usePortraits()

// ---- 各版：‹ 2 / 5 › 換日誌裡顯示的那張 ----
/** 讀出各版，也記下目前是哪一版（portraits.records） */
async function loadAll(k: string) {
  await portraits.load(k).catch(() => undefined)
  await portraits.loadVersions(k, false).catch(() => undefined)
}
onMounted(() => void loadAll(props.imageKey))
watch(() => props.imageKey, (k) => void loadAll(k))
// 重畫、微調之後各版會多一張
watch(url, () => void portraits.loadVersions(props.imageKey, false).catch(() => undefined))
const versions = computed(() => portraits.versions[props.imageKey] ?? [])
const index = computed(() => {
  const t = portraits.records[props.imageKey]?.time
  const i = versions.value.findIndex((v) => v.time === t)
  return i >= 0 ? i : versions.value.length - 1
})
async function step(d: number) {
  const v = versions.value[index.value + d]
  if (!v) return
  try {
    await portraits.useVersion(props.imageKey, v.vkey)
    await scenes.refresh(props.imageKey)
  } catch (e) {
    game.error = e instanceof Error ? e.message : String(e)
  }
}

// ---- 微調 ----
const tweakOpen = ref(false)
const tweakPick = ref('variation')
const tweakText = ref('')
async function tweak() {
  if (!game.state) return
  scenes.clearError(props.imageKey)
  await scenes.tweak(game.state, props.imageKey, tweakPick.value, tweakText.value)
  if (!scenes.jobs[props.imageKey]) {
    tweakOpen.value = false
    tweakText.value = ''
  }
}
const studio = ref(false)

function redraw() {
  if (!game.state) return
  scenes.clearError(props.imageKey)
  void scenes.redraw(game.state, props.imageKey)
}
function remove() {
  if (confirm('刪除這張插圖？')) void scenes.remove(props.imageKey)
}
const RATING = { general: '一般', suggestive: '暗示', explicit: '成人' }
</script>

<template>
  <div v-if="url" class="scene">
    <p v-if="stale" class="small muted stale"><GameIcon name="warning" :size="13" /> 這張是舊的經過畫的（正文重寫過，對不上原本的段落）</p>
    <button class="pic" :class="{ dim: job && job.stage !== 'error' }" title="點一下放大" @click="zoom = true"><img :src="url" alt="日誌插圖" /></button>
    <div v-if="job && job.stage !== 'error'" class="small muted row">
      <GameIcon name="hourglass" :size="13" /> {{ ahead !== undefined ? queueText(ahead) : '重畫這張中…' }}
      <button class="small" @click="scenes.cancel(imageKey)">取消</button>
    </div>
    <p v-else-if="job?.stage === 'error'" class="small err row">
      <GameIcon name="warning" :size="13" /> {{ job.error }}
      <button class="small ghost" @click="scenes.clearError(imageKey)">知道了</button>
    </p>
    <div v-if="!job || job.stage === 'error'" class="row small scene-actions">
      <span v-if="plan" class="muted">{{ plan.characters.map((c) => c.name).join('、') || '沒有角色' }}・{{ RATING[plan.rating] }}</span>
      <span class="grow" />
      <span v-if="versions.length > 1" class="nav" title="畫過的各版：換成日誌裡顯示的那張">
        <button class="ghost small" :disabled="index <= 0 || logBusy" aria-label="上一版" @click="step(-1)"><GameIcon name="right" :size="12" class="flip" /></button>
        {{ index + 1 }} / {{ versions.length }}
        <button class="ghost small" :disabled="index >= versions.length - 1 || logBusy" aria-label="下一版" @click="step(1)"><GameIcon name="right" :size="12" /></button>
      </span>
      <button class="small ghost" :disabled="logBusy" :title="logBusy ? '這則日誌的插圖正在生成，完成後才能重畫' : '分鏡照舊，換一個種子重畫這一張'" @click="redraw"><GameIcon name="refresh" :size="13" /> 重畫這張</button>
      <button class="small ghost" :class="{ on: tweakOpen }" :disabled="logBusy" title="以這張為底重畫：小幅變化、修正崩壞，或寫一句想改什麼" @click="tweakOpen = !tweakOpen"><GameIcon name="wand" :size="13" /> 微調</button>
      <button class="small ghost" :disabled="logBusy" title="進階：改送出的提示詞重送、以圖生圖的強度、塗遮罩局部重繪、挑選畫過的各版" @click="studio = true"><GameIcon name="sliders" :size="13" /> 進階</button>
      <button class="small ghost" :disabled="logBusy" :title="logBusy ? '這則日誌的插圖正在生成，完成後才能刪除' : '刪除這張插圖'" aria-label="刪除插圖" @click="remove"><GameIcon name="trash" :size="13" /></button>
    </div>
    <div v-if="tweakOpen && (!job || job.stage === 'error') && !logBusy" class="tweak">
      <div class="row">
        <button v-for="(t, k) in SCENE_TWEAKS" :key="k" class="small chip" :class="{ on: tweakPick === k && !tweakText.trim() }" @click="tweakPick = String(k); tweakText = ''">{{ t.label }}</button>
      </div>
      <input v-model="tweakText" class="small" placeholder="或寫一句想改什麼（英文最好，例如 rain, night, she is smiling）" @keyup.enter="tweak" />
      <div class="row">
        <button class="small primary" :disabled="!image.ready(image.sceneService(plan?.rating === 'explicit'))" @click="tweak"><GameIcon name="wand" :size="13" /> 微調這張</button>
        <span class="small muted">以這張為底重畫，構圖不變；不滿意可以翻回上一版</span>
      </div>
    </div>
    <div v-if="zoom" class="zoom" @click="zoom = false"><img :src="url" alt="日誌插圖" /></div>
    <PortraitStudio v-if="studio" :scene-key="imageKey" name="日誌插圖" @close="studio = false" />
  </div>
</template>

<style scoped>
.scene { display: grid; gap: 4px; margin: 8px 0 10px; }
.pic { padding: 0; border: 1px solid var(--gold-lo); border-radius: 3px; overflow: hidden; cursor: zoom-in; background: #0006; max-width: 640px; }
.pic.dim { opacity: 0.6; }
.pic img { display: block; width: 100%; height: auto; }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.grow { flex: 1; }
.scene-actions { max-width: 640px; }
.stale { margin: 0; display: flex; gap: 4px; align-items: center; }
.err { color: var(--danger); margin: 0; }
.nav { display: inline-flex; align-items: center; gap: 2px; color: var(--muted); }
.nav button { padding: 0 4px; }
.flip { transform: scaleX(-1); }
button.on { border-color: var(--accent); color: var(--accent); }
.tweak { display: grid; gap: 6px; padding: 8px; border: 1px dashed var(--border); border-radius: var(--radius); max-width: 640px; }
.tweak input { width: 100%; }
.chip.on { background: var(--primary-bg); color: var(--primary-text); border-color: var(--primary-border); }
.zoom { position: fixed; inset: 0; z-index: 1000; background: #000c; display: flex; align-items: center; justify-content: center; cursor: zoom-out; }
.zoom img { max-width: 94vw; max-height: 94vh; border-radius: var(--radius); }
</style>
