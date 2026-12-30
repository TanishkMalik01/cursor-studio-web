import React, { useState } from 'react';

export interface LiveCssCursor {
  dataUrl: string;
  hxPx: number;
  hyPx: number;
}

interface HoverPlaygroundProps {
  defaultCursor?: LiveCssCursor;
  pointerCursor?: LiveCssCursor;
  textCursor?: LiveCssCursor;
  moveCursor?: LiveCssCursor;
}

function cssCursorValue(cur: LiveCssCursor | undefined, fallback: string): string {
  if (!cur) return fallback;
  return `url("${cur.dataUrl}") ${Math.round(cur.hxPx)} ${Math.round(cur.hyPx)}, ${fallback}`;
}

export const HoverPlayground: React.FC<HoverPlaygroundProps> = ({
  defaultCursor,
  pointerCursor,
  textCursor,
  moveCursor,
}) => {
  const [dark, setDark] = useState(false);
  const [clicks, setClicks] = useState(0);

  const baseStyle: React.CSSProperties = {
    cursor: cssCursorValue(defaultCursor, 'default'),
  };
  const linkStyle: React.CSSProperties = {
    cursor: cssCursorValue(pointerCursor, 'pointer'),
  };
  const textStyle: React.CSSProperties = {
    cursor: cssCursorValue(textCursor, 'text'),
  };
  const moveStyle: React.CSSProperties = {
    cursor: cssCursorValue(moveCursor ?? pointerCursor, 'move'),
  };

  return (
    <section className="panel" aria-label="Live hover test pad">
      <div className="panel-head">
        <span className="panel-title">Live Hover Test</span>
        <div className="seg-group">
          <button type="button" className="seg-btn" data-active={!dark} onClick={() => setDark(false)}>
            Paper
          </button>
          <button type="button" className="seg-btn" data-active={dark} onClick={() => setDark(true)}>
            Dark
          </button>
        </div>
      </div>

      <div className="playground-body">
        <div className={`playground-surface${dark ? ' dark' : ''}`} style={baseStyle}>
          <div style={{ fontSize: 13 }}>
            Move your mouse over this surface to test your <strong>Normal pointer</strong> at 32px.
          </div>

          <div className="playground-row">
            <a
              href="#test-link"
              className="play-link"
              style={linkStyle}
              onClick={(e) => {
                e.preventDefault();
                setClicks((c) => c + 1);
              }}
            >
              Hover or click this link
            </a>
            <button
              type="button"
              className="play-button"
              style={linkStyle}
              onClick={() => setClicks((c) => c + 1)}
            >
              Interactive button ({clicks})
            </button>
          </div>

          <input
            type="text"
            className="play-input"
            style={textStyle}
            defaultValue="Text selection field"
            aria-label="Text cursor test field"
          />

          <div className="play-dragbox" style={moveStyle}>
            Draggable / move zone — checks hotspot alignment on corners and edges.
          </div>
        </div>

        <p className="playground-hint">
          {defaultCursor || pointerCursor
            ? 'Rendered straight from your live processed images using CSS cursor URLs.'
            : 'Add a Normal or Hover image to preview real pointer movement here.'}
        </p>
      </div>
    </section>
  );
};
