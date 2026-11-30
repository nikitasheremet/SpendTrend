<script setup lang="ts">
import Button from '@/components/DesignSystem/Button/Button.vue'
import CatalogueSection from '../CatalogueSection.vue'

const TYPES = [
  { type: 'primary', label: 'Primary' },
  { type: 'secondary', label: 'Secondary' },
  { type: 'text', label: 'Text' },
  { type: 'empty', label: 'Empty' },
] as const
</script>

<template>
  <CatalogueSection title="Button" description="Pre-redesign. W-0070 reworks it onto tokens.">
    <table class="w-fit border-separate border-spacing-x-6 border-spacing-y-3 text-small">
      <thead class="text-caption text-muted">
        <tr>
          <th scope="col" class="text-left">Type</th>
          <th scope="col" class="text-left">Default</th>
          <th scope="col" class="text-left">Disabled</th>
          <th scope="col" class="text-left">Loading</th>
          <th scope="col" class="text-left">Indicator</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="{ type, label } in TYPES" :key="type">
          <th scope="row" class="text-left font-normal">
            <code>{{ type }}</code>
          </th>
          <td>
            <Button :type="type">{{ label }}</Button>
          </td>
          <td>
            <Button :type="type" disabled>{{ label }} (disabled)</Button>
          </td>
          <td>
            <Button :type="type" loading>{{ label }} (loading)</Button>
          </td>
          <td>
            <span class="inline-flex gap-4">
              <Button :type="type" show-indicator>{{ label }} (yellow)</Button>
              <Button :type="type" show-indicator indicator-color="red">{{ label }} (red)</Button>
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  </CatalogueSection>
</template>
