export interface PaperTheme {
  id: string;
  name: string;
  bg: string;
  chip: string;
}

export const NOTY_PALETTE: PaperTheme[] = [
  {
    id: 'green',
    name: '薄荷绿',
    bg: '#9FE3C5',
    chip: '#10B981',
  },
  {
    id: 'pink',
    name: '玫瑰粉',
    bg: '#F9B7CA',
    chip: '#EC4899',
  },
  {
    id: 'sand',
    name: '沙色金',
    bg: '#E7D4AA',
    chip: '#B45309',
  },
  {
    id: 'blue',
    name: '经典蓝',
    bg: '#B8DCFB',
    chip: '#3B82F6',
  },
  {
    id: 'amber',
    name: '蜜桃橙',
    bg: '#FBC396',
    chip: '#F59E0B',
  },
];

/** Semantic category → palette id. Only exact category names are mapped. */
const CATEGORY_THEME_MAP: Record<string, string> = {
  工作: 'blue',
  开发: 'green',
  学习: 'amber',
  生活: 'pink',
};

/** Resolve a known semantic category to its palette theme; returns null otherwise. */
export function getCategoryTheme(category?: string): PaperTheme | null {
  if (!category) return null;
  const id = CATEGORY_THEME_MAP[category.trim().toLowerCase()];
  if (!id) return null;
  return NOTY_PALETTE.find((p) => p.id === id) ?? null;
}

/** Match an explicit color value (palette id or legacy hex); returns null when unknown. */
export function matchPaperTheme(color?: string): PaperTheme | null {
  if (!color) return null;
  const query = color.trim().toLowerCase();
  const byId = NOTY_PALETTE.find((p) => p.id === query);
  if (byId) return byId;
  const byHex = NOTY_PALETTE.find(
    (p) => p.bg.toLowerCase() === query || p.chip.toLowerCase() === query,
  );
  if (byHex) return byHex;
  if (query === '#e7dbb8') return NOTY_PALETTE[2]; // legacy sand hex
  return null;
}

export function getPaperTheme(color?: string): PaperTheme {
  return matchPaperTheme(color) ?? NOTY_PALETTE[1]; // Default Pink
}

/** Known category → its palette style; null lets callers fall back to the theme color. */
export function getCategoryStyle(name?: string) {
  const theme = getCategoryTheme(name);
  if (!theme) return null;
  return {
    bg: theme.bg,
    text: '#1E293B',
    border: 'rgba(0,0,0,0.1)',
    darkBg: theme.bg,
    darkText: '#1E293B',
    darkBorder: 'rgba(0,0,0,0.1)',
  };
}
