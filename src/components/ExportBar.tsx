import React, { useState } from 'react';
import { sanitizeThemeName } from '../types';

interface ExportBarProps {
  themeName: string;
  activeCount: number;
  includeHyprcursor: boolean;
  selectedItemName?: string;
  busyLabel: string | null;
  cssSnippet: string;
  onExportTarGz: () => void;
  onExportLinuxZip: () => void;
  onExportPortablePack: () => void;
  onExportSingleCur: () => void;
}

export const ExportBar: React.FC<ExportBarProps> = ({
  themeName,
  activeCount,
  includeHyprcursor,
  selectedItemName,
  busyLabel,
  cssSnippet,
  onExportTarGz,
  onExportLinuxZip,
  onExportPortablePack,
  onExportSingleCur,
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedCss, setCopiedCss] = useState(false);
  const [showCss, setShowCss] = useState(false);

  const safeName = sanitizeThemeName(themeName || 'CustomCursor');
  const installCmd = `mkdir -p ~/.local/share/icons && tar -xzf ~/Downloads/${safeName}.tar.gz -C ~/.local/share/icons && hyprctl setcursor ${safeName} 24`;

  const copyText = async (text: string, which: 'cmd' | 'css') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'cmd') {
        setCopiedCmd(true);
        window.setTimeout(() => setCopiedCmd(false), 1800);
      } else {
        setCopiedCss(true);
        window.setTimeout(() => setCopiedCss(false), 1800);
      }
    } catch {
      // clipboard unavailable
    }
  };

  const disabled = activeCount === 0 || busyLabel !== null;

  return (
    <section className="export-panel" aria-label="Export cursor theme">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <span className="section-label">Export &amp; Install</span>
          <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
            {activeCount > 0
              ? `Ready to build ${safeName} with ${activeCount} cursor role${activeCount === 1 ? '' : 's'} (XCursor + symlinks${includeHyprcursor ? ' + Hyprcursor .hlc' : ''}).`
              : 'Add at least one cursor image to unlock exports.'}
          </div>
        </div>
        {busyLabel && <span className="export-progress">{busyLabel}</span>}
      </div>

      <div className="export-actions">
        <button type="button" className="btn btn-primary" disabled={disabled} onClick={onExportTarGz}>
          Download .tar.gz (Linux theme)
        </button>
        <button type="button" className="btn" disabled={disabled} onClick={onExportLinuxZip}>
          Linux .zip + install.sh
        </button>
        <button
          type="button"
          className="btn"
          disabled={disabled}
          onClick={onExportPortablePack}
          title="Includes cursor-pack.json + assets/ compatible with Quickshell Cursor Studio Import & Cursor Store"
        >
          Portable pack .zip
        </button>
        <button
          type="button"
          className="btn"
          disabled={!selectedItemName || busyLabel !== null}
          onClick={onExportSingleCur}
        >
          Windows .cur{selectedItemName ? ` (${selectedItemName})` : ''}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setShowCss((v) => !v)}>
          {showCss ? 'Hide CSS snippet' : 'CSS snippet'}
        </button>
      </div>

      <div className="cmd-box">
        <code>{installCmd}</code>
        <button type="button" className="btn btn-sm" onClick={() => copyText(installCmd, 'cmd')}>
          {copiedCmd ? 'Copied' : 'Copy'}
        </button>
      </div>

      {showCss && (
        <div className="css-drawer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="section-label">Browser CSS Cursor Rules</span>
            <button type="button" className="btn btn-sm" onClick={() => copyText(cssSnippet, 'css')}>
              {copiedCss ? 'Copied' : 'Copy CSS'}
            </button>
          </div>
          <pre className="css-code">{cssSnippet}</pre>
        </div>
      )}
    </section>
  );
};
