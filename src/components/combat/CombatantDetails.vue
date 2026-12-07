<script setup lang="ts">
import { luckyThreshold } from '@/engine/character'
import { effectiveLustMax, threatMultOf, type Combatant } from '@/engine/combat'
import { abilityDef, damageTypeName, describeStatus, monsterTraits, statusDef } from '@/engine/data'

defineProps<{
  fighter: Combatant
  hp: number
  lust?: number
  down: string
  slots: string
  threat: number
  affinities: { text: string; kind: 'weak' | 'resist' | 'immune' }[]
}>()
</script>

<template>
  <dl class="combatant-details small">
    <dt>等級</dt><dd>{{ fighter.level }}・幸運 {{ luckyThreshold(fighter.attrs) }}+</dd>
    <dt>生命</dt><dd>{{ hp }} / {{ fighter.maxHp }}<template v-if="fighter.tempHp">（臨時 +{{ fighter.tempHp }}）</template><template v-if="down">・{{ down }}</template></dd>
    <template v-if="lust !== undefined"><dt>慾望</dt><dd>{{ lust }} / {{ effectiveLustMax(fighter) }}</dd></template>
    <template v-if="fighter.side === 'party'">
      <dt>行動點</dt><dd>{{ fighter.ap }} / {{ fighter.apMax }}（每回合 +{{ fighter.apRegen }}）</dd>
      <template v-if="slots"><dt>法術環</dt><dd>{{ slots }}</dd></template>
      <dt>仇恨</dt><dd>{{ threat }}%（累積倍率 ×{{ threatMultOf(fighter).toFixed(2) }}）</dd>
    </template>
    <template v-else>
      <dt>攻擊</dt><dd>{{ damageTypeName(fighter.weapon.type) }}</dd>
      <template v-if="affinities.length">
        <dt>抗性與弱點</dt>
        <dd><span v-for="tag in affinities" :key="tag.text" class="tag" :class="tag.kind">{{ tag.text }}</span></dd>
      </template>
      <template v-if="fighter.traits?.length">
        <dt>特質</dt><dd><div v-for="id in fighter.traits" :key="id">{{ monsterTraits.traits[id]?.name ?? id }}<template v-if="monsterTraits.traits[id]?.desc">・{{ monsterTraits.traits[id]?.desc }}</template></div></dd>
      </template>
    </template>
    <template v-if="fighter.concentration"><dt>專注</dt><dd>{{ abilityDef(fighter.concentration).name }}</dd></template>
    <dt>狀態</dt>
    <dd v-if="fighter.statuses.length" class="effects">
      <div v-for="status in fighter.statuses" :key="status.id">
        <span class="tag" :class="statusDef(status.id).kind">{{ statusDef(status.id).name }}<template v-if="status.turns < 99"> {{ status.turns }} 回合</template></span>
        {{ describeStatus(statusDef(status.id)) }}
      </div>
    </dd>
    <dd v-else>無持續狀態</dd>
  </dl>
</template>

<style scoped>
.combatant-details { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 10px; margin: 0; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
.tag { margin: 0 3px 2px 0; }
.buff, .weak { color: var(--good); }
.debuff, .immune { color: var(--danger); }
.effects { display: grid; gap: 4px; }
</style>
