<script lang="ts" setup>
import { ref } from 'vue'
import { useAppI18n } from '@/locales/index'

defineOptions({
  name: 'EmailDemo',
  defaultView: false,
})

const { t } = useAppI18n()

const state = ref({
  email1: '',
  email2: '674351624@qq.com',
  email3: '',
})
</script>

<template>
  <WDemoCard title="Email Input">
    <n-list>
      <WJSON :value="{ state }" height="200px" />

      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Normal usage </WTitle>

        <WEmailInput v-model:value="state.email1" :placeholder-text="t('comp.emailInput.ph')" />
      </n-list-item>

      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Feedback </WTitle>

        <WEmailInput v-model:value="state.email2" :placeholder-text="t('comp.emailInput.ph')" />
      </n-list-item>

      <n-list-item>
        <WTitle prefix="bar" class="mb-2"> Disabled </WTitle>

        <WEmailInput
          v-model:value="state.email3"
          :placeholder-text="t('comp.emailInput.ph')"
          disabled
        />
      </n-list-item>
    </n-list>
  </WDemoCard>
</template>

<style scoped></style>
