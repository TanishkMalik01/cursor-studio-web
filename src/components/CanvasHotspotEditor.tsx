import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ROLES_BY_ID } from '../data/aliases';
import {
  processCursorItem,
  renderSquareFramesAtSize,
  rgbaToDataUrl,
} from '../engine/imageProcessor';
import type { BackdropMode, CursorItem, StudioSettings } from '../types';

interface CanvasHotspotEditorProps {
  item: CursorItem | null;
  settings: StudioSettings;
  onChangeHotspot: (itemId: string, hx: number, hy: number) => void;
  onToggleEmbeddedHotspot: (itemId: string, keep: boolean) => void;
  onLoadSample: () => void;
}

const BACKDROPS: Array<{ id: BackdropMode; label: string }> = [
  { id: 'checker', label: 'Grid' },
  { id: 'paper', label: 'Paper' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export const CanvasHotspotEditor: React.FC<CanvasHotspotEditorProps> = ({
  item,
  settings,
  onChangeHotspot,
  onToggleEmbeddedHotspot,
  onLoadSample,
}) => {
  const [backdrop, setBackdrop] = useState<BackdropMode>('checker');
  const [previewMode, setPreviewMode] = useState<'raw' | 'fx'>('raw');
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const boundsRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const frameCount = item?.frames.length ?? 0;

  useEffect(() => {
    setFrameIndex(0);
    setPlaying(true);
  }, [item?.id]);

  useEffect(() => {
    if (!item || item.frames.length <= 1 || !playing) return;
    const delay = Math.max(40, item.frames[frameIndex % item.frames.length]?.delayMs ?? 100);
    const id = window.setTimeout(() => {
      setFrameIndex((prev) => (prev + 1) % item.frames.length);
    }, delay);
    return () => window.clearTimeout(id);
  }, [item, frameIndex, playing]);

  const processed = useMemo(() => {
    if (!item) return null;
    try {
      return processCursorItem(item, settings, 256);
    } catch {
      return null;
    }
  }, [item, settings]);

  const rawFrameUrl = useMemo(() => {
    if (!item) return '';
    const f = item.frames[frameIndex % item.frames.length];
    return f ? rgbaToDataUrl(f.rgba, f.width, f.height) : item.previewUrl;
  }, [item, frameIndex]);

  const fxFrameUrl = useMemo(() => {
    if (!processed) return '';
    const f = processed.frames[frameIndex % processed.frames.length];
    return f ? rgbaToDataUrl(f.rgba, f.width, f.height) : '';
  }, [processed, frameIndex]);

  const sizeSamples = useMemo(() => {
    if (!processed) return [];
    const list = [16, 24, 32, 48, 64];
    return list.map((size) => {
      const f = renderSquareFramesAtSize(processed, size, settings.scaling)[0];
      return { size, url: rgbaToDataUrl(f.rgba, size, size) };
    });
  }, [processed, settings.scaling]);

  const updateFromPointer = (clientX: number, clientY: number) => {
    if (!item || !boundsRef.current) return;
    const rect = boundsRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    onChangeHotspot(item.id, nx, ny);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!item || previewMode !== 'raw') return;
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromPointer(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || previewMode !== 'raw') return;
    updateFromPointer(e.clientX, e.clientY);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const currentFrame = item?.frames[frameIndex % Math.max(1, frameCount)];
  const aspectStyle = useMemo<React.CSSProperties>(() => {
    if (!currentFrame || previewMode === 'fx') {
      return { width: '78%', height: '78%' };
    }
    const maxDim = Math.max(currentFrame.width, currentFrame.height);
    return {
      width: `${(currentFrame.width / maxDim) * 78}%`,
      height: `${(currentFrame.height / maxDim) * 78}%`,
    };
  }, [currentFrame, previewMode]);

  const activeHx = previewMode === 'fx' && processed ? processed.hotspotX : item?.hotspotX ?? 0;
  const activeHy = previewMode === 'fx' && processed ? processed.hotspotY : item?.hotspotY ?? 0;
  const roleLabel = item && ROLES_BY_ID[item.role] ? ROLES_BY_ID[item.role].label : 'Unassigned';

  return (
    <section className="panel" aria-label="Hotspot editor">
      <div className="panel-head">
        <span className="panel-title">
          Hotspot Stage {item ? `— ${roleLabel}` : ''}
        </span>
        <div className="panel-tools">
          <div className="seg-group" role="group" aria-label="Preview mode">
            <button
              type="button"
              className="seg-btn"
              data-active={previewMode === 'raw'}
              onClick={() => setPreviewMode('raw')}
            >
              Raw + Edit
            </button>
            <button
              type="button"
              className="seg-btn"
              data-active={previewMode === 'fx'}
              onClick={() => setPreviewMode('fx')}
            >
              FX Output
            </button>
          </div>
          <div className="seg-group" role="group" aria-label="Stage backdrop">
            {BACKDROPS.map((b) => (
              <button
                key={b.id}
                type="button"
                className="seg-btn"
                data-active={backdrop === b.id}
                onClick={() => setBackdrop(b.id)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="hotspot-stage-wrap">
        {!item ? (
          <div className={`hotspot-canvas-box stage-empty bg-${backdrop}`}>
            <p style={{ margin: 0, maxWidth: '30ch' }}>
              Drop an image, GIF, SVG, or Windows <code>.cur</code>/<code>.ani</code> into either slot above to place its click hotspot.
            </p>
            <button type="button" className="btn btn-sm" onClick={onLoadSample}>
              Load sample pair
            </button>
          </div>
        ) : (
          <>
            <div
              className={`hotspot-canvas-box bg-${backdrop}`}
              style={{ cursor: previewMode === 'raw' ? 'crosshair' : 'default' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              title={previewMode === 'raw' ? 'Click or drag to place the click hotspot' : 'Switch to Raw + Edit to move the hotspot'}
            >
              <div
                ref={boundsRef}
                className={`painted-bounds${settings.scaling === 'nearest' ? ' pixelated' : ''}`}
                style={aspectStyle}
              >
                <img
                  src={previewMode === 'fx' ? fxFrameUrl : rawFrameUrl}
                  alt={item.name}
                  draggable={false}
                />
                <div
                  className="hotspot-reticle"
                  style={{
                    left: `${activeHx * 100}%`,
                    top: `${activeHy * 100}%`,
                  }}
                >
                  <span className="reticle-line-h" />
                  <span className="reticle-line-v" />
                  <span className="reticle-ring" />
                  <span className="reticle-dot" />
                </div>
              </div>
            </div>

            <div className="stage-footer">
              <span>
                x: <strong>{(activeHx * 100).toFixed(1)}%</strong> ({Math.round(activeHx * 23)},{' '}
                {Math.round(activeHy * 23)} @ 24px) &nbsp;·&nbsp; y:{' '}
                <strong>{(activeHy * 100).toFixed(1)}%</strong>
                {frameCount > 1 && ` · ${frameCount} frames`}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {frameCount > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setPlaying((p) => !p)}
                  >
                    {playing ? 'Pause' : 'Play'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onChangeHotspot(item.id, 0, 0)}
                >
                  Top-left
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onChangeHotspot(item.id, 0.5, 0.5)}
                >
                  Center
                </button>
                {(item.format === 'cur' || item.format === 'ani') && (
                  <label className="check-row" style={{ fontSize: 11.5 }}>
                    <input
                      type="checkbox"
                      checked={item.keepEmbeddedHotspot}
                      onChange={(e) => onToggleEmbeddedHotspot(item.id, e.target.checked)}
                    />
                    Keep .cur hotspot
                  </label>
                )}
              </div>
            </div>

            {sizeSamples.length > 0 && (
              <div className="size-strip" aria-label="Rendered size preview">
                {sizeSamples.map((s) => (
                  <div className="size-sample" key={s.size}>
                    <img
                      src={s.url}
                      width={s.size}
                      height={s.size}
                      alt={`${s.size}px preview`}
                      style={{
                        imageRendering: settings.scaling === 'nearest' ? 'pixelated' : 'auto',
                        display: 'block',
                      }}
                    />
                    <span>{s.size}px</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
