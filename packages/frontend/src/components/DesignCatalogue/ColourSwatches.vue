<script setup lang="ts">
import type { ColourToken } from '@/assets/designTokens'
import CatalogueSection from './CatalogueSection.vue'

const { colours } = defineProps<{ colours: ColourToken[] }>()

function utilityHint(colour: ColourToken) {
  return colour.name.startsWith('--color-')
    ? `bg-${colour.utility} · text-${colour.utility} · border-${colour.utility}`
    : colour.utility
}
</script>

<template>
  <CatalogueSection
    title="Colours"
    description="Semantic colours. The swatch shows the value for the preview theme."
  >
    <ul class="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
      <li
        v-for="colour in colours"
        :key="colour.name"
        class="flex flex-col gap-2 rounded-lg border border-default bg-surface p-3"
      >
        <div
          class="h-12 rounded-md border border-default"
          :style="{ background: `var(${colour.name})` }"
          aria-hidden="true"
        ></div>
        <code class="text-small">{{ colour.name }}</code>
        <span class="text-caption text-muted">{{ utilityHint(colour) }}</span>
        <span class="text-caption text-subtle tabular-nums">
          light {{ colour.light }} · dark {{ colour.dark }}
        </span>
      </li>
    </ul>
  </CatalogueSection>
</template>
