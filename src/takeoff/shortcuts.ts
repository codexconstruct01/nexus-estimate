import { useSyncExternalStore } from 'react';

export type ToolAction = 'select' | 'pan' | 'area' | 'rectangle' | 'linear' | 'count' | 'dimension' | 'text' | 'callout' | 'note' | 'highlighter' | 'cutout' | 'split' | 'viewport' | 'zoomArea' | 'scale' | 'space' | 'cloud' | 'arrow' | 'box' | 'ellipse';
export type ToggleAction = 'legend' | 'labels' | 'snap' | 'ortho' | 'spaces';
export type CommandAction = 'undo' | 'redo' | 'copy' | 'cut' | 'paste' | 'pasteInPlace' | 'selectAll' | 'delete' | 'escape' | 'finish' | 'help' | 'quickCalc' | 'search' | 'fit' | 'zoom100' | 'zoomIn' | 'zoomOut' | 'nextPage' | 'prevPage' | 'layout' | 'splitView'
  | 'nudgeLeft' | 'nudgeRight' | 'nudgeUp' | 'nudgeDown' | 'nudgeLeftBig' | 'nudgeRightBig' | 'nudgeUpBig' | 'nudgeDownBig';
export type ShortcutAction = ToolAction | ToggleAction | CommandAction;

export const ACTION_LABELS: Record<ShortcutAction, string> = {
  select: 'Select', pan: 'Pan', area: 'Area (polygon)', rectangle: 'Rectangle area', linear: 'Linear', count: 'Count',
  dimension: 'Dimension', text: 'Text', callout: 'Callout', note: 'Note', highlighter: 'Highlighter', cutout: 'Cut-out (deduct)',
  split: 'Split line', viewport: 'Scale viewport', zoomArea: 'Zoom to area', scale: 'Set scale', space: 'Space (named region)', spaces: 'Toggle spaces',
  cloud: 'Revision cloud', arrow: 'Arrow', box: 'Box markup', ellipse: 'Ellipse markup',
  legend: 'Toggle legend', labels: 'Toggle mark labels', snap: 'Toggle snapping', ortho: 'Toggle angle lock',
  undo: 'Undo', redo: 'Redo', copy: 'Copy', cut: 'Cut', paste: 'Paste', pasteInPlace: 'Paste in place', selectAll: 'Select all',
  delete: 'Delete selection', escape: 'Cancel / deselect', finish: 'Finish shape', help: 'Show shortcuts', quickCalc: 'Quick calculator',
  search: 'Search page', fit: 'Fit page to view', zoom100: 'Zoom to 100%', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
  nextPage: 'Next page', prevPage: 'Previous page', layout: 'Cycle panel layout', splitView: 'Toggle split view',
  nudgeLeft: 'Nudge selection left', nudgeRight: 'Nudge selection right', nudgeUp: 'Nudge selection up', nudgeDown: 'Nudge selection down',
  nudgeLeftBig: 'Nudge selection left ×10', nudgeRightBig: 'Nudge selection right ×10', nudgeUpBig: 'Nudge selection up ×10', nudgeDownBig: 'Nudge selection down ×10',
};

export const CUSTOMIZABLE: (ToolAction | ToggleAction)[] = [
  'select', 'pan', 'area', 'rectangle', 'linear', 'count', 'dimension', 'text', 'callout', 'note', 'highlighter', 'cutout', 'split',
  'viewport', 'zoomArea', 'scale', 'space', 'cloud', 'arrow', 'box', 'ellipse', 'legend', 'labels', 'snap', 'ortho', 'spaces',
];

export const DEFAULT_KEYS: Record<ToolAction | ToggleAction, string> = {
  select: 'v', pan: 'p', area: 'a', rectangle: 'd', linear: 'l', count: 'c', dimension: 'm', text: 't', callout: 'o', note: 'n',
  highlighter: 'h', cutout: 'x', split: 's', viewport: 'r', zoomArea: 'z', scale: 'k', legend: 'g', labels: '\\', snap: ';', ortho: "'",
  space: 'e', spaces: 'j', cloud: 'q', arrow: 'w', box: 'b', ellipse: 'i',
};

const STORAGE_KEY = 'ne.keymap';
type Keys = Record<ToolAction | ToggleAction, string>;

/** Fixed (non-rebindable) keys. Matched with Ctrl = Ctrl or Cmd. */
interface Combo { key: string; ctrl: boolean; shift?: boolean }
const FIXED: { action: CommandAction; combos: Combo[]; label: string }[] = [
  { action: 'undo', combos: [{ key: 'z', ctrl: true, shift: false }], label: 'Ctrl+Z' },
  { action: 'redo', combos: [{ key: 'y', ctrl: true }, { key: 'z', ctrl: true, shift: true }], label: 'Ctrl+Y' },
  { action: 'copy', combos: [{ key: 'c', ctrl: true }], label: 'Ctrl+C' },
  { action: 'cut', combos: [{ key: 'x', ctrl: true }], label: 'Ctrl+X' },
  { action: 'paste', combos: [{ key: 'v', ctrl: true, shift: false }], label: 'Ctrl+V' },
  { action: 'pasteInPlace', combos: [{ key: 'v', ctrl: true, shift: true }], label: 'Ctrl+Shift+V' },
  { action: 'selectAll', combos: [{ key: 'a', ctrl: true }], label: 'Ctrl+A' },
  { action: 'quickCalc', combos: [{ key: 'k', ctrl: true }], label: 'Ctrl+K' },
  { action: 'search', combos: [{ key: 'f', ctrl: true }], label: 'Ctrl+F' },
  { action: 'fit', combos: [{ key: '0', ctrl: true }], label: 'Ctrl+0' },
  { action: 'zoom100', combos: [{ key: '1', ctrl: true }], label: 'Ctrl+1' },
  { action: 'zoomIn', combos: [{ key: '=', ctrl: true }, { key: '+', ctrl: true }], label: 'Ctrl+=' },
  { action: 'zoomOut', combos: [{ key: '-', ctrl: true }], label: 'Ctrl+-' },
  { action: 'nextPage', combos: [{ key: 'arrowright', ctrl: true }, { key: 'pagedown', ctrl: false }], label: 'Ctrl+Right' },
  { action: 'prevPage', combos: [{ key: 'arrowleft', ctrl: true }, { key: 'pageup', ctrl: false }], label: 'Ctrl+Left' },
  { action: 'layout', combos: [{ key: 'l', ctrl: true }], label: 'Ctrl+L' },
  { action: 'splitView', combos: [{ key: '\\', ctrl: true }], label: 'Ctrl+\\' },
  { action: 'delete', combos: [{ key: 'delete', ctrl: false }, { key: 'backspace', ctrl: false }], label: 'Delete' },
  { action: 'escape', combos: [{ key: 'escape', ctrl: false }], label: 'Esc' },
  { action: 'finish', combos: [{ key: 'enter', ctrl: false }], label: 'Enter' },
  { action: 'help', combos: [{ key: '?', ctrl: false }], label: 'Shift+?' },
  // Arrow keys move the selected marks 1 screen pixel; Shift+arrow 10 (Ctrl+arrow stays page turning).
  { action: 'nudgeLeft', combos: [{ key: 'arrowleft', ctrl: false, shift: false }], label: '←' },
  { action: 'nudgeRight', combos: [{ key: 'arrowright', ctrl: false, shift: false }], label: '→' },
  { action: 'nudgeUp', combos: [{ key: 'arrowup', ctrl: false, shift: false }], label: '↑' },
  { action: 'nudgeDown', combos: [{ key: 'arrowdown', ctrl: false, shift: false }], label: '↓' },
  { action: 'nudgeLeftBig', combos: [{ key: 'arrowleft', ctrl: false, shift: true }], label: 'Shift+←' },
  { action: 'nudgeRightBig', combos: [{ key: 'arrowright', ctrl: false, shift: true }], label: 'Shift+→' },
  { action: 'nudgeUpBig', combos: [{ key: 'arrowup', ctrl: false, shift: true }], label: 'Shift+↑' },
  { action: 'nudgeDownBig', combos: [{ key: 'arrowdown', ctrl: false, shift: true }], label: 'Shift+↓' },
];
const DIGITS: Record<string, ToolAction> = { '1': 'linear', '2': 'count', '3': 'area', '4': 'select' };

function load(): Keys {
  const keys = { ...DEFAULT_KEYS };
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    for (const a of CUSTOMIZABLE) if (typeof raw[a] === 'string' && (raw[a] as string).length > 0) keys[a] = raw[a] as string;
  } catch { /* ignore */ }
  return keys;
}

let current: Keys = load();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => current;
function persist() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* ignore */ }
}

const norm = (k: string) => (k.length === 1 ? k.toLowerCase() : k.toLowerCase());

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function resolve(e: KeyboardEvent, keys: Keys): ShortcutAction | null {
  if (isTyping(e.target)) return null;
  if (e.altKey) return null;
  const k = norm(e.key);
  const ctrl = e.ctrlKey || e.metaKey;
  for (const f of FIXED) {
    for (const c of f.combos) {
      if (c.key !== k || c.ctrl !== ctrl) continue;
      if (c.shift !== undefined && c.shift !== e.shiftKey) continue;
      return f.action;
    }
  }
  if (ctrl) return null;
  if (DIGITS[k] && !e.shiftKey) return DIGITS[k];
  for (const a of CUSTOMIZABLE) if (norm(keys[a]) === k) return a;
  return null;
}

function setKeyImpl(action: ToolAction | ToggleAction, key: string): string | null {
  const k = norm(key);
  if (k.length !== 1) return 'Use a single character key.';
  if (DIGITS[k]) return `"${key}" is reserved for ${ACTION_LABELS[DIGITS[k]]}.`;
  if (k === '?') return '"?" is reserved for the shortcuts list.';
  for (const a of CUSTOMIZABLE) if (a !== action && norm(current[a]) === k) return `"${key.toUpperCase()}" is already used by ${ACTION_LABELS[a]}.`;
  current = { ...current, [action]: k };
  persist(); emit();
  return null;
}

function resetImpl() {
  current = { ...DEFAULT_KEYS };
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  emit();
}

const pretty = (k: string) => (k.length === 1 ? k.toUpperCase() : k);

export function keyLabelFor(action: ShortcutAction, keys: Keys = current): string {
  if ((CUSTOMIZABLE as string[]).includes(action)) return pretty(keys[action as ToolAction | ToggleAction]);
  return FIXED.find((f) => f.action === action)?.label ?? '';
}

export function useKeymap(): {
  keys: Keys;
  actionFor(e: KeyboardEvent): ShortcutAction | null;
  setKey(action: ToolAction | ToggleAction, key: string): string | null;
  reset(): void;
  keyLabel(action: ShortcutAction): string;
} {
  const keys = useSyncExternalStore(subscribe, snapshot);
  return {
    keys,
    actionFor: (e) => resolve(e, keys),
    setKey: setKeyImpl,
    reset: resetImpl,
    keyLabel: (a) => keyLabelFor(a, keys),
  };
}
