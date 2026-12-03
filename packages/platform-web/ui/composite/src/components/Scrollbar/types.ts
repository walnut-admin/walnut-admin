import type { ScrollbarInst } from 'naive-ui'

export interface ICompExtraScrollbarProps {
  xScrollable?: boolean
  hijackXScrollbar?: boolean
  height?: string
  width?: string
  behavior?: ScrollBehavior
  scrollbar?: boolean
  xStep?: number
}

export interface ICompExtraScrollbarInst {
  scrollTo: ScrollbarInst['scrollTo']
  scrollToStart: () => void
  scrollToEnd: () => void
  scrollToIndex: (index: number) => void
  getIsOverflow: () => boolean
}
