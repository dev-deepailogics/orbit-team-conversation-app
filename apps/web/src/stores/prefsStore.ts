import { create } from 'zustand';

// Per-device UI preferences, kept in localStorage.
const KEY = 'orbit_prefs';

export interface TodoPos {
  x: number;
  y: number;
}

interface Prefs {
  showTodoButton: boolean;
  todoPos: TodoPos | null; // null = default (right edge, vertically centred)
  botsInMessages: boolean; // bot messages also show in the Messages tab (they always have their own Bots tab)
}

interface PrefsState extends Prefs {
  setShowTodoButton: (v: boolean) => void;
  setTodoPos: (p: TodoPos | null) => void;
  setBotsInMessages: (v: boolean) => void;
}

const DEFAULTS: Prefs = { showTodoButton: true, todoPos: null, botsInMessages: false };

function read(): Prefs {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(KEY) : null;
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

function write({ showTodoButton, todoPos, botsInMessages }: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ showTodoButton, todoPos, botsInMessages }));
  } catch {
    /* storage unavailable */
  }
}

export const usePrefsStore = create<PrefsState>((set, get) => ({
  ...DEFAULTS,
  setShowTodoButton: (showTodoButton) => {
    set({ showTodoButton });
    write(get());
  },
  setTodoPos: (todoPos) => {
    set({ todoPos });
    write(get());
  },
  setBotsInMessages: (botsInMessages) => {
    set({ botsInMessages });
    write(get());
  },
}));

// Hydrate after mount so server and client first renders match.
export function hydratePrefs() {
  usePrefsStore.setState(read());
}
