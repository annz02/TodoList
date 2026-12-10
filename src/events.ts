export const EVENTS = {
  todosChanged: 'todos-changed',
  notesChanged: 'notes-changed',
  jumpToTask: 'jump-to-task',
  jumpToNote: 'jump-to-note',
  stickyVisibilityChanged: 'sticky-visibility-changed',
  collapseSticky: 'collapse-sticky-state',
  themeChanged: 'theme-changed',
} as const;

export type TodosChangedPayload = { source: 'main' | 'sticky' };

export type NotesChangedPayload = { source: 'main' | 'sticky' };

export type JumpToTaskPayload = { taskId: string };

export type JumpToNotePayload = { noteId: string };

export type ThemeChangedPayload = {
  themeMode: string;
  primaryColor: string;
  isDark: boolean;
};
