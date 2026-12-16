<script setup lang="ts">
defineOptions({
  name: 'MfaBackupCodesView',
})

defineProps<{
  codes: string[]
  title: string
  hint: string
  recoveryHint: string
  copyLabel: string
  downloadLabel: string
  doneLabel: string
}>()

const emit = defineEmits<{
  copy: []
  download: []
  done: []
}>()
</script>

<template>
  <div class="mfa-backup-codes" data-testid="mfa-backup-codes-view">
    <div
      class="mb-4 border rounded p-4 text-left"
      style="border-color: rgba(234, 179, 8, 0.45); background-color: rgba(234, 179, 8, 0.08)"
    >
      <div class="mb-2 font-medium">{{ title }}</div>
      <p class="mb-3 text-sm">{{ hint }}</p>
      <div
        class="mb-3 max-h-48 overflow-y-auto rounded p-3 text-xs font-mono"
        data-testid="mfa-backup-codes-list"
      >
        <div v-for="(code, index) in codes" :key="index" class="mb-1">
          {{ index + 1 }}. {{ code }}
        </div>
      </div>
      <div class="flex gap-2">
        <button
          type="button"
          class="border rounded px-3 py-1 text-xs"
          data-testid="mfa-backup-codes-copy"
          @click="emit('copy')"
        >
          {{ copyLabel }}
        </button>
        <button
          type="button"
          class="border rounded px-3 py-1 text-xs"
          data-testid="mfa-backup-codes-download"
          @click="emit('download')"
        >
          {{ downloadLabel }}
        </button>
      </div>
    </div>

    <p class="mb-4 text-xs" style="color: rgba(128, 128, 128, 0.9)">
      {{ recoveryHint }}
    </p>

    <button
      type="button"
      class="w-full rounded px-3 py-2 text-sm text-white font-medium"
      style="background-color: #2563eb"
      data-testid="mfa-backup-codes-done"
      @click="emit('done')"
    >
      {{ doneLabel }}
    </button>
  </div>
</template>
