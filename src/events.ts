export const EVENTS = {
  todosChanged: 'todos-changed',
  jumpToTask: 'jump-to-task',
  stickyVisibilityChanged: 'sticky-visibility-changed',
  collapseSticky: 'collapse-sticky-state',
  themeChanged: 'theme-changed',
} as const;

export type TodosChangedPayload = { source: 'main' | 'sticky' };

export type JumpToTaskPayload = { taskId: string };

export type ThemeChangedPayload = {
  themeMode: string;
  primaryColor: string;
  isDark: boolean;
};

