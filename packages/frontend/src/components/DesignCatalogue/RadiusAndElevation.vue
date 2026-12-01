<script setup lang="ts">
import type { NamedValue } from '@/assets/designTokens'
import CatalogueSection from './CatalogueSection.vue'

const { radii, shadows } = defineProps<{ radii: NamedValue[]; shadows: NamedValue[] }>()
</script>

<template>
  <CatalogueSection title="Radius and elevation">
    <div class="flex flex-wrap gap-4">
      <div
        v-for="radius in radii"
        :key="radius.name"
        class="flex h-24 w-36 flex-col justify-end border border-strong bg-surface p-3"
        :style="{ borderRadius: `var(--radius-${radius.name})` }"
      >
        <code class="text-small">rounded-{{ radius.name }}</code>
        <span class="text-caption text-subtle">{{ radius.value }}</span>
      </div>
      <div
        v-for="shadow in shadows"
        :key="shadow.name"
        class="flex h-24 w-36 flex-col justify-end rounded-lg bg-raised p-3"
        :style="{ boxShadow: `var(--shadow-${shadow.name})` }"
      >
        <code class="text-small">shadow-{{ shadow.name }}</code>
      </div>
    </div>
  </CatalogueSection>
</template>
