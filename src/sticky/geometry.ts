export type DockState = 'collapsed' | 'idle' | 'open' | 'create';

/** Physical gap (px) between the dock's right edge and the work area's right edge. */
export const EDGE_GAP_PX = 0;
/** Logical width of the collapsed edge handle tab. */
export const COLLAPSED_W = 18;
/** Logical height of the collapsed edge handle tab. */
export const COLLAPSED_H = 68;
/** Logical width of the always-visible bookmark tab column in idle. */
export const DOCK_COL_W = 46;
/** Logical window width budget left of the 26px right-side action area in open/create. */
export const NOTE_W = 360;
/** Fixed logical height of the open/create note sheet (strictly 250px). */
export const NOTE_PAD_H = 250;
/** Height of a single bookmark note tab. */
export const TAB_H = 94;
/** Vertical overlap (px) between consecutive bookmark tabs. */
export const TAB_OVERLAP = 8;
/** Height of the compact +N overflow bookmark. */
export const OVERFLOW_TAB_H = 52;

/** Height carved out at the bottom of the column for the new note + collapse action buttons. */
export const PLUS_ZONE_H = 70;
/** Vertical top/bottom padding buffer for the dock column. */
export const DOCK_PAD_V = 16;
/** Maximum visible tabs shown in the idle dock strip. */
export const MAX_VISIBLE_TABS = 5;

export interface DockAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

/** A physical rect + the pinned right edge (for the tween's keep-edge-left-follows-width). */
export interface DockRectP {
  xP: number;
  yP: number;
  wP: number;
  hP: number;
  rightPhys: number;
}

/**
 * Logical window height: collapsed hugs the mini handle tab; idle hugs the bookmark-tab stack;
 * open/create use a fixed note-sheet height independent of tab count.
 */
export function dockHeightFor(state: DockState, nRows: number, workAreaLogicalH: number, activeIdx: number = 0): number {
  if (state === 'collapsed') {
    return COLLAPSED_H;
  }
  const maxBody = workAreaLogicalH - 2 * 8;
  const visible = Math.min(nRows, MAX_VISIBLE_TABS);
  const taskTabs = nRows > MAX_VISIBLE_TABS ? MAX_VISIBLE_TABS - 1 : visible;
  const tabsH =
    taskTabs === 0
      ? 0
      : TAB_H +
        Math.max(0, taskTabs - 1) * (TAB_H - TAB_OVERLAP) +
        (nRows > MAX_VISIBLE_TABS ? OVERFLOW_TAB_H - TAB_OVERLAP : 0);
  const stackH = DOCK_PAD_V + tabsH + PLUS_ZONE_H;

  // In open / create state: window height encloses both the note sheet (aligned to active tab top)
  // and the tab stack (stackH) so that neither the right column nor the note card is ever clipped.
  if (state === 'open' || state === 'create') {
    const createCardTop = nRows > MAX_VISIBLE_TABS
      ? 8 +
        (MAX_VISIBLE_TABS - 1) * (TAB_H - TAB_OVERLAP) +
        OVERFLOW_TAB_H -
        TAB_OVERLAP
      : 8 + visible * (TAB_H - TAB_OVERLAP);
    const cardTop = state === 'create'
      ? createCardTop
      : 8 + Math.max(0, activeIdx) * (TAB_H - TAB_OVERLAP);
    const cardBottom = cardTop + NOTE_PAD_H + 16;
    return Math.min(Math.max(stackH, cardBottom), maxBody);
  }
  return Math.min(Math.max(64, stackH), maxBody);
}

export function dockLayout(anchor: DockAnchor, state: DockState, nRows: number, activeIdx: number = 0): DockRectP {
  const s = anchor.scaleFactor || 1;
  const loX = anchor.x / s;
  const loY = anchor.y / s;
  const loW = anchor.width / s;
  const loH = anchor.height / s;

  // Empty idle reuses the collapsed handle geometry so expanding only swaps controls.
  const compactIdle = state === 'idle' && nRows === 0;
  const compactCreate = state === 'create' && nRows === 0;

  // Logical width by state: collapsed and empty idle need only the 18px edge handle;
  // non-empty idle keeps the color column, while open/create add the note sheet.
  const wLog =
    state === 'collapsed' || compactIdle
      ? COLLAPSED_W
      : state === 'idle'
      ? DOCK_COL_W
      : Math.min(DOCK_COL_W + NOTE_W, loW);

  // Logical height by state.
  const hLog = compactIdle ? COLLAPSED_H : dockHeightFor(state, nRows, loH, activeIdx);

  // Pin the window top yP to the idle rest pose top position so the window
  // and the right tabs column NEVER jump vertically when opening, while clamping
  // bottom edge inside the monitor work area so the note sheet never clips below taskbar.
  const idleHLog = dockHeightFor('idle', nRows, loH);
  const cyLog = loY + loH / 2;
  const idleHP = Math.max(1, Math.round(idleHLog * s));
  const hP = Math.max(1, Math.round(hLog * s));
  const waTopP = Math.round(loY * s);
  const waBottomP = Math.round((loY + loH) * s);
  const rawYP =
    state === 'collapsed' || compactIdle || compactCreate
      ? Math.round(cyLog * s - Math.round(COLLAPSED_H * s) / 2)
      : Math.round(cyLog * s - idleHP / 2);
  const yP = Math.max(waTopP, Math.min(rawYP, Math.max(waTopP, waBottomP - hP)));

  // Physical right edge pinned; left edge follows width.
  const wP = Math.max(1, Math.round(wLog * s));
  const rightPhys = Math.round((loX + loW) * s) - EDGE_GAP_PX;
  const xP = rightPhys - wP;

  return { xP, yP, wP, hP, rightPhys };
}

