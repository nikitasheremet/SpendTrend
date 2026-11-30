<script setup lang="ts">
// Local dev only: the router leaves /design out of production and dev-site builds.
// Adding a design-system component? Add its section under components/DesignCatalogue/sections
// and list it in COMPONENT_SECTIONS.
import { ref } from 'vue'
import { readDesignTokens } from '@/assets/designTokens'
import ColourSwatches from '@/components/DesignCatalogue/ColourSwatches.vue'
import TypeScale from '@/components/DesignCatalogue/TypeScale.vue'
import RadiusAndElevation from '@/components/DesignCatalogue/RadiusAndElevation.vue'
import ButtonSection from '@/components/DesignCatalogue/sections/ButtonSection.vue'

type PreviewTheme = 'light' | 'dark'

const COMPONENT_SECTIONS = [ButtonSection]
const THEMES: { value: PreviewTheme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const tokens = readDesignTokens()
const previewTheme = ref<PreviewTheme>('light')
</script>

<template>
  <div class="mx-auto flex max-w-content flex-col gap-6">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-title">Design catalogue</h1>
        <p class="text-small text-muted">
          Tokens and components, in local dev only. The theme switch affects this preview, not the
          app.
        </p>
      </div>
      <fieldset class="flex items-center gap-1 rounded-md border border-default bg-surface p-1">
        <legend class="sr-only">Preview theme</legend>
        <label
          v-for="theme in THEMES"
          :key="theme.value"
          class="cursor-pointer rounded-sm px-3 py-1 text-small has-checked:bg-accent has-checked:text-on-accent has-focus-visible:outline-2 has-focus-visible:outline-focus"
        >
          <input v-model="previewTheme" type="radio" :value="theme.value" class="sr-only" />
          {{ theme.label }}
        </label>
      </fieldset>
    </header>

    <div
      role="region"
      aria-label="Catalogue preview"
      :data-theme="previewTheme"
      class="flex flex-col gap-10 rounded-lg bg-page p-6 text-default"
    >
      <ColourSwatches :colours="tokens.colours" />
      <TypeScale :steps="tokens.typeScale" />
      <RadiusAndElevation :radii="tokens.radii" :shadows="tokens.shadows" />
      <component :is="section" v-for="(section, index) in COMPONENT_SECTIONS" :key="index" />
    </div>
  </div>
</template>
