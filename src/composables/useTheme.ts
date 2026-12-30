import { ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { EVENTS, type ThemeChangedPayload } from '../events';

const themeMode = ref(localStorage.getItem('themeMode') || 'dark');
const primaryColor = ref(localStorage.getItem('primaryColor') || '#10b981');

export function useTheme() {

  const themeColors = [
    '#10b981', // Emerald (翡翠绿)
    '#ec4899', // Pink (玫瑰粉)
    '#3b82f6', // Blue (经典蓝)
    '#f59e0b', // Amber (琥珀橙)
  ];

  const getIsDark = () => {
    if (themeMode.value === 'dark') return true;
    if (themeMode.value === 'light') return false;
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  };

  const applyTheme = () => {
    if (getIsDark()) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    document.documentElement.style.setProperty('--primary-color', primaryColor.value);
  };

  const broadcastTheme = () => {
    const payload: ThemeChangedPayload = {
      themeMode: themeMode.value,
      primaryColor: primaryColor.value,
      isDark: getIsDark(),
    };
    emit(EVENTS.themeChanged, payload).catch((e) => {
      console.warn('Failed to broadcast theme change:', e);
    });
  };

  const applyExternalTheme = (payload: ThemeChangedPayload) => {
    themeMode.value = payload.themeMode;
    primaryColor.value = payload.primaryColor;
    localStorage.setItem('themeMode', payload.themeMode);
    localStorage.setItem('primaryColor', payload.primaryColor);
    document.documentElement.classList.toggle('dark', payload.isDark);
    document.documentElement.style.setProperty('--primary-color', payload.primaryColor);
  };

  const saveSettingsToBackend = async () => {
    try {
      const data = JSON.stringify({
        themeMode: themeMode.value,
        primaryColor: primaryColor.value
      });
      await invoke('save_settings', { data });
    } catch (e) {
      console.error('Failed to save settings:', e);
    }
  };

  const initTheme = async () => {
    try {
      const data: string = await invoke('load_settings');
      const parsed = JSON.parse(data);
      if (parsed.themeMode) {
        themeMode.value = parsed.themeMode;
        localStorage.setItem('themeMode', parsed.themeMode);
      }
      if (parsed.primaryColor) {
        primaryColor.value = parsed.primaryColor;
        localStorage.setItem('primaryColor', parsed.primaryColor);
      }
    } catch (e) {
      console.error('Failed to load settings:', e);
    }
    applyTheme();
  };

  const setThemeMode = (mode: string) => {
    themeMode.value = mode;
    localStorage.setItem('themeMode', mode);
    applyTheme();
    broadcastTheme();
    saveSettingsToBackend();
  };

  const setPrimaryColor = (color: string) => {
    primaryColor.value = color;
    localStorage.setItem('primaryColor', color);
    applyTheme();
    broadcastTheme();
    saveSettingsToBackend();
  };

  return {
    themeMode,
    primaryColor,
    themeColors,
    applyTheme,
    applyExternalTheme,
    initTheme,
    setThemeMode,
    setPrimaryColor
  };
}

// 监听系统深色/浅色模式切换
if (typeof window !== 'undefined' && window.matchMedia) {
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const handleSystemThemeChange = () => {
    if (themeMode.value === 'system') {
      const isDark = mediaQuery.matches;
      document.documentElement.classList.toggle('dark', isDark);
      const payload: ThemeChangedPayload = {
        themeMode: themeMode.value,
        primaryColor: primaryColor.value,
        isDark,
      };
      emit(EVENTS.themeChanged, payload).catch(() => {});
    }
  };
  if (mediaQuery.addEventListener) {
    mediaQuery.addEventListener('change', handleSystemThemeChange);
  } else if ((mediaQuery as any).addListener) {
    (mediaQuery as any).addListener(handleSystemThemeChange);
  }
}
