<script setup lang="ts">
import type { TypeStep } from '@/assets/designTokens'
import CatalogueSection from './CatalogueSection.vue'

const { steps } = defineProps<{ steps: TypeStep[] }>()

// Styled through the token variables: Tailwind can't see class names built at runtime.
function sampleStyle(step: TypeStep) {
  return {
    fontSize: `var(--text-${step.name})`,
    lineHeight: `var(--text-${step.name}--line-height)`,
    fontWeight: `var(--text-${step.name}--font-weight)`,
  }
}
</script>

<template>
  <CatalogueSection
    title="Type scale"
    description="The system font stack. Money uses tabular-nums so digits line up."
  >
    <ul
      class="flex flex-col divide-y divide-(--border-color-default) rounded-lg border border-default bg-surface"
    >
      <li
        v-for="step in steps"
        :key="step.name"
        class="grid grid-cols-[10rem_1fr] items-baseline gap-4 p-3"
      >
        <div class="flex flex-col">
          <code class="text-small">text-{{ step.name }}</code>
          <span class="text-caption text-subtle">
            {{ step.size }} / {{ step.lineHeight }} · {{ step.fontWeight }}
          </span>
        </div>
        <span :style="sampleStyle(step)">Spent $1,284.50 this month</span>
      </li>
      <li class="grid grid-cols-[10rem_1fr] items-baseline gap-4 p-3">
        <code class="text-small">tabular-nums</code>
        <span class="flex flex-col text-right tabular-nums w-fit">
          <span>$1,111.11</span>
          <span>$9,048.70</span>
        </span>
      </li>
    </ul>
  </CatalogueSection>
</template>
