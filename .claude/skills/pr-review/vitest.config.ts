import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    root: __dirname,
    include: ['scripts/__tests__/**/*.test.ts'],
    environment: 'node',
  },
})
