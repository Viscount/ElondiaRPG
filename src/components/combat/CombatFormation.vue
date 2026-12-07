<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{ label: string; count: number }>()
const viewport = ref<HTMLElement | null>(null)
const dragging = ref(false)
let pointer: { id: number; x: number; scroll: number } | null = null
let suppressClick = false

function start(e: PointerEvent) {
  suppressClick = false
  const frame = viewport.value
  if (!frame || props.count <= 4 || !e.isPrimary || e.button !== 0) return
  pointer = { id: e.pointerId, x: e.clientX, scroll: frame.scrollLeft }
}

function move(e: PointerEvent) {
  const frame = viewport.value
  if (!frame || !pointer || pointer.id !== e.pointerId) return
  const dx = e.clientX - pointer.x
  if (!dragging.value && Math.abs(dx) < 5) return
  if (!dragging.value) {
    dragging.value = true
    suppressClick = true
    frame.setPointerCapture(e.pointerId)
  }
  frame.scrollLeft = pointer.scroll - dx
}

function stop() {
  pointer = null
  dragging.value = false
}

function click(e: MouseEvent) {
  if (!suppressClick || e.detail === 0) return
  suppressClick = false
  e.stopPropagation()
  e.preventDefault()
}
</script>

<template>
  <div class="formation" role="group" :aria-label="label">
    <div
      ref="viewport"
      class="formation-viewport"
      :class="{ scrollable: count > 4, dragging }"
      data-combat-formation
      @pointerdown="start"
      @pointermove="move"
      @pointerup="stop"
      @pointercancel="stop"
      @pointerleave="!dragging && stop()"
      @lostpointercapture="stop"
      @click.capture="click"
      @dragstart.prevent
    >
      <div class="formation-track" :class="{ compact: count < 4 }">
        <slot />
      </div>
    </div>
    <div v-if="count > 4" class="formation-tip muted">按住左右拖動 · {{ count }} 位</div>
  </div>
</template>

<style scoped>
.formation { display: flex; flex-direction: column; min-width: 0; }
.formation-viewport { overflow: hidden; padding: 4px 2px; }
.formation-viewport.scrollable { overflow-x: auto; overscroll-behavior-inline: contain; scrollbar-width: none; cursor: grab; user-select: none; touch-action: pan-y; }
.formation-viewport.dragging { cursor: grabbing; }
.formation-track {
  --fighter-column: calc((100% - 3 * var(--fighter-gap)) / 4);
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: var(--fighter-column);
  align-items: start;
  justify-items: center;
  gap: var(--fighter-gap);
}
.formation-track.compact {
  grid-auto-columns: min(var(--fighter-width), var(--fighter-column));
  justify-content: center;
}
.formation-tip { margin-top: auto; text-align: center; padding-top: 3px; font-size: var(--fs-xs); }
</style>
