export interface MenuItem {
  id: string;
  name: string;
  desc?: string;
  icon: string;
  cmd?: string;
  titlePattern?: string;
}

export interface AppEntry {
  id: string;
  name: string;
  desc: string;
  icon: string;
}

export interface Category {
  name: string;
  icon: string;
  apps: AppEntry[];
}

export interface SuggestedApp {
  id: string;
  name: string;
  isSuite?: boolean;
  primary?: boolean;
}

export interface InitialPopupConfig {
  enabled: boolean;
  icon?: string;
  title?: string;
  description?: string;
  hint?: string;
  suggestedApps?: SuggestedApp[];
}

export interface WMConfig {
  initialPopup?: InitialPopupConfig;
  menu: MenuItem[];
  allApplications: Category[];
}

export const defaultWMConfig: WMConfig = {
  initialPopup: {
    enabled: true,
    icon: '🧪',
    title: 'X11 Test Harness & Application Suite',
    description: 'X11 display server listening on DISPLAY=:10. Choose an application or launch the full sanity suite.',
    hint: './scripts/app-harness.sh suite',
    suggestedApps: [
      { id: 'suite', name: '🚀 Run Sanity Suite (5 Apps)', isSuite: true, primary: true },
      { id: 'xterm', name: '📟 xterm' },
      { id: 'xgc', name: '🎨 xgc' },
    ],
  },
  menu: [
    { id: 'xterm', name: 'term', desc: 'Terminal Emulator', icon: '📟', titlePattern: 'xterm' },
    { id: 'xclock', name: 'clock', desc: 'Analog Clock', icon: '🕒', titlePattern: 'xclock' },
    { id: 'xeyes', name: 'eyes', desc: 'SHAPE Follower', icon: '👀', titlePattern: 'xeyes' },
    { id: 'oneko', name: 'neko', desc: 'Desktop Cat', icon: '🐱', titlePattern: 'oneko' },
    { id: 'xcalc', name: 'calc', desc: 'Calculator', icon: '🔢', titlePattern: 'xcalc|calculator' },
    { id: 'xgc', name: 'xgc', desc: 'Graphics Benchmark', icon: '🎨', titlePattern: 'xgc' },
    { id: 'wine_mine', name: 'mine', desc: 'Minesweeper', icon: '💣', titlePattern: 'mine' },
    { id: 'wine_notepad', name: 'note', desc: 'Notepad', icon: '📄', titlePattern: 'notepad' },
    { id: 'tk_demo', name: 'tk', desc: 'Tcl/Tk Studio', icon: '🪶', titlePattern: 'wish|tk' },
    { id: 'onlyoffice', name: 'office', desc: 'ONLYOFFICE Desktop Editors', icon: '📊', titlePattern: 'onlyoffice|document|spreadsheet|presentation' },
  ],
  allApplications: [
    {
      name: 'Terminal & CLI',
      icon: '📟',
      apps: [
        { id: 'xterm', name: 'xterm', desc: 'VT100 terminal with subwindow keyboard routing', icon: '📟' },
        { id: 'top', name: 'top (xterm)', desc: 'Real-time terminal process monitor', icon: '📊' },
        { id: 'mc', name: 'mc (xterm)', desc: 'Midnight Commander dual-pane visual manager', icon: '📁' },
      ],
    },
    {
      name: 'Graphics & Benchmarks',
      icon: '🎨',
      apps: [
        { id: 'xgc', name: 'xgc', desc: 'X11 Graphics Capabilities benchmark & interactive lab', icon: '🎨' },
        { id: 'xlogo', name: 'xlogo', desc: 'Classic vector polygon and line rendering test', icon: '✖️' },
        { id: 'oneko', name: 'oneko', desc: 'Interactive pointer-chasing cat animation', icon: '🐱' },
      ],
    },
    {
      name: 'Clocks & System Monitors',
      icon: '🕒',
      apps: [
        { id: 'xclock', name: 'xclock', desc: 'Analog clock with ticking second hand & expose loops', icon: '🕒' },
        { id: 'xclock-dig', name: 'xclock (Digital)', desc: 'Digital clock with 1s update cycle', icon: '⏱️' },
        { id: 'xload', name: 'xload', desc: 'Real-time CPU system load graph', icon: '📈' },
        { id: 'xosview', name: 'xosview', desc: 'Multimeter system load and memory meter', icon: '🖥️' },
      ],
    },
    {
      name: 'Athena Widgets & Tools',
      icon: '🧮',
      apps: [
        { id: 'xcalc', name: 'xcalc', desc: 'Athena scientific calculator with 40-button matrix', icon: '🔢' },
        { id: 'xedit', name: 'xedit', desc: 'Athena multiline text editor with menus', icon: '📝' },
        { id: 'xeyes', name: 'xeyes', desc: 'Non-rectangular mouse follower with SHAPE extension', icon: '👀' },
        { id: 'xmessage', name: 'xmessage', desc: 'Modal popup dialog with Athena label and button', icon: '💬' },
      ],
    },
    {
      name: 'Tcl/Tk Toolkits',
      icon: '🪶',
      apps: [
        { id: 'tk_demo', name: 'Tcl/Tk Studio', desc: 'Interactive Tk 8.6 demo with buttons, live entry, and canvas', icon: '🪶' },
        { id: 'wish', name: 'wish', desc: 'Interactive Tcl/Tk windowing shell', icon: '🐚' },
      ],
    },
    {
      name: 'Office & Productivity',
      icon: '📊',
      apps: [
        { id: 'onlyoffice', name: 'ONLYOFFICE', desc: 'ONLYOFFICE Desktop Editors (Docs, Sheets, Slides, PDF)', icon: '📊' },
      ],
    },
    {
      name: 'Wine Windows Apps',
      icon: '🍷',
      apps: [
        { id: 'wine_mine', name: 'Minesweeper', desc: 'Classic Windows Minesweeper (winemine.exe)', icon: '💣' },
        { id: 'wine_notepad', name: 'Notepad', desc: 'Windows Notepad multiline text editor (notepad.exe)', icon: '📄' },
        { id: 'wine_wordpad', name: 'Wordpad', desc: 'Windows Wordpad rich text editor (wordpad.exe)', icon: '📝' },
        { id: 'wine_regedit', name: 'Registry Editor', desc: 'Windows Registry Editor (regedit.exe)', icon: '🗃️' },
        { id: 'wine_cfg', name: 'Wine Config', desc: 'Wine graphical configuration control panel (winecfg.exe)', icon: '⚙️' },
        { id: 'wine_file', name: 'Wine File', desc: 'Windows Explorer / File Manager (winefile.exe)', icon: '🗂️' },
      ],
    },
    {
      name: 'Inspection & Events',
      icon: '🔍',
      apps: [
        { id: 'xev', name: 'xev', desc: 'Live event snooper tracking mouse/key wire packets', icon: '⌨️' },
        { id: 'xdpyinfo', name: 'xdpyinfo', desc: 'Queries display visuals, depths, and extensions', icon: 'ℹ️' },
        { id: 'xlsclients', name: 'xlsclients', desc: 'Lists currently connected X11 clients', icon: '📋' },
      ],
    },
  ],
};

export async function loadWMConfig(configUrl?: string, apiBase = ''): Promise<WMConfig> {
  const base = apiBase.replace(/\/+$/, '');
  const candidates = configUrl
    ? [configUrl]
    : [`${base}/config.json`, `${base}/wm-config.json`];
  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        return {
          initialPopup: data.initialPopup ?? defaultWMConfig.initialPopup,
          menu: Array.isArray(data.menu) ? data.menu : defaultWMConfig.menu,
          allApplications: Array.isArray(data.allApplications)
            ? data.allApplications
            : Array.isArray(data.categories)
              ? data.categories
              : defaultWMConfig.allApplications,
        };
      }
    } catch {
      // Continue to next candidate or fallback
    }
  }
  return defaultWMConfig;
}
