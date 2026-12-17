import type { UiStyleId } from '@tiyan/shared';

export interface ThemeMeta {
  id: UiStyleId;
  label: string;
  english: string;
  subtitle: string;
  swatchesLight: [string, string, string, string];
  swatchesDark: [string, string, string, string];
}

export const UI_THEMES: ThemeMeta[] = [
  {
    id: 'warm_paper',
    label: '暖纸赤陶',
    english: 'Warm Paper',
    subtitle: '宣纸微纹 · 朱砂印记 · 橄榄夜读',
    swatchesLight: ['#F7F4EC', '#FFFDF8', '#D97757', '#3F6B4A'],
    swatchesDark: ['#17170F', '#1F1F1A', '#D97757', '#8FB894'],
  },
  {
    id: 'e_ink',
    label: '极简水墨',
    english: 'E-Ink',
    subtitle: '纯白墨线 · 零阴影报纸印刷感',
    swatchesLight: ['#FCFCFA', '#FFFFFF', '#141414', '#2F5E41'],
    swatchesDark: ['#0E0E0E', '#171717', '#F2F2F0', '#7AB58D'],
  },
  {
    id: 'swiss_grid',
    label: '瑞士包豪斯',
    english: 'Swiss Grid',
    subtitle: '锐利几何 · 网格粗边 · 现代主义',
    swatchesLight: ['#F4F3EE', '#FFFFFF', '#D63324', '#1E4E8C'],
    swatchesDark: ['#121418', '#1A1E24', '#EE5242', '#5A96E3'],
  },
  {
    id: 'classic_clean',
    label: '极简原生',
    english: 'Classic Clean',
    subtitle: '克制浅灰 · 纯白浮卡 · 清透留白',
    swatchesLight: ['#F4F6F8', '#FFFFFF', '#3B5CCC', '#2E7D5B'],
    swatchesDark: ['#111317', '#191C22', '#6C8CFF', '#56B88C'],
  },
  {
    id: 'oxford_study',
    label: '复古书房',
    english: 'Oxford Study',
    subtitle: '学院墨绿 · 暖铜书脊 · 典籍韵味',
    swatchesLight: ['#F3EFE6', '#FCF9F2', '#1E4D3B', '#B8862D'],
    swatchesDark: ['#121A16', '#1A2520', '#58A887', '#DDA84B'],
  },
  {
    id: 'nordic_slate',
    label: '北欧极夜',
    english: 'Nordic Slate',
    subtitle: '冰川岩灰 · 峡湾深蓝 · 深夜专注',
    swatchesLight: ['#EEF2F6', '#F9FBFD', '#2B5B84', '#2F7A67'],
    swatchesDark: ['#0F1722', '#172231', '#67A8E5', '#5CC2A8'],
  },
];

export type ColorMode = 'light' | 'dark' | 'system';

export function resolveEffectiveMode(mode: ColorMode): 'light' | 'dark' {
  if (mode === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'light';
  }
  return mode;
}

export function applyThemeToDom(
  style: UiStyleId,
  mode: ColorMode,
  reducedMotion = false,
): void {
  const effective = resolveEffectiveMode(mode);
  document.documentElement.dataset.theme = style;
  document.documentElement.dataset.mode = effective;
  document.documentElement.dataset.reducedMotion = reducedMotion ? 'true' : 'false';
}
