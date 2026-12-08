<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { builtinMonsterIcon } from '@/engine/builtinIcons'
import type { Combatant } from '@/engine/combat'
import { enemies } from '@/engine/data'
import { useContent } from '@/stores/content'
import { useGame } from '@/stores/game'
import { builtinPortrait, portraitKey, usePortraits } from '@/stores/portraits'
import ContentIcon from '../icons/ContentIcon.vue'
import GameIcon from '../ui/GameIcon.vue'
import { combatPortraitPersonId } from './presentation'

const props = defineProps<{ fighter: Combatant; full?: boolean; illustration?: string }>()
const game = useGame()
const content = useContent()
const portraits = usePortraits()
const personId = computed(() => combatPortraitPersonId(props.fighter))
const key = computed(() => game.state && personId.value ? portraitKey(game.state, personId.value) : undefined)
watch(key, (id) => { if (id) void portraits.load(id) }, { immediate: true })

const failed = ref(new Set<string>())
const rosterArt = computed(() => {
  void content.version
  if (key.value && portraits.urls[key.value]) return portraits.urls[key.value]
  if (personId.value) return builtinPortrait(personId.value)
  const id = props.fighter.defId
  return id ? enemies[id]?.icon || builtinMonsterIcon(id) : undefined
})
const art = computed(() => [props.illustration, rosterArt.value].find((url) => url && !failed.value.has(url)))
function imageFailed() {
  if (art.value) failed.value.add(art.value)
}
</script>

<template>
  <span class="combat-portrait" :class="{ full }" aria-hidden="true">
    <img v-if="art" :src="art" alt="" draggable="false" @error="imageFailed" />
    <span v-else class="portrait-fallback">
      <ContentIcon v-if="fighter.defId && !art" kind="monster" :id="fighter.defId" :size="64" />
      <GameIcon v-else :name="fighter.side === 'party' ? 'shield' : 'skull'" :size="64" />
    </span>
  </span>
</template>

<style scoped>
.combat-portrait { display: grid; width: 100%; height: 100%; min-height: 0; min-width: 0; place-items: center; overflow: hidden; background: #262219; }
.combat-portrait img { display: block; width: 100%; height: 100%; min-height: 0; object-fit: cover; object-position: center 22%; }
.combat-portrait.full { background: transparent; }
.combat-portrait.full img { object-fit: contain; object-position: center; }
.portrait-fallback { display: grid; width: 100%; height: 100%; place-items: center; color: #b79a68; background: radial-gradient(ellipse, #63503b 0%, #28241d 65%, #1b1915); }
.portrait-fallback :deep(.game-icon) { width: 44%; height: auto; max-width: 108px; }
.portrait-fallback :deep(.content-icon) { width: 80% !important; height: 80% !important; background: transparent; box-shadow: none; }
.portrait-fallback :deep(.content-icon svg) { max-width: 90%; max-height: 90%; }
</style>
