/**
 * PropPanel — the bottom-left palette (DOM, not WebGPU: text stays crisp and
 * costs no pipeline).
 *
 * Layout mirrors the convention every level editor uses: category tabs on top,
 * a grid of cards, the current selection and its facing in the footer. Cards
 * are built from the catalog, so adding a resource is a catalog entry, not a
 * UI change.
 */
import type { PropKind, PropGroup } from './PropCatalog';

const GROUP_ZH: Record<PropGroup, string> = {
  tree: '树木',
  shrub: '灌木',
  stone: '石头',
  building: '建筑',
};

const GROUP_TINT: Record<PropGroup, string> = {
  tree: 'rgba(86, 160, 92, 0.45)',
  shrub: 'rgba(120, 170, 96, 0.42)',
  stone: 'rgba(150, 148, 140, 0.45)',
  building: 'rgba(190, 130, 70, 0.45)',
};

export interface PropPanel {
  setVisible(on: boolean): void;
  select(kindId: string | null): void;
  selected(): string | null;
  setStatus(text: string): void;
  setYaw(deg: number): void;
  setSpeed(v: number): void;
  setCount(n: number, cap: number): void;
  onSelect(fn: (kindId: string) => void): void;
  onBake(fn: () => void): void;
  onClear(fn: () => void): void;
  onExit(fn: () => void): void;
  /** 「编辑固化布局」 / 「回到游戏渲染」 — one click, one reload. */
  onEditBaked(fn: () => void): void;
  /**
   * Show the baked-layout button. `count` = records on disk; `editBoot` = this
   * page already booted with `?props=edit`.
   */
  setBaked(count: number, editBoot: boolean): void;
}

const CSS = `
.edp-root {
  position: fixed; left: 14px; bottom: 14px; z-index: 18;
  width: 372px; max-height: 336px; display: none; flex-direction: column;
  background: rgba(10, 16, 21, 0.9); border: 1px solid rgba(255, 207, 107, 0.22);
  border-radius: 12px; box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
  font-size: 12px; color: var(--ink); backdrop-filter: blur(6px);
  overflow: hidden; user-select: none;
}
.edp-root.on { display: flex; }
.edp-head {
  display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.edp-title { font-weight: 700; letter-spacing: 0.08em; color: var(--accent); }
.edp-kbd { color: var(--dim); font-size: 11px; }
.edp-x {
  margin-left: auto; background: none; border: 1px solid rgba(255,255,255,0.16);
  color: var(--dim); border-radius: 6px; cursor: pointer; font-size: 11px; padding: 2px 7px;
}
.edp-tabs { display: flex; gap: 4px; padding: 7px 10px 4px; }
.edp-tab {
  flex: 1; padding: 5px 0; text-align: center; cursor: pointer; border-radius: 6px;
  color: var(--dim); border: 1px solid transparent;
}
.edp-tab.on { color: var(--ink); border-color: rgba(255, 207, 107, 0.35); background: rgba(255, 207, 107, 0.08); }
.edp-grid {
  display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;
  padding: 6px 10px 10px; overflow-y: auto;
}
.edp-card {
  display: flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 6px 4px; border-radius: 8px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.025);
}
.edp-card:hover { border-color: rgba(255, 207, 107, 0.4); }
.edp-card.on { border-color: var(--accent); background: rgba(255, 207, 107, 0.12); }
.edp-icon { width: 34px; height: 34px; border-radius: 6px; }
.edp-name { font-size: 11px; color: var(--ink); }
.edp-foot {
  display: flex; align-items: center; gap: 10px; padding: 7px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.07); color: var(--dim); font-size: 11px;
}
.edp-status { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.edp-btn {
  padding: 4px 9px; border-radius: 6px; cursor: pointer; font: inherit;
  color: var(--ink); background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.edp-btn:hover { border-color: var(--accent); }
.edp-btn.primary { color: #14181c; background: var(--accent); border-color: var(--accent); font-weight: 600; }
`;

function styleOnce(): void {
  if (document.getElementById('edp-style')) return;
  const s = document.createElement('style');
  s.id = 'edp-style';
  s.textContent = CSS;
  document.head.appendChild(s);
}

export function createPropPanel(catalog: PropKind[]): PropPanel {
  styleOnce();
  let selectedId: string | null = null;
  let selectFn: ((id: string) => void) | null = null;

  const root = document.createElement('div');
  root.className = 'edp-root';

  const head = document.createElement('div');
  head.className = 'edp-head';
  head.innerHTML = '<span class="edp-title">资源</span>'
    + '<span class="edp-kbd">左键放置 · 翻页转向 · Del 删除 · G 退出</span>';
  const close = document.createElement('button');
  close.className = 'edp-x';
  close.textContent = '×';
  head.appendChild(close);

  const tabs = document.createElement('div');
  tabs.className = 'edp-tabs';
  const grid = document.createElement('div');
  grid.className = 'edp-grid';

  const foot = document.createElement('div');
  foot.className = 'edp-foot';
  const status = document.createElement('span');
  status.className = 'edp-status';
  status.textContent = '选一个资源';
  const bakeBtn = document.createElement('button');
  bakeBtn.className = 'edp-btn primary';
  bakeBtn.textContent = '固化';
  const clearBtn = document.createElement('button');
  clearBtn.className = 'edp-btn';
  clearBtn.textContent = '清空';
  // Baked props cannot be picked in a normal boot (they are scatter instances
  // by then), so this button is the only door into "edit what was baked".
  const bakedBtn = document.createElement('button');
  bakedBtn.className = 'edp-btn';
  bakedBtn.textContent = '编辑固化布局';
  bakedBtn.style.display = 'none';
  foot.append(status, bakedBtn, bakeBtn, clearBtn);

  root.append(head, tabs, grid, foot);
  document.body.appendChild(root);

  const groups: PropGroup[] = ['tree', 'shrub', 'stone', 'building'];
  let activeGroup: PropGroup = 'tree';

  const cards = new Map<string, HTMLElement>();

  const renderGrid = (): void => {
    grid.innerHTML = '';
    cards.clear();
    for (const kind of catalog) {
      if (kind.group !== activeGroup) continue;
      const card = document.createElement('div');
      card.className = 'edp-card';
      const icon = document.createElement('div');
      icon.className = 'edp-icon';
      icon.style.background = GROUP_TINT[kind.group];
      icon.style.boxShadow = 'inset 0 0 0 1px rgba(255,255,255,0.12)';
      const name = document.createElement('div');
      name.className = 'edp-name';
      name.textContent = kind.zh;
      card.append(icon, name);
      card.addEventListener('click', () => {
        selectFn?.(kind.id);
      });
      grid.appendChild(card);
      cards.set(kind.id, card);
    }
    syncCards();
  };

  const syncCards = (): void => {
    for (const [id, el] of cards) el.classList.toggle('on', id === selectedId);
  };

  for (const g of groups) {
    const tab = document.createElement('div');
    tab.className = 'edp-tab' + (g === activeGroup ? ' on' : '');
    tab.textContent = GROUP_ZH[g];
    tab.addEventListener('click', () => {
      activeGroup = g;
      for (const el of Array.from(tabs.children)) el.classList.toggle('on', el === tab);
      renderGrid();
    });
    tabs.appendChild(tab);
  }
  renderGrid();

  close.addEventListener('click', () => {
    root.classList.remove('on');
  });

  const state = { yaw: 0, speed: 24, count: '0/2000', hint: '选一个资源' };
  const refresh = (): void => {
    status.textContent = `${state.hint} · 朝向 ${Math.round(state.yaw)}° · 相机 ${state.speed.toFixed(0)} m/s · 已放 ${state.count}`;
  };
  refresh();

  return {
    setVisible: (on) => root.classList.toggle('on', on),
    select: (id) => {
      selectedId = id;
      if (id) {
        const kind = catalog.find((k) => k.id === id);
        if (kind && kind.group !== activeGroup) {
          activeGroup = kind.group;
          renderGrid();
        }
        state.hint = kind ? `已选 ${kind.zh}` : '选一个资源';
      } else {
        state.hint = '选一个资源';
      }
      refresh();
      syncCards();
    },
    selected: () => selectedId,
    setStatus: (t) => { state.hint = t; refresh(); },
    setYaw: (deg) => { state.yaw = deg; refresh(); },
    setSpeed: (v) => { state.speed = v; refresh(); },
    setCount: (n, cap) => { state.count = `${n}/${cap}`; refresh(); },
    onSelect: (fn) => { selectFn = fn; },
    onBake: (fn) => bakeBtn.addEventListener('click', fn),
    onClear: (fn) => clearBtn.addEventListener('click', fn),
    onExit: (fn) => close.addEventListener('click', fn),
    onEditBaked: (fn) => bakedBtn.addEventListener('click', fn),
    setBaked: (count, editBoot) => {
      if (editBoot) {
        bakedBtn.textContent = '回到游戏渲染';
        bakedBtn.style.display = '';
        return;
      }
      bakedBtn.textContent = count > 0 ? `编辑固化布局 (${count})` : '编辑固化布局';
      bakedBtn.style.display = count > 0 ? '' : 'none';
    },
  };
}
