import { useEffect, useRef, useState, type RefObject } from 'react';
import { Building, ChevronDown, Download, FilePlus, FileUp, FolderOpen, LandPlot, Pencil, Shapes } from 'lucide-react';
import { LogoGlyph } from './catalogIcons';
import { useStore } from '../core/store';
import { commitActive } from '../core/site';
import { openProjectFile, serialize } from '../services/persist';
import { downloadText } from '../export/download';
import { sampleSite } from '../data/sampleSite';
import { openGallery, toast } from './TemplateGallery';
import { openPresets } from './PresetGallery';
import s from './ProjectMenu.module.css';

// Sidebar header: product mark, project name and the project menu (new, open, save, rename).

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';

/** Close a popup on outside pointer-down or Escape. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close();
      ref.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey, true); };
  }, [open, close, ref]);
}

/** Arrow-key movement between menu items. */
export function onMenuKey(e: React.KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]')];
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
  items[next].focus();
}

const slug = (name: string) => name.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').toLowerCase() || 'layout';

export function saveProjectFile() {
  const p = commitActive(useStore.getState().project);
  downloadText(serialize(p), `${slug(p.name)}.sveaflow.json`, 'application/json');
  toast('Saved to your downloads');
}

export async function openFromFile() {
  try {
    const p = await openProjectFile();
    const st = useStore.getState();
    st.load(p);
    st.set({ started: true, intro: Date.now(), view: p.buildings.length > 1 ? 'site' : 'orbit', focus: null, modal: 'none', placing: null });
    toast(`${p.name} opened`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg && msg !== 'No file chosen.') toast(msg);
  }
}

export function openSampleSite() {
  const st = useStore.getState();
  st.load(sampleSite());
  st.set({ started: true, intro: Date.now(), view: 'site', focus: null, modal: 'none', placing: null });
}

export default function ProjectMenu() {
  const name = useStore(st => st.project.name);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(() => setOpen(false)).current;
  useDismiss(root, open, close);

  useEffect(() => {
    if (open) requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  }, [open]);

  // Ctrl+O opens a file, Ctrl+S saves one. Capture phase so no other handler acts on the same keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k !== 'o' && k !== 's') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (k === 's') saveProjectFile(); else void openFromFile();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const run = (fn: () => void) => () => { setOpen(false); fn(); };

  const commitName = (v: string) => {
    setRenaming(false);
    const next = v.trim();
    if (next && next !== name) useStore.getState().apply({ t: 'rename', name: next }, 'Rename project');
  };

  return (
    <div className={s.root} ref={root}>
      {renaming ? (
        <div className={`${s.trigger} ${s.editing}`}>
          <span className={s.mark}><LogoGlyph size={18} /></span>
          <span className={s.text}>
            <span className={s.product}>SveaFlow</span>
            <input
              className={s.rename}
              defaultValue={name}
              autoFocus
              aria-label="Project name"
              maxLength={80}
              onFocus={e => e.currentTarget.select()}
              onBlur={e => commitName(e.currentTarget.value)}
              onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') commitName(e.currentTarget.value);
                else if (e.key === 'Escape') { e.nativeEvent.stopImmediatePropagation(); setRenaming(false); }
              }}
            />
          </span>
        </div>
      ) : (
        <button
          className={s.trigger}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Project menu, ${name}`}
          onClick={() => setOpen(o => !o)}
          onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } }}
        >
          <span className={s.mark}><LogoGlyph size={18} /></span>
          <span className={s.text}>
            <span className={s.product}>SveaFlow</span>
            <span className={s.project}>{name}</span>
          </span>
          <ChevronDown size={15} className={s.chev} aria-hidden />
        </button>
      )}

      {open && (
        <div ref={menu} className={`menu ${s.menu}`} role="menu" aria-label="Project" onKeyDown={onMenuKey}>
          <button role="menuitem" className="menu-item" onClick={run(openPresets)}><Shapes size={16} aria-hidden />Presets…</button>
          <div className="menu-sep" role="separator" />
          <button role="menuitem" className="menu-item" onClick={run(() => openGallery('site'))}><FilePlus size={16} aria-hidden />New site</button>
          <button role="menuitem" className="menu-item" onClick={run(() => openGallery('building'))}><Building size={16} aria-hidden />New building…</button>
          <button role="menuitem" className="menu-item" onClick={run(() => useStore.getState().set({ modal: 'import', started: true }))}><FileUp size={16} aria-hidden />Import drawing…</button>
          <div className="menu-sep" role="separator" />
          <button role="menuitem" className="menu-item" onClick={run(() => void openFromFile())}><FolderOpen size={16} aria-hidden />Open file…<span className="end"><kbd className="kbd">{MOD}</kbd> <kbd className="kbd">O</kbd></span></button>
          <button role="menuitem" className="menu-item" onClick={run(saveProjectFile)}><Download size={16} aria-hidden />Save file<span className="end"><kbd className="kbd">{MOD}</kbd> <kbd className="kbd">S</kbd></span></button>
          <button role="menuitem" className="menu-item" onClick={run(openSampleSite)}><LandPlot size={16} aria-hidden />Sample site</button>
          <div className="menu-sep" role="separator" />
          <button role="menuitem" className="menu-item" onClick={run(() => setRenaming(true))}><Pencil size={16} aria-hidden />Rename project</button>
        </div>
      )}
    </div>
  );
}
