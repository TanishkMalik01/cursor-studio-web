import React from 'react';
import { CURSOR_ALIASES, ESSENTIAL_ROLE_IDS, EXTRA_ROLE_IDS, ROLES_BY_ID } from '../data/aliases';
import type { CursorItem } from '../types';

interface RoleMappingTableProps {
  mode: 'pack' | 'import';
  items: CursorItem[];
  selectedItemId: string | null;
  onSelectItem: (id: string) => void;
  onChangeRole: (itemId: string, roleId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onUploadForRole: (roleId: string, file: File) => void;
}

export const RoleMappingTable: React.FC<RoleMappingTableProps> = ({
  mode,
  items,
  selectedItemId,
  onSelectItem,
  onChangeRole,
  onRemoveItem,
  onUploadForRole,
}) => {
  if (mode === 'pack') {
    const byRole = new Map<string, CursorItem>();
    for (const item of items) {
      if (item.role !== 'skip') byRole.set(item.role, item);
    }

    const renderGroup = (title: string, roleIds: string[]) => (
      <>
        <tr>
          <td
            colSpan={5}
            style={{
              background: 'var(--bg)',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--muted)',
              padding: '6px 12px',
            }}
          >
            {title}
          </td>
        </tr>
        {roleIds.map((roleId) => {
          const def = ROLES_BY_ID[roleId];
          const assigned = byRole.get(roleId);
          const isSelected = Boolean(assigned && assigned.id === selectedItemId);
          return (
            <tr
              key={roleId}
              className={isSelected ? 'selected-row' : undefined}
              onClick={() => assigned && onSelectItem(assigned.id)}
              style={{ cursor: assigned ? 'pointer' : 'default' }}
            >
              <td style={{ width: 52 }}>
                <div className="table-thumb">
                  {assigned ? <img src={assigned.previewUrl} alt={def.label} /> : <span className="mono" style={{ color: 'var(--muted)', fontSize: 10 }}>—</span>}
                </div>
              </td>
              <td>
                <div style={{ fontWeight: 500 }}>{def.label}</div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {def.canonical} · {def.description}
                </div>
              </td>
              <td>
                {assigned ? (
                  <span className="mono" style={{ fontSize: 12 }}>
                    {assigned.name}
                    {assigned.frames.length > 1 ? ` (${assigned.frames.length}f)` : ''}
                  </span>
                ) : (
                  <span style={{ color: 'var(--muted)', fontSize: 12 }}>Inherits fallback</span>
                )}
              </td>
              <td className="mono" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                {assigned ? `${Math.round(assigned.hotspotX * 100)}%, ${Math.round(assigned.hotspotY * 100)}%` : '—'}
              </td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <label className="btn btn-sm" style={{ marginRight: assigned ? 6 : 0 }}>
                  {assigned ? 'Replace' : 'Add'}
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,.bmp,.svg,.gif,.cur,.ani,.ico"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onUploadForRole(roleId, f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {assigned && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(assigned.id);
                    }}
                  >
                    Clear
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </>
    );

    return (
      <section className="panel" aria-label="Full pack roles">
        <div className="panel-head">
          <span className="panel-title">Cursor Roles ({byRole.size} / {CURSOR_ALIASES.roles.length} assigned)</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
            Missing slots inherit from fallback theme
          </span>
        </div>
        <div className="table-wrap">
          <table className="role-table">
            <thead>
              <tr>
                <th>Prev</th>
                <th>Role / X11 Name</th>
                <th>Source File</th>
                <th>Hotspot</th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {renderGroup('Essential desktop pointers (13)', ESSENTIAL_ROLE_IDS)}
              {renderGroup('Extra pointers (8)', EXTRA_ROLE_IDS)}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  // Import / Windows mode: list every imported file and let the user adjust role mapping.
  return (
    <section className="panel" aria-label="Imported cursor file mapping">
      <div className="panel-head">
        <span className="panel-title">Mapped Files ({items.length})</span>
        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
          Click a row to edit its hotspot above
        </span>
      </div>
      <div className="table-wrap">
        <table className="role-table">
          <thead>
            <tr>
              <th>Prev</th>
              <th>File</th>
              <th>Assigned Role</th>
              <th>Source</th>
              <th>Hotspot</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--muted)', padding: '18px 12px', textAlign: 'center' }}>
                  No files imported yet. Drop a Windows cursor <code>.zip</code>, <code>Install.inf</code>, <code>.cur</code>, <code>.ani</code>, or portable <code>cursor-pack.zip</code> above.
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const isSelected = item.id === selectedItemId;
                return (
                  <tr
                    key={item.id}
                    className={isSelected ? 'selected-row' : undefined}
                    onClick={() => onSelectItem(item.id)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td style={{ width: 52 }}>
                      <div className="table-thumb">
                        <img src={item.previewUrl} alt={item.name} />
                      </div>
                    </td>
                    <td>
                      <div className="mono" style={{ fontSize: 12, fontWeight: 500 }}>{item.name}</div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        .{item.format} · {item.frames[0]?.width}×{item.frames[0]?.height}
                        {item.frames.length > 1 ? ` · ${item.frames.length} frames` : ''}
                      </div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <select
                        className="select-input"
                        value={item.role}
                        onChange={(e) => onChangeRole(item.id, e.target.value)}
                      >
                        <option value="skip">Skip (do not include)</option>
                        {CURSOR_ALIASES.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label} ({r.canonical})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className={`tag ${item.confidence}`}>{item.confidence}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                      {Math.round(item.hotspotX * 100)}%, {Math.round(item.hotspotY * 100)}%
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveItem(item.id);
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
