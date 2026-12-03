import type { ICompUIRadioProps } from './types'

import { WithValue } from '@walnut/hoc/WithValue'
import RawWRadio from './index.vue'

// raw SFC 是 base 形态；WithValue 值转换是本组件落 composite 的触发点（base 不依赖 hoc，矩阵硬边）
export default WithValue<ICompUIRadioProps>(RawWRadio)

export type { ICompUIRadioProps } from './types'
