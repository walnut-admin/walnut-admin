/**
 * CodeMirror 中文词条（zh_CN），键名与 `@codemirror/*` 包内的英文原文一一对应。
 *
 * 默认加载器 `defaultPhrasesLoader` 直接 import 本文件；宿主仍可用组件的
 * `phrasesLoader` prop 覆盖。词条来源见 CodeMirror 各包源码（view / commands /
 * language / search / autocomplete / lint）。
 */
const zhCN: Record<string, string> = {
  // @codemirror/view
  'Control character': '控制字符',
  // @codemirror/commands
  'Selection deleted': '选择删除',
  // @codemirror/language
  'Folded lines': '收起行数',
  'Unfolded lines': '展开行数',
  to: '直到',
  'folded code': '收起代码',
  unfold: '展开',
  'Fold line': '收起当前行',
  'Unfold line': '展开当前行',
  // @codemirror/search
  'Go to line': '跳转到当前行',
  go: '成功',
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '大小写匹配',
  'by word': '单词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  regexp: '正则表达式',
  'current match': '当前匹配',
  'replaced $ matches': '替换 $ 个匹配',
  'replaced match on line $': '替换第 $ 行',
  'on line': '当前行',
  // @codemirror/autocomplete
  Completions: '自动提示',
  // @codemirror/lint
  Diagnostics: '开启校验',
  'No diagnostics': '关闭校验',
}

export default zhCN
