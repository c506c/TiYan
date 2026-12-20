// 全站快捷键的单一数据源：帮助面板与实际键盘绑定共用这里的键位定义。
// 改动键位时只改这里，避免帮助文档与实际行为漂移。

export const KEYS = {
  next: ['ArrowRight', 'j'],
  prev: ['ArrowLeft', 'k'],
  favorite: ['f'],
  kill: ['x'],
  askAi: ['i'],
  submitOrReveal: [' ', 'Enter'],
  optionKeys: ['1', '2', '3', '4', '5', '6', 'a', 'b', 'c', 'd', 'e', 'f'],
  commandPalette: ['Ctrl', 'K'],
  help: ['?'],
} as const;

export interface ShortcutItem {
  keys: string;
  label: string;
}

export interface ShortcutGroup {
  scope: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    scope: '全站',
    items: [
      { keys: 'Ctrl / ⌘ + K', label: '呼出命令台（搜题、跳转、切主题）' },
      { keys: '?', label: '打开本快捷键帮助' },
      { keys: 'Esc', label: '关闭弹层 / 收起抽屉' },
    ],
  },
  {
    scope: '刷题页',
    items: [
      { keys: '1–6 或 A–F', label: '选择对应选项（多选题可连按多选）' },
      { keys: '→ / J', label: '下一题' },
      { keys: '← / K', label: '上一题' },
      { keys: '空格 / Enter', label: '提交答案 / 显示答案 / 下一题' },
      { keys: 'F', label: '收藏当前题' },
      { keys: 'X', label: '斩题（移出常规刷题）' },
      { keys: 'I', label: '随题问 AI' },
    ],
  },
  {
    scope: '考试页',
    items: [
      { keys: '1–6 或 A–F', label: '选择选项（不立即判分）' },
      { keys: '← / →', label: '前后翻题，也可点答题卡跳题' },
    ],
  },
];
