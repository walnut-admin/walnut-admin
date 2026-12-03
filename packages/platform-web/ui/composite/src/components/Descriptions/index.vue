<script lang="ts" setup generic="T">
import type { BaseDataType } from 'easy-fns-ts'
import type {
  ICompUIDescriptionProps,
  ICompUIDescriptionsItem,
  ICompUIDescTypeDict,
  ICompUIDescTypeLink,
} from './types'
import { getBoolean } from '@walnut/client/browser/shared'
import { coerceScalar } from '@walnut/hoc/valueCodec'
import WTransition from '@walnut/ui-motion/components/Transition/index'
import { useUiT } from '@walnut/ui/i18n'
import { omit } from 'lodash-es'
import { NDescriptions, NDescriptionsItem, NTag, NText } from 'naive-ui'
import { computed, reactive } from 'vue'
import WCopy from '../Copy/index.vue'
import WDictLabel from '../DictLabel/index.vue'
import WJSON from '../JSON/index.vue'

defineOptions({
  name: 'WCompUIDescriptions',
})

const { items, colon = false, dictOptions } = defineProps<ICompUIDescriptionProps>()

const t = useUiT()

const getData = computed(() =>
  Object.fromEntries<BaseDataType>(items.map<[string, BaseDataType]>((i) => [i.key!, i.value])),
)

const getShowItem = computed<ICompUIDescriptionsItem[]>(() =>
  items.filter((i) => getBoolean(i.show)),
)

/**
 * 字典项只按 `dictType` 查调用方传入的选项表；包层不再内嵌 `useDict` / `initDict`。
 * 未命中时返回空数组 —— `WDictLabel` 与原来的 `getDictTarget` 一样渲染空内容。
 */
function getDictOptions(item: ICompUIDescriptionsItem) {
  if (item.type !== 'dict') return []

  const dictType = (item as ICompUIDescTypeDict<T>).typeProps?.dictType
  return (dictType && dictOptions?.[dictType]) || []
}

function getDictTarget(item: ICompUIDescriptionsItem) {
  if (item.type !== 'dict') return undefined

  // 与 DictLabel 同一套匹配：字典布尔值协议（'true'/'false'）与 JS 布尔互认，
  // 其余值经 coerceScalar 原样返回，不改变既有严格相等的语义。
  return getDictOptions(item).find(
    (i) => coerceScalar(i.value, 'boolean') === coerceScalar(item.value, 'boolean'),
  )
}

function onClickText(item: ICompUIDescriptionsItem) {
  const LinkItem = item as ICompUIDescTypeLink<T>
  const link = LinkItem.typeProps?.link
  const clickEvent = LinkItem.typeProps?.onLinkClick

  if (link) {
    // 与 admin `openExternalLink(link)` 的默认分支逐字一致（safe = false）
    window.open(link, '_blank', 'noopener=yes, noreferrer=yes')
  }

  if (clickEvent) {
    clickEvent(item.value, getData.value as T)
  }
}

function onFormat(item: ICompUIDescriptionsItem) {
  if (item.type === 'dict') {
    const target = getDictTarget(item)
    return target?.label ? t(target.label, undefined, target.label) : ''
  }

  return (
    (typeof item.formatter === 'function'
      ? item.formatter(item.value, getData.value)
      : item.value) ?? t('app.base.none', undefined, 'None')
  )
}

const hoverMap = reactive(new Map<number, boolean>())
function onHover(index: number, value: boolean) {
  hoverMap.set(index, value)
}
function isHovering(index: number) {
  return hoverMap.get(index)
}
</script>

<template>
  <NDescriptions>
    <NDescriptionsItem
      v-for="(item, index) in getShowItem"
      :key="index"
      v-bind="omit(item, 'label')"
    >
      <template #label>
        <span :style="item.labelStyle" :class="[item.labelClass]">{{
          colon ? `${item.label}：` : item.label
        }}</span>
      </template>

      <template #default>
        <div
          class="relative"
          :class="item.contentClass"
          :style="item.contentStyle"
          @mouseenter="onHover(index, true)"
          @mouseleave="onHover(index, false)"
        >
          <NTag v-if="item.type === 'tag'" v-bind="item.typeProps">
            {{ onFormat(item) }}
          </NTag>

          <NText
            v-else-if="item.type === 'link'"
            v-bind="item.typeProps"
            class="cursor-pointer"
            @click="onClickText(item)"
          >
            {{ onFormat(item) }}
          </NText>

          <WJSON v-else-if="item.type === 'json'" v-bind="item.typeProps" :value="item.value" />

          <WDictLabel
            v-else-if="item.type === 'dict'"
            :options="getDictOptions(item)"
            :dict-value="item.value"
          />

          <div v-else class="whitespace-pre-wrap break-all">
            {{ onFormat(item) }}
          </div>

          <WTransition v-if="item.copy" appear transition-name="fade-right">
            <WCopy
              v-show="isHovering(index)"
              :source="`${onFormat(item)}`"
              class="absolute bottom-0 right-2"
            />
          </WTransition>
        </div>
      </template>
    </NDescriptionsItem>
  </NDescriptions>
</template>
