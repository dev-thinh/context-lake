import { defineConfig } from 'vitest/config'
export default defineConfig({test:{include:['tests/perf/browse.perf.ts'],hookTimeout:60000,testTimeout:1800000}})
