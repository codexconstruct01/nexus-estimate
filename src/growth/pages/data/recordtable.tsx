// Record list table shared by /records and audience members: entity-specific columns, sortable headers,
// optional extra data columns and row selection.
import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fmtNum, ago } from '../../api.ts';
import { ValueText, Icon } from '../../ui.tsx';
import { type Entity, RecordLink } from './shared.tsx';

interface Col {
  key: string;
  label: string;
  sort?: string;
  get: (r: any) => React.ReactNode;
}

const COLS: Record<Entity, Col[]> = {
  companies: [
    { key: 'name', label: 'Name', sort: 'name', get: (r) => <RecordLink entity="companies" r={r} /> },
    { key: 'domain', label: 'Domain', sort: 'domain', get: (r) => (r.domain ? <a href={`https://${r.domain}`} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>{r.domain}</a> : <span className="faint">—</span>) },
    { key: 'industry', label: 'Industry', sort: 'industry', get: (r) => <ValueText value={r.data?.industry} max={40} /> },
    { key: 'country', label: 'Country', sort: 'country', get: (r) => <ValueText value={r.data?.country} max={30} /> },
    { key: 'employees', label: 'Employees', sort: 'employees', get: (r) => fmtNum(r.data?.employees) },
    { key: 'score', label: 'Score', sort: 'score', get: (r) => fmtNum(r.score, 1) },
    { key: 'updated_at', label: 'Updated', sort: 'updated_at', get: (r) => <span className="faint nowrap">{ago(r.updated_at)}</span> },
  ],
  people: [
    { key: 'full_name', label: 'Name', sort: 'full_name', get: (r) => <RecordLink entity="people" r={r} /> },
    { key: 'title', label: 'Title', sort: 'title', get: (r) => <ValueText value={r.title} max={50} /> },
    { key: 'company', label: 'Company', get: (r) => (r.company ? <Link to={`/records/companies/${r.company.id}`} onClick={(e) => e.stopPropagation()}>{r.company.name || r.company.domain}</Link> : <span className="faint">—</span>) },
    { key: 'email', label: 'Email', sort: 'email', get: (r) => <ValueText value={r.email} max={40} /> },
    { key: 'seniority', label: 'Seniority', sort: 'seniority', get: (r) => <ValueText value={r.data?.seniority} max={20} /> },
    { key: 'score', label: 'Score', sort: 'score', get: (r) => fmtNum(r.score, 1) },
    { key: 'updated_at', label: 'Updated', sort: 'updated_at', get: (r) => <span className="faint nowrap">{ago(r.updated_at)}</span> },
  ],
};

// Core column, company.* (only name/domain are joined into list results) or a data key.
function extraValue(r: any, k: string) {
  if (k.startsWith('company.')) return r.company?.[k.slice(8)];
  if (k !== 'data' && Object.hasOwn(r, k)) return r[k];
  return r.data?.[k];
}

export function RecordTable({ entity, items, sort, dir, onSort, selected, onSelect, extra = [] }: { entity: Entity; items: any[]; sort?: string; dir?: 'asc' | 'desc'; onSort?: (field: string) => void; selected?: Set<string>; onSelect?: (next: Set<string>) => void; extra?: string[] }) {
  const nav = useNavigate();
  const cols: Col[] = [
    ...COLS[entity],
    ...extra.filter((k) => !COLS[entity].some((c) => c.key === k)).map((k) => ({ key: k, label: k.replace(/_/g, ' '), sort: k.startsWith('company.') ? undefined : k, get: (r: any) => <ValueText value={extraValue(r, k)} max={50} /> })),
  ];
  const allOn = !!selected && items.length > 0 && items.every((i) => selected.has(i.id));
  const toggle = (id: string) => {
    if (!selected || !onSelect) return;
    const n = new Set(selected);
    n.has(id) ? n.delete(id) : n.add(id);
    onSelect(n);
  };
  return (
    <div className="table-wrap">
      <table className="list">
        <thead>
          <tr>
            {onSelect && (
              <th style={{ width: 32 }}>
                <input type="checkbox" aria-label="Select all on this page" checked={allOn} onChange={() => {
                  const n = new Set(selected);
                  for (const i of items) allOn ? n.delete(i.id) : n.add(i.id);
                  onSelect(n);
                }} />
              </th>
            )}
            {cols.map((c) => (
              <th key={c.key}>
                {c.sort && onSort ? (
                  <button type="button" onClick={() => onSort(c.sort!)} style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }} aria-label={`Sort by ${c.label}`}>
                    {c.label}
                    {sort === c.sort ? <Icon name="chevDown" size={12} style={{ transform: dir === 'asc' ? 'rotate(180deg)' : undefined }} /> : null}
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id} className="click" onClick={() => nav(`/records/${entity}/${r.id}`)}>
              {onSelect && (
                <td onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" aria-label="Select row" checked={!!selected?.has(r.id)} onChange={() => toggle(r.id)} />
                </td>
              )}
              {cols.map((c) => (
                <td key={c.key} style={{ maxWidth: 280 }} className="ellipsis">{c.get(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
