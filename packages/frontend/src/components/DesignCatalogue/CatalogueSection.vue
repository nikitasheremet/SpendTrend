<script setup lang="ts">
import { useId } from 'vue'

const { title, description } = defineProps<{ title: string; description?: string }>()

const headingId = useId()
</script>

<template>
  <section :aria-labelledby="headingId" class="flex flex-col gap-4">
    <div>
      <h2 :id="headingId" class="text-heading">{{ title }}</h2>
      <p v-if="description" class="text-small text-muted">{{ description }}</p>
    </div>
    <slot></slot>
  </section>
</template>
