export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  timeText: string;
  category?: string;
  startTime?: string;
  dueDate?: string;
  priority?: number;
  completedAt?: string;
  gitUrl?: string;
  description?: string;
  color?: string;
}

/**
 * A free-form note. Unlike a Todo it has no schedule, priority or completion
 * state: it is just something you want to remember. It can be converted into a
 * Todo, in which case `convertedTodoId` points at the created task.
 */
export interface Note {
  id: string;
  title: string;
  content: string;
  color?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  convertedTodoId?: string;
  convertedAt?: string;
}