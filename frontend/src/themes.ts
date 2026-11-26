export type ColorSchemePref = 'system' | 'light' | 'dark';
export type ChatWidthPref = 'compact' | 'comfortable' | 'wide' | 'full';
export type FontSizePref = 'sm' | 'md' | 'lg';

export interface ModePalette {
  bg: string;
  bgSidebar: string;
  surface: string;
  surface2: string;
  surfaceHover: string;
  surfaceActive: string;
  borderRgb: string; // e.g. "131, 24, 67"
  borderBaseAlpha: number;
  borderStrongAlpha: number;
  text: string;
  text2: string;
  text3: string;
  primary: string;
  primaryHover: string;
  onPrimary: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  onAccent: string;
  channelFill: string;
  channelStroke: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  isCustom?: boolean;
  accentHex: string;
  lightOrb: string;
  darkOrb: string;
  light: ModePalette;
  dark: ModePalette;
}

export interface AppearancePrefs {
  colorScheme: ColorSchemePref;
  themeId: string;
  contrast: number; // 80 - 130
  glassOpacity: number; // 55 - 100
  chatWidth: ChatWidthPref;
  fontSize: FontSizePref;
}

export const DEFAULT_APPEARANCE: AppearancePrefs = {
  colorScheme: 'system',
  themeId: 'studio',
  contrast: 100,
  glassOpacity: 88,
  chatWidth: 'comfortable',
  fontSize: 'md',
};

export const PRESET_THEMES: ThemePreset[] = [
  {
    id: 'studio',
    name: 'FlowChip 默认',
    accentHex: '#2f6bff',
    lightOrb: 'radial-gradient(circle at 30% 28%, #ffffff 0%, #dbeafe 46%, #2f6bff 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #475a8a 0%, #171d2e 55%, #090b12 100%)',
    light: {
      bg: '#fbfbfc',
      bgSidebar: '#f1f3f7',
      surface: '#ffffff',
      surface2: '#f4f6f9',
      surfaceHover: '#e8ecf3',
      surfaceActive: '#dfe5f0',
      borderRgb: '15, 23, 42',
      borderBaseAlpha: 0.08,
      borderStrongAlpha: 0.15,
      text: '#16181d',
      text2: '#555b66',
      text3: '#8e95a3',
      primary: '#16181d',
      primaryHover: '#2c303a',
      onPrimary: '#ffffff',
      accent: '#2f6bff',
      accentSoft: 'rgba(47, 107, 255, 0.11)',
      accentText: '#2456d6',
      onAccent: '#ffffff',
      channelFill: 'rgba(47, 107, 255, 0.08)',
      channelStroke: '#2f6bff',
    },
    dark: {
      bg: '#101217',
      bgSidebar: '#0a0c10',
      surface: '#171a21',
      surface2: '#1e222b',
      surfaceHover: '#252a36',
      surfaceActive: '#2d3342',
      borderRgb: '226, 232, 240',
      borderBaseAlpha: 0.08,
      borderStrongAlpha: 0.15,
      text: '#eef0f4',
      text2: '#a0a7b5',
      text3: '#687080',
      primary: '#eef0f4',
      primaryHover: '#ffffff',
      onPrimary: '#101217',
      accent: '#5b8cff',
      accentSoft: 'rgba(91, 140, 255, 0.16)',
      accentText: '#8aaeff',
      onAccent: '#ffffff',
      channelFill: 'rgba(91, 140, 255, 0.14)',
      channelStroke: '#5b8cff',
    },
  },
  {
    id: 'rose',
    name: 'Rose',
    accentHex: '#c2185b',
    lightOrb: 'radial-gradient(circle at 30% 28%, #fff1f7 0%, #f9a8d4 44%, #c2185b 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #f472b6 0%, #831843 52%, #1d0812 100%)',
    light: {
      bg: '#fbf5f9',
      bgSidebar: '#f1dceb',
      surface: '#fffcfe',
      surface2: '#f7eaf3',
      surfaceHover: '#ebd0e2',
      surfaceActive: '#e3c0d8',
      borderRgb: '131, 24, 67',
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: '#29121e',
      text2: '#6b475a',
      text3: '#9e7a8d',
      primary: '#be185d',
      primaryHover: '#9d174d',
      onPrimary: '#ffffff',
      accent: '#be185d',
      accentSoft: 'rgba(190, 24, 93, 0.12)',
      accentText: '#9d174d',
      onAccent: '#ffffff',
      channelFill: 'rgba(190, 24, 93, 0.09)',
      channelStroke: '#be185d',
    },
    dark: {
      bg: '#140b11',
      bgSidebar: '#1f101a',
      surface: '#1d1119',
      surface2: '#281722',
      surfaceHover: '#351f2d',
      surfaceActive: '#422638',
      borderRgb: '249, 168, 212',
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: '#f8edf3',
      text2: '#c5a3b6',
      text3: '#876578',
      primary: '#ec4899',
      primaryHover: '#f472b6',
      onPrimary: '#140b11',
      accent: '#f472b6',
      accentSoft: 'rgba(244, 114, 182, 0.16)',
      accentText: '#f9a8d4',
      onAccent: '#140b11',
      channelFill: 'rgba(244, 114, 182, 0.14)',
      channelStroke: '#f472b6',
    },
  },
  {
    id: 'grove',
    name: 'Grove',
    accentHex: '#15803d',
    lightOrb: 'radial-gradient(circle at 30% 28%, #f0fdf4 0%, #86efac 45%, #15803d 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #4ade80 0%, #14532d 55%, #081810 100%)',
    light: {
      bg: '#f5faf6',
      bgSidebar: '#e0efe5',
      surface: '#fcfffd',
      surface2: '#ebf5ee',
      surfaceHover: '#d3e9db',
      surfaceActive: '#c4e1cf',
      borderRgb: '20, 83, 45',
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: '#112217',
      text2: '#466452',
      text3: '#7a9886',
      primary: '#15803d',
      primaryHover: '#166534',
      onPrimary: '#ffffff',
      accent: '#15803d',
      accentSoft: 'rgba(21, 128, 61, 0.12)',
      accentText: '#166534',
      onAccent: '#ffffff',
      channelFill: 'rgba(21, 128, 61, 0.09)',
      channelStroke: '#15803d',
    },
    dark: {
      bg: '#09120d',
      bgSidebar: '#0e1d15',
      surface: '#112018',
      surface2: '#172b20',
      surfaceHover: '#1f392a',
      surfaceActive: '#274634',
      borderRgb: '134, 239, 172',
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: '#ecf7f0',
      text2: '#9dc2aa',
      text3: '#61856f',
      primary: '#22c55e',
      primaryHover: '#4ade80',
      onPrimary: '#08120c',
      accent: '#4ade80',
      accentSoft: 'rgba(74, 222, 128, 0.16)',
      accentText: '#86efac',
      onAccent: '#08120c',
      channelFill: 'rgba(74, 222, 128, 0.14)',
      channelStroke: '#4ade80',
    },
  },
  {
    id: 'ocean',
    name: 'Ocean',
    accentHex: '#0284c7',
    lightOrb: 'radial-gradient(circle at 30% 28%, #f0f9ff 0%, #7dd3fc 45%, #0284c7 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #38bdf8 0%, #0e4a63 52%, #071924 100%)',
    light: {
      bg: '#f4f9fd',
      bgSidebar: '#dfeef9',
      surface: '#fcfeff',
      surface2: '#eaf4fc',
      surfaceHover: '#d2e7f7',
      surfaceActive: '#c2dff4',
      borderRgb: '12, 74, 110',
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: '#0e1f2d',
      text2: '#446078',
      text3: '#7793ab',
      primary: '#0284c7',
      primaryHover: '#0369a1',
      onPrimary: '#ffffff',
      accent: '#0284c7',
      accentSoft: 'rgba(2, 132, 199, 0.12)',
      accentText: '#0369a1',
      onAccent: '#ffffff',
      channelFill: 'rgba(2, 132, 199, 0.09)',
      channelStroke: '#0284c7',
    },
    dark: {
      bg: '#081119',
      bgSidebar: '#0d1b28',
      surface: '#101f2d',
      surface2: '#16293b',
      surfaceHover: '#1d364d',
      surfaceActive: '#25435e',
      borderRgb: '125, 211, 252',
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: '#ecf5fc',
      text2: '#9ab9d1',
      text3: '#5e7e98',
      primary: '#38bdf8',
      primaryHover: '#7dd3fc',
      onPrimary: '#081119',
      accent: '#38bdf8',
      accentSoft: 'rgba(56, 189, 248, 0.16)',
      accentText: '#7dd3fc',
      onAccent: '#081119',
      channelFill: 'rgba(56, 189, 248, 0.14)',
      channelStroke: '#38bdf8',
    },
  },
  {
    id: 'ember',
    name: 'Ember',
    accentHex: '#c2410c',
    lightOrb: 'radial-gradient(circle at 30% 28%, #fff7ed 0%, #fdba74 45%, #c2410c 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #fb923c 0%, #7c2d12 55%, #1c0c06 100%)',
    light: {
      bg: '#fcf8f4',
      bgSidebar: '#f5e6d8',
      surface: '#fffdfb',
      surface2: '#f9efe6',
      surfaceHover: '#eedbc9',
      surfaceActive: '#e6ceb8',
      borderRgb: '124, 45, 18',
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: '#29170d',
      text2: '#6e503f',
      text3: '#a18270',
      primary: '#c2410c',
      primaryHover: '#9a3412',
      onPrimary: '#ffffff',
      accent: '#c2410c',
      accentSoft: 'rgba(194, 65, 12, 0.12)',
      accentText: '#9a3412',
      onAccent: '#ffffff',
      channelFill: 'rgba(194, 65, 12, 0.09)',
      channelStroke: '#c2410c',
    },
    dark: {
      bg: '#140d09',
      bgSidebar: '#20140d',
      surface: '#211610',
      surface2: '#2d1e16',
      surfaceHover: '#3a271c',
      surfaceActive: '#473022',
      borderRgb: '253, 186, 116',
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: '#faf1eb',
      text2: '#c9ad9b',
      text3: '#8c6f5e',
      primary: '#f97316',
      primaryHover: '#fb923c',
      onPrimary: '#140d09',
      accent: '#fb923c',
      accentSoft: 'rgba(251, 146, 60, 0.16)',
      accentText: '#fdba74',
      onAccent: '#140d09',
      channelFill: 'rgba(251, 146, 60, 0.14)',
      channelStroke: '#fb923c',
    },
  },
  {
    id: 'iris',
    name: 'Iris',
    accentHex: '#7c3aed',
    lightOrb: 'radial-gradient(circle at 30% 28%, #f5f3ff 0%, #c4b5fd 45%, #7c3aed 100%)',
    darkOrb: 'radial-gradient(circle at 30% 28%, #a78bfa 0%, #4c1d95 55%, #130922 100%)',
    light: {
      bg: '#f9f6fd',
      bgSidebar: '#e9e0f7',
      surface: '#fdfcff',
      surface2: '#f2ebfa',
      surfaceHover: '#dfd3f3',
      surfaceActive: '#d4c3ee',
      borderRgb: '76, 29, 149',
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: '#1c122e',
      text2: '#594a75',
      text3: '#8c7da8',
      primary: '#7c3aed',
      primaryHover: '#6d28d9',
      onPrimary: '#ffffff',
      accent: '#7c3aed',
      accentSoft: 'rgba(124, 58, 237, 0.12)',
      accentText: '#6d28d9',
      onAccent: '#ffffff',
      channelFill: 'rgba(124, 58, 237, 0.09)',
      channelStroke: '#7c3aed',
    },
    dark: {
      bg: '#100c19',
      bgSidebar: '#181126',
      surface: '#1b142a',
      surface2: '#241b37',
      surfaceHover: '#2e2346',
      surfaceActive: '#392b56',
      borderRgb: '196, 181, 253',
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: '#f3effb',
      text2: '#b6a8cf',
      text3: '#7a6c94',
      primary: '#a78bfa',
      primaryHover: '#c4b5fd',
      onPrimary: '#100c19',
      accent: '#a78bfa',
      accentSoft: 'rgba(167, 139, 250, 0.16)',
      accentText: '#c4b5fd',
      onAccent: '#100c19',
      channelFill: 'rgba(167, 139, 250, 0.14)',
      channelStroke: '#a78bfa',
    },
  },
];

function hexToHsl(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function hslToRgbStr(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `${Math.round(f(0) * 255)}, ${Math.round(f(8) * 255)}, ${Math.round(f(4) * 255)}`;
}

export function buildCustomTheme(id: string, name: string, accentHex: string): ThemePreset {
  const [h, rawS] = hexToHsl(accentHex);
  const s = Math.max(35, Math.min(82, rawS || 65));
  const lightBorderRgb = hslToRgbStr(h, Math.min(s, 55), 28);
  const darkBorderRgb = hslToRgbStr(h, Math.min(s, 65), 78);

  return {
    id,
    name: name.trim() || '自定义主题',
    isCustom: true,
    accentHex,
    lightOrb: `radial-gradient(circle at 30% 28%, hsl(${h} 90% 96%) 0%, hsl(${h} ${s}% 76%) 46%, hsl(${h} ${s}% 44%) 100%)`,
    darkOrb: `radial-gradient(circle at 30% 28%, hsl(${h} ${s}% 66%) 0%, hsl(${h} ${Math.min(s, 60)}% 26%) 55%, hsl(${h} 45% 8%) 100%)`,
    light: {
      bg: `hsl(${h} ${Math.min(s, 36)}% 98%)`,
      bgSidebar: `hsl(${h} ${Math.min(s, 42)}% 91%)`,
      surface: `hsl(${h} 30% 99.6%)`,
      surface2: `hsl(${h} ${Math.min(s, 38)}% 95%)`,
      surfaceHover: `hsl(${h} ${Math.min(s, 40)}% 87%)`,
      surfaceActive: `hsl(${h} ${Math.min(s, 42)}% 83%)`,
      borderRgb: lightBorderRgb,
      borderBaseAlpha: 0.1,
      borderStrongAlpha: 0.18,
      text: `hsl(${h} 28% 12%)`,
      text2: `hsl(${h} 18% 36%)`,
      text3: `hsl(${h} 14% 55%)`,
      primary: `hsl(${h} ${s}% 42%)`,
      primaryHover: `hsl(${h} ${s}% 35%)`,
      onPrimary: '#ffffff',
      accent: `hsl(${h} ${s}% 44%)`,
      accentSoft: `hsla(${h}, ${s}%, 44%, 0.12)`,
      accentText: `hsl(${h} ${s}% 36%)`,
      onAccent: '#ffffff',
      channelFill: `hsla(${h}, ${s}%, 44%, 0.09)`,
      channelStroke: `hsl(${h} ${s}% 44%)`,
    },
    dark: {
      bg: `hsl(${h} 32% 7%)`,
      bgSidebar: `hsl(${h} 36% 11%)`,
      surface: `hsl(${h} 30% 11%)`,
      surface2: `hsl(${h} 28% 15%)`,
      surfaceHover: `hsl(${h} 28% 20%)`,
      surfaceActive: `hsl(${h} 30% 25%)`,
      borderRgb: darkBorderRgb,
      borderBaseAlpha: 0.11,
      borderStrongAlpha: 0.2,
      text: `hsl(${h} 25% 95%)`,
      text2: `hsl(${h} 18% 72%)`,
      text3: `hsl(${h} 14% 50%)`,
      primary: `hsl(${h} ${Math.min(s + 8, 90)}% 68%)`,
      primaryHover: `hsl(${h} ${Math.min(s + 8, 90)}% 76%)`,
      onPrimary: `hsl(${h} 32% 7%)`,
      accent: `hsl(${h} ${Math.min(s + 8, 90)}% 68%)`,
      accentSoft: `hsla(${h}, ${Math.min(s + 8, 90)}%, 68%, 0.16)`,
      accentText: `hsl(${h} ${Math.min(s + 8, 90)}% 78%)`,
      onAccent: `hsl(${h} 32% 7%)`,
      channelFill: `hsla(${h}, ${Math.min(s + 8, 90)}%, 68%, 0.14)`,
      channelStroke: `hsl(${h} ${Math.min(s + 8, 90)}% 68%)`,
    },
  };
}

const CHAT_WIDTH_MAP: Record<ChatWidthPref, string> = {
  compact: '620px',
  comfortable: '740px',
  wide: '900px',
  full: '100%',
};

const FONT_SIZE_MAP: Record<FontSizePref, string> = {
  sm: '13px',
  md: '14px',
  lg: '15px',
};

export function applyAppearanceToDOM(
  prefs: AppearancePrefs,
  resolvedTheme: 'light' | 'dark',
  allThemes: ThemePreset[]
): void {
  const preset = allThemes.find((t) => t.id === prefs.themeId) || PRESET_THEMES[0];
  const p = resolvedTheme === 'dark' ? preset.dark : preset.light;
  const contrastFactor = Math.max(0.75, Math.min(1.4, prefs.contrast / 100));
  const borderAlpha = Math.min(0.45, +(p.borderBaseAlpha * contrastFactor).toFixed(3));
  const borderStrongAlpha = Math.min(0.65, +(p.borderStrongAlpha * contrastFactor).toFixed(3));
  const glassPct = Math.max(55, Math.min(100, prefs.glassOpacity));

  const root = document.documentElement;
  root.dataset.theme = resolvedTheme;
  root.dataset.colorTheme = preset.id;
  document.body.dataset.theme = resolvedTheme;
  document.body.dataset.colorTheme = preset.id;

  const vars: Record<string, string> = {
    '--bg': p.bg,
    '--bg-sidebar': p.bgSidebar,
    '--surface': p.surface,
    '--surface-2': p.surface2,
    '--surface-hover': p.surfaceHover,
    '--surface-active': p.surfaceActive,
    '--border': `rgba(${p.borderRgb}, ${borderAlpha})`,
    '--border-strong': `rgba(${p.borderRgb}, ${borderStrongAlpha})`,
    '--text': p.text,
    '--text-2': p.text2,
    '--text-3': p.text3,
    '--text-inverse': p.onPrimary,
    '--primary': p.primary,
    '--primary-hover': p.primaryHover,
    '--accent': p.accent,
    '--accent-soft': p.accentSoft,
    '--accent-text': p.accentText,
    '--on-accent': p.onAccent,
    '--channel-fill': p.channelFill,
    '--channel-stroke': p.channelStroke,
    '--chat-max': CHAT_WIDTH_MAP[prefs.chatWidth] || '740px',
    '--fs-base': FONT_SIZE_MAP[prefs.fontSize] || '14px',
    '--glass-surface': `color-mix(in srgb, ${p.surface} ${glassPct}%, transparent)`,
    '--glass-bg': `color-mix(in srgb, ${p.bg} ${glassPct}%, transparent)`,
  };

  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

export function loadSavedAppearance(): AppearancePrefs {
  try {
    const raw = localStorage.getItem('fc-appearance-v2');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppearancePrefs>;
      return {
        colorScheme:
          parsed.colorScheme === 'light' || parsed.colorScheme === 'dark' || parsed.colorScheme === 'system'
            ? parsed.colorScheme
            : DEFAULT_APPEARANCE.colorScheme,
        themeId: typeof parsed.themeId === 'string' && parsed.themeId ? parsed.themeId : DEFAULT_APPEARANCE.themeId,
        contrast:
          typeof parsed.contrast === 'number' && parsed.contrast >= 80 && parsed.contrast <= 130
            ? parsed.contrast
            : DEFAULT_APPEARANCE.contrast,
        glassOpacity:
          typeof parsed.glassOpacity === 'number' && parsed.glassOpacity >= 55 && parsed.glassOpacity <= 100
            ? parsed.glassOpacity
            : DEFAULT_APPEARANCE.glassOpacity,
        chatWidth:
          parsed.chatWidth === 'compact' ||
          parsed.chatWidth === 'comfortable' ||
          parsed.chatWidth === 'wide' ||
          parsed.chatWidth === 'full'
            ? parsed.chatWidth
            : DEFAULT_APPEARANCE.chatWidth,
        fontSize:
          parsed.fontSize === 'sm' || parsed.fontSize === 'md' || parsed.fontSize === 'lg'
            ? parsed.fontSize
            : DEFAULT_APPEARANCE.fontSize,
      };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_APPEARANCE };
}

export function loadCustomThemes(): ThemePreset[] {
  try {
    const raw = localStorage.getItem('fc-custom-themes-v1');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { id: string; name: string; accentHex: string }[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.accentHex === 'string')
      .map((item) => buildCustomTheme(item.id, item.name || '自定义主题', item.accentHex));
  } catch {
    return [];
  }
}

export function saveCustomThemes(themes: ThemePreset[]): void {
  const minimal = themes
    .filter((t) => t.isCustom)
    .map((t) => ({ id: t.id, name: t.name, accentHex: t.accentHex }));
  localStorage.setItem('fc-custom-themes-v1', JSON.stringify(minimal));
}
