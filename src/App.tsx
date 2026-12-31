import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasHotspotEditor } from './components/CanvasHotspotEditor';
import { ExportBar } from './components/ExportBar';
import { HoverPlayground, type LiveCssCursor } from './components/HoverPlayground';
import { RoleMappingTable } from './components/RoleMappingTable';
import { ROLES_BY_ID } from './data/aliases';
import {
  buildSampleCursors,
  decodeCursorFile,
  processCursorItem,
  renderSquareFramesAtSize,
  rgbaToDataUrl,
} from './engine/imageProcessor';
import {
  buildCssCursorSnippet,
  exportLinuxThemeTarGz,
  exportLinuxThemeZip,
  exportPortableCursorPackZip,
  exportSingleCur,
  importCursorBytes,
  importCursorFiles,
  triggerDownload,
} from './engine/packExporter';
import { fetchCursorUrl } from './engine/urlFetcher';
import {
  type CursorItem,
  DEFAULT_SETTINGS,
  type StudioMode,
  type StudioSettings,
  targetSizesFor,
} from './types';

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getInitialTheme(): 'light' | 'dark' {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'dark' || attr === 'light') return attr;
  }
  return 'light';
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [mode, setMode] = useState<StudioMode>('two');
  const [settings, setSettings] = useState<StudioSettings>(DEFAULT_SETTINGS);
  const [items, setItems] = useState<CursorItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');

  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('cursor-studio-theme', theme);
    } catch {
      // storage unavailable
    }
  }, [theme]);

  const updateSetting = <K extends keyof StudioSettings>(key: K, value: StudioSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const selectedItem = useMemo(() => {
    if (selectedItemId) {
      const found = items.find((i) => i.id === selectedItemId);
      if (found) return found;
    }
    if (mode === 'two') {
      return items.find((i) => i.role === 'default') ?? items.find((i) => i.role === 'pointer') ?? null;
    }
    return items[0] ?? null;
  }, [items, selectedItemId, mode]);

  const activeItems = useMemo(
    () => items.filter((it) => it.role !== 'skip' && Boolean(ROLES_BY_ID[it.role])),
    [items],
  );

  const activeRoleCount = useMemo(() => new Set(activeItems.map((i) => i.role)).size, [activeItems]);

  const normalItem = useMemo(() => items.find((i) => i.role === 'default') ?? null, [items]);
  const pointerItem = useMemo(() => items.find((i) => i.role === 'pointer') ?? null, [items]);

  const buildLiveCursor = useCallback(
    (item: CursorItem | null): LiveCssCursor | undefined => {
      if (!item) return undefined;
      try {
        const processed = processCursorItem(item, settings, 256);
        const sized = renderSquareFramesAtSize(processed, 32, settings.scaling)[0];
        return {
          dataUrl: rgbaToDataUrl(sized.rgba, 32, 32),
          hxPx: sized.hotspotX,
          hyPx: sized.hotspotY,
        };
      } catch {
        return undefined;
      }
    },
    [settings],
  );

  const liveDefault = useMemo(() => buildLiveCursor(normalItem), [normalItem, buildLiveCursor]);
  const livePointer = useMemo(() => buildLiveCursor(pointerItem), [pointerItem, buildLiveCursor]);
  const liveText = useMemo(
    () => buildLiveCursor(items.find((i) => i.role === 'text') ?? null),
    [items, buildLiveCursor],
  );
  const liveMove = useMemo(
    () => buildLiveCursor(items.find((i) => i.role === 'move') ?? null),
    [items, buildLiveCursor],
  );

  const cssSnippet = useMemo(
    () => buildCssCursorSnippet({ default: liveDefault, pointer: livePointer }),
    [liveDefault, livePointer],
  );

  const handleLoadSample = async () => {
    try {
      setBusyLabel('Rendering samples…');
      const samples = await buildSampleCursors();
      setItems(samples);
      setSelectedItemId(samples[0].id);
      setMode('two');
      setSettings((prev) => ({
        ...prev,
        name: 'DraftingCursor',
        title: 'Drafting Cursor',
        bgRemove: 'none',
        trimAlpha: false,
      }));
      setStatus({
        kind: 'ok',
        message: 'Loaded sample arrow and hand cursors. Drag the vermilion crosshair or test them on the hover pad.',
      });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Failed to load sample cursors.' });
    } finally {
      setBusyLabel(null);
    }
  };

  const assignFileToRole = async (roleId: string, file: File) => {
    try {
      setStatus(null);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = await decodeCursorFile(file.name, bytes);
      const f0 = decoded.frames[0];
      const defHotspot = ROLES_BY_ID[roleId]?.defaultHotspot ?? [0, 0];
      const hx = decoded.hasEmbeddedHotspot && f0.width > 1 ? f0.hotspotX / Math.max(1, f0.width - 1) : defHotspot[0];
      const hy = decoded.hasEmbeddedHotspot && f0.height > 1 ? f0.hotspotY / Math.max(1, f0.height - 1) : defHotspot[1];

      const newItem: CursorItem = {
        id: makeLocalId(roleId),
        name: file.name,
        role: roleId,
        format: decoded.format,
        confidence: 'manual',
        frames: decoded.frames,
        rawBytes: bytes,
        rawSvgText: decoded.rawSvgText,
        hotspotX: Math.min(1, Math.max(0, hx)),
        hotspotY: Math.min(1, Math.max(0, hy)),
        keepEmbeddedHotspot: decoded.hasEmbeddedHotspot,
        previewUrl: rgbaToDataUrl(f0.rgba, f0.width, f0.height),
      };

      setItems((prev) => [...prev.filter((it) => it.role !== roleId), newItem]);
      setSelectedItemId(newItem.id);
      setStatus({
        kind: 'ok',
        message: `Assigned ${file.name} (${f0.width}×${f0.height}${decoded.frames.length > 1 ? `, ${decoded.frames.length} frames` : ''}) to ${ROLES_BY_ID[roleId]?.label ?? roleId}.`,
      });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : `Could not decode ${file.name}.` });
    }
  };

  const handleImportFiles = async (files: FileList | File[]) => {
    try {
      setBusyLabel('Reading files…');
      setStatus(null);
      const result = await importCursorFiles(files);
      setItems(result.items);
      if (result.suggestedSettings) {
        setSettings((prev) => ({ ...prev, ...result.suggestedSettings }));
      }
      setMode(result.detectedMode);
      const firstActive = result.items.find((i) => i.role !== 'skip') ?? result.items[0];
      setSelectedItemId(firstActive?.id ?? null);
      setStatus({ kind: 'ok', message: result.note });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Failed to import files.' });
    } finally {
      setBusyLabel(null);
    }
  };

  const handleFetchUrl = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const target = urlInput.trim();
    if (!target) return;
    try {
      setStatus(null);
      const fetched = await fetchCursorUrl(target, (label) => setBusyLabel(label));
      setBusyLabel('Unpacking & decoding…');
      const result = await importCursorBytes(fetched.files, fetched.suggestedName);
      setItems(result.items);
      if (result.suggestedSettings) {
        setSettings((prev) => ({ ...prev, ...result.suggestedSettings }));
      }
      setMode(result.detectedMode);
      const firstActive = result.items.find((i) => i.role !== 'skip') ?? result.items[0];
      setSelectedItemId(firstActive?.id ?? null);
      setStatus({ kind: 'ok', message: `${fetched.sourceNote} ${result.note}` });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Failed to fetch cursor URL.' });
    } finally {
      setBusyLabel(null);
    }
  };

  const handleChangeHotspot = (itemId: string, hx: number, hy: number) => {
    setItems((prev) =>
      prev.map((it) =>
        it.id === itemId ? { ...it, hotspotX: hx, hotspotY: hy, keepEmbeddedHotspot: false } : it,
      ),
    );
  };

  const handleToggleEmbeddedHotspot = (itemId: string, keep: boolean) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const f0 = it.frames[0];
        if (keep && f0) {
          return {
            ...it,
            keepEmbeddedHotspot: true,
            hotspotX: Math.min(1, Math.max(0, f0.hotspotX / Math.max(1, f0.width - 1))),
            hotspotY: Math.min(1, Math.max(0, f0.hotspotY / Math.max(1, f0.height - 1))),
          };
        }
        return { ...it, keepEmbeddedHotspot: keep };
      }),
    );
  };

  const handleChangeRole = (itemId: string, roleId: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === itemId ? { ...it, role: roleId, confidence: 'manual' } : it)),
    );
  };

  const handleRemoveItem = (itemId: string) => {
    setItems((prev) => prev.filter((it) => it.id !== itemId));
    if (selectedItemId === itemId) setSelectedItemId(null);
  };

  const runExport = async (task: () => Promise<void>) => {
    try {
      setStatus(null);
      await task();
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      setBusyLabel(null);
    }
  };

  const handleExportTarGz = () =>
    runExport(async () => {
      const res = await exportLinuxThemeTarGz(items, settings, (label) => setBusyLabel(label));
      triggerDownload(res.blob, res.filename);
      setStatus({
        kind: 'ok',
        message: `Downloaded ${res.filename} (${res.roleCount} cursor${res.roleCount === 1 ? '' : 's'}, ${res.symlinkCount} symlinks${settings.includeHyprcursor ? ', Hyprcursor .hlc included' : ''}).`,
      });
    });

  const handleExportLinuxZip = () =>
    runExport(async () => {
      const res = await exportLinuxThemeZip(items, settings, (label) => setBusyLabel(label));
      triggerDownload(res.blob, res.filename);
      setStatus({
        kind: 'ok',
        message: `Downloaded ${res.filename}. Extract it and run ./install.sh to create all Linux symlinks.`,
      });
    });

  const handleExportPortablePack = () =>
    runExport(async () => {
      setBusyLabel('Packing portable zip…');
      const res = await exportPortableCursorPackZip(items, settings);
      triggerDownload(res.blob, res.filename);
      setStatus({
        kind: 'ok',
        message: `Downloaded ${res.filename} (portable cursor-pack.json format, ready for Quickshell Import or Cursor Store).`,
      });
    });

  const handleExportSingleCur = () =>
    runExport(async () => {
      if (!selectedItem) return;
      setBusyLabel('Encoding .cur…');
      const res = await exportSingleCur(selectedItem, settings);
      triggerDownload(res.blob, res.filename);
      setStatus({ kind: 'ok', message: `Downloaded Windows cursor ${res.filename}.` });
    });

  const sizes = targetSizesFor(settings.sizePreset);

  return (
    <div className="app-root">
      <header className="studio-header">
        <div className="studio-header-inner">
          <div className="brand-group">
            <div className="brand-mark">
              <svg className="brand-cross" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M4 3 L4 16 L8.5 12 L11.5 17 L13.8 15.6 L10.8 10.7 L16 10.7 Z" fill="currentColor" />
                <circle cx="4.5" cy="3.5" r="2.2" fill="var(--accent)" />
              </svg>
              Cursor Studio
            </div>
            <span className="brand-meta">Client-side · Zero uploads</span>
          </div>

          <div className="mode-tabs" role="tablist" aria-label="Workspace mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'two'}
              className="mode-tab"
              onClick={() => setMode('two')}
            >
              2 Images
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pack'}
              className="mode-tab"
              onClick={() => setMode('pack')}
            >
              Full Pack
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'import'}
              className="mode-tab"
              onClick={() => setMode('import')}
            >
              Windows / Import
            </button>
          </div>

          <div className="header-actions">
            <button
              type="button"
              className="btn btn-sm"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button type="button" className="btn btn-sm" onClick={handleLoadSample}>
              Try sample cursors
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => importInputRef.current?.click()}
            >
              Import .zip / .cur
            </button>
            <input
              ref={importInputRef}
              type="file"
              multiple
              accept=".zip,.tar,.tgz,.gz,.inf,.cur,.ani,.ico,.png,.jpg,.jpeg,.webp,.bmp,.svg,.gif,.json"
              className="sr-only"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleImportFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
          </div>
        </div>
      </header>

      <div className="studio-shell">
        <aside className="inspector-rail" aria-label="Cursor build settings">
          <div className="rail-section">
            <span className="section-label">Theme Metadata</span>
            <div className="field">
              <label htmlFor="theme-name">Folder / XCursor name</label>
              <input
                id="theme-name"
                type="text"
                className="text-input mono"
                value={settings.name}
                onChange={(e) => updateSetting('name', e.target.value)}
                placeholder="CustomCursor"
              />
            </div>
            <div className="field">
              <label htmlFor="theme-title">Display title</label>
              <input
                id="theme-title"
                type="text"
                className="text-input"
                value={settings.title}
                onChange={(e) => updateSetting('title', e.target.value)}
                placeholder="Custom Cursor"
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="theme-author">Author</label>
                <input
                  id="theme-author"
                  type="text"
                  className="text-input"
                  value={settings.author}
                  onChange={(e) => updateSetting('author', e.target.value)}
                  placeholder="Optional"
                />
              </div>
              <div className="field">
                <label htmlFor="theme-inherits">Fallback theme</label>
                <input
                  id="theme-inherits"
                  type="text"
                  className="text-input mono"
                  value={settings.inherits}
                  onChange={(e) => updateSetting('inherits', e.target.value)}
                  placeholder="Bibata-Modern-Classic"
                />
              </div>
            </div>
          </div>

          <div className="rail-section">
            <span className="section-label">Output Format</span>
            <div className="field">
              <span className="field-title">Sizes</span>
              <div className="seg-group">
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.sizePreset === 'standard'}
                  onClick={() => updateSetting('sizePreset', 'standard')}
                >
                  16–128px
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.sizePreset === 'hidpi'}
                  onClick={() => updateSetting('sizePreset', 'hidpi')}
                >
                  HiDPI 16–256
                </button>
              </div>
            </div>
            <div className="field">
              <span className="field-title">Scaling filter</span>
              <div className="seg-group">
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.scaling === 'bilinear'}
                  onClick={() => updateSetting('scaling', 'bilinear')}
                >
                  Smooth
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.scaling === 'nearest'}
                  onClick={() => updateSetting('scaling', 'nearest')}
                >
                  Pixel art
                </button>
              </div>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.includeHyprcursor}
                onChange={(e) => updateSetting('includeHyprcursor', e.target.checked)}
              />
              <span>Include Hyprcursor <code>.hlc</code> files &amp; <code>manifest.hl</code></span>
            </label>
            {mode === 'two' && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.twoImageExtraPointerAliases}
                  onChange={(e) => updateSetting('twoImageExtraPointerAliases', e.target.checked)}
                />
                <span>Map grab &amp; link aliases to hover cursor</span>
              </label>
            )}
          </div>

          <div className="rail-section">
            <span className="section-label">Image Adjustments</span>
            <div className="field">
              <span className="field-title">Background removal</span>
              <div className="seg-group">
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.bgRemove === 'none'}
                  onClick={() => updateSetting('bgRemove', 'none')}
                >
                  Off
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.bgRemove === 'edge-flood'}
                  onClick={() => updateSetting('bgRemove', 'edge-flood')}
                >
                  Edges
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.bgRemove === 'color-key'}
                  onClick={() => updateSetting('bgRemove', 'color-key')}
                >
                  Color
                </button>
              </div>
            </div>
            {settings.bgRemove !== 'none' && (
              <div className="field">
                <label htmlFor="bg-tol">
                  Tolerance <span className="field-val">{settings.bgTolerance}</span>
                </label>
                <input
                  id="bg-tol"
                  type="range"
                  min={5}
                  max={90}
                  value={settings.bgTolerance}
                  className="range-input"
                  onChange={(e) => updateSetting('bgTolerance', Number(e.target.value))}
                />
              </div>
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.trimAlpha}
                onChange={(e) => updateSetting('trimAlpha', e.target.checked)}
              />
              <span>Trim empty transparent margins</span>
            </label>
            <div className="field">
              <label htmlFor="pad-pct">
                Padding <span className="field-val">{settings.paddingPct}%</span>
              </label>
              <input
                id="pad-pct"
                type="range"
                min={0}
                max={20}
                value={settings.paddingPct}
                className="range-input"
                onChange={(e) => updateSetting('paddingPct', Number(e.target.value))}
              />
            </div>
            <div className="field">
              <span className="field-title">Rotate</span>
              <div className="rotate-row">
                {[0, 90, 180, 270].map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    className="btn btn-sm"
                    style={
                      settings.rotateDeg === deg
                        ? { background: 'var(--ink)', color: 'var(--stage)', borderColor: 'var(--ink)' }
                        : undefined
                    }
                    onClick={() => updateSetting('rotateDeg', deg)}
                  >
                    {deg}°
                  </button>
                ))}
              </div>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.flipX}
                onChange={(e) => updateSetting('flipX', e.target.checked)}
              />
              <span>Flip horizontally (left-handed)</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.dropShadow}
                onChange={(e) => updateSetting('dropShadow', e.target.checked)}
              />
              <span>Subtle drop shadow</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.outlineEnabled}
                onChange={(e) => updateSetting('outlineEnabled', e.target.checked)}
              />
              <span>Readability outline</span>
            </label>
            {settings.outlineEnabled && (
              <div className="seg-group">
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.outlineColor === '#FFFFFF'}
                  onClick={() => updateSetting('outlineColor', '#FFFFFF')}
                >
                  Light halo
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  data-active={settings.outlineColor === '#151514'}
                  onClick={() => updateSetting('outlineColor', '#151514')}
                >
                  Dark halo
                </button>
              </div>
            )}
          </div>

          <div className="rail-section">
            <span className="section-label">Privacy &amp; Format</span>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
              Local files, bitmaps, XCursor binaries, and Hyprcursor <code>.hlc</code> packs are built directly in browser memory. Pasted URLs pass through this site&apos;s edge resolver only to bypass CORS and are never stored.
            </p>
          </div>
        </aside>

        <main className="workspace-main">
          <div className="intro-strip">
            <div className="intro-copy">
              <h1>Build Linux cursors from any image or Windows pack.</h1>
              <p>
                Drop PNG, SVG, GIF, WebP, or Windows <code>.cur</code>/<code>.ani</code> files, paste any cursor URL, place the exact click tip, and export real XCursor and Hyprcursor themes.
              </p>
            </div>
            <div className="intro-stats">
              <div className="stat-block">
                <strong>{activeRoleCount}</strong>
                Roles ready
              </div>
              <div className="stat-block">
                <strong>{sizes.length}</strong>
                Sizes / cursor
              </div>
              <div className="stat-block">
                <strong>0 KB</strong>
                Stored
              </div>
            </div>
          </div>

          <form className="url-bar" onSubmit={handleFetchUrl} aria-label="Fetch cursor from URL">
            <div className="url-bar-row">
              <label htmlFor="cursor-url-input" className="url-bar-label">
                Fetch URL
              </label>
              <input
                id="cursor-url-input"
                type="url"
                className="url-bar-input"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://github.com/user/repo or https://www.gnome-look.org/p/... or direct .zip / .tar.gz / .cur / image"
                disabled={busyLabel !== null}
              />
              {urlInput && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setUrlInput('')}
                  disabled={busyLabel !== null}
                >
                  Clear
                </button>
              )}
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={!urlInput.trim() || busyLabel !== null}
              >
                {busyLabel ? 'Working…' : 'Fetch'}
              </button>
            </div>
            <div className="url-bar-hint">
              Works with GitHub, GitLab, Codeberg, Pling / GNOME-Look / KDE Store, <code>rw-designer.com</code>, Google Drive, Dropbox, direct archives (<code>.zip</code>, <code>.tar.gz</code>), <code>.cur</code>/<code>.ani</code>, images, and cursor webpages.
            </div>
          </form>

          {status && (
            <div className={`status-banner ${status.kind}`} role="status">
              <span>{status.message}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setStatus(null)}>
                Dismiss
              </button>
            </div>
          )}

          {mode === 'two' && (
            <div className="pair-grid" aria-label="Two-image cursor slots">
              {(
                [
                  {
                    roleId: 'default',
                    kicker: '01 · Normal',
                    title: 'Normal pointer',
                    item: normalItem,
                  },
                  {
                    roleId: 'pointer',
                    kicker: '02 · Hover / Link',
                    title: 'Hover / link pointer',
                    item: pointerItem,
                  },
                ] as const
              ).map((slot) => {
                const isActive = Boolean(slot.item && selectedItem?.id === slot.item.id);
                const isDragOver = dragTarget === slot.roleId;
                return (
                  <div
                    key={slot.roleId}
                    className={`slot-card${isActive ? ' active' : ''}${isDragOver ? ' drag-over' : ''}`}
                    onClick={() => slot.item && setSelectedItemId(slot.item.id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragTarget(slot.roleId);
                    }}
                    onDragLeave={() => setDragTarget(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragTarget(null);
                      const file = e.dataTransfer.files?.[0];
                      if (file) void assignFileToRole(slot.roleId, file);
                    }}
                  >
                    <div className="slot-thumb">
                      {slot.item ? (
                        <img src={slot.item.previewUrl} alt={slot.title} />
                      ) : (
                        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {slot.roleId === 'default' ? 'PTR' : 'LNK'}
                        </span>
                      )}
                    </div>
                    <div className="slot-info">
                      <div className="slot-kicker">{slot.kicker}</div>
                      <div className="slot-title">{slot.title}</div>
                      <div className="slot-file">
                        {slot.item
                          ? `${slot.item.name} · ${slot.item.frames[0]?.width}×${slot.item.frames[0]?.height}`
                          : 'Drop PNG, SVG, GIF, WebP, .cur, or .ani'}
                      </div>
                    </div>
                    <div className="slot-actions" onClick={(e) => e.stopPropagation()}>
                      <label className="btn btn-sm">
                        {slot.item ? 'Replace' : 'Choose'}
                        <input
                          type="file"
                          accept=".png,.jpg,.jpeg,.webp,.bmp,.svg,.gif,.cur,.ani,.ico"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void assignFileToRole(slot.roleId, f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      {slot.item && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => handleRemoveItem(slot.item!.id)}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {mode === 'import' && (
            <div
              className={`import-dropzone${dragTarget === 'import' ? ' drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragTarget('import');
              }}
              onDragLeave={() => setDragTarget(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragTarget(null);
                if (e.dataTransfer.files?.length) {
                  void handleImportFiles(e.dataTransfer.files);
                }
              }}
            >
              <div>
                <h2>Drop a Windows cursor zip, Install.inf, .cur/.ani, or cursor-pack.zip</h2>
                <p>
                  Cursor Studio reads <code>Install.inf</code> slot tables (UTF-8, UTF-16, CP1252), filename hints, and portable <code>cursor-pack.json</code> manifests. Archives with 1–2 cursors auto-switch to 2 Images mode.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => importInputRef.current?.click()}
              >
                Select files or .zip
              </button>
            </div>
          )}

          <div className="stage-grid">
            <CanvasHotspotEditor
              item={selectedItem}
              settings={settings}
              onChangeHotspot={handleChangeHotspot}
              onToggleEmbeddedHotspot={handleToggleEmbeddedHotspot}
              onLoadSample={handleLoadSample}
            />
            <HoverPlayground
              defaultCursor={liveDefault}
              pointerCursor={livePointer}
              textCursor={liveText}
              moveCursor={liveMove}
            />
          </div>

          {(mode === 'pack' || mode === 'import') && (
            <RoleMappingTable
              mode={mode}
              items={items}
              selectedItemId={selectedItem?.id ?? null}
              onSelectItem={setSelectedItemId}
              onChangeRole={handleChangeRole}
              onRemoveItem={handleRemoveItem}
              onUploadForRole={(roleId, file) => void assignFileToRole(roleId, file)}
            />
          )}

          <ExportBar
            themeName={settings.name}
            activeCount={activeRoleCount}
            includeHyprcursor={settings.includeHyprcursor}
            selectedItemName={selectedItem?.name}
            busyLabel={busyLabel}
            cssSnippet={cssSnippet}
            onExportTarGz={handleExportTarGz}
            onExportLinuxZip={handleExportLinuxZip}
            onExportPortablePack={handleExportPortablePack}
            onExportSingleCur={handleExportSingleCur}
          />
        </main>
      </div>
    </div>
  );
};
