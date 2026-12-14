import type { WForm } from '../types'
import { ref } from 'vue'
import { formItemUtils } from '../utils'

// This form id stuff is used to fix when form is update
// The collpase status of the form item would lost
// So I used a map-ref to store the collapse state
export function useFormItemId<T>(): WForm.Hooks.ItemId<T> {
  const formIdMap = ref(new Map<string, boolean>())

  function setFormItemId(item: WForm.Schema.Item<T>, index: number, value: boolean) {
    const id = formItemUtils.generateFormItemId(item, index)

    formIdMap.value.set(id, value)
  }

  function getFormItemId(item: WForm.Schema.Item<T>, index: number) {
    const id = formItemUtils.generateFormItemId(item, index)

    return formIdMap.value.get(id)
  }

  function hasFormItemId(item: WForm.Schema.Item<T>, index: number) {
    const id = formItemUtils.generateFormItemId(item, index)

    return formIdMap.value.has(id)
  }

  function toggleFormItemId(item: WForm.Schema.Item<T>, index: number) {
    const id = formItemUtils.generateFormItemId(item, index)

    formIdMap.value.set(id, !formIdMap.value.get(id))
  }

  return {
    formIdMap,
    setFormItemId,
    getFormItemId,
    hasFormItemId,
    toggleFormItemId,
  }
}
