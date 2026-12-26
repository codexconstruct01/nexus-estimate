// Tables home: folders, workbooks and tables with create, rename, move, duplicate and delete.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Field, Modal, Menu, Icon, Empty, ErrorBox, Loading, useConfirm, useAction, Seg, Badge } from '../../ui.tsx';

const ENTITIES = [
  { value: 'companies', label: 'Companies' },
  { value: 'people', label: 'People' },
  { value: 'jobs', label: 'Jobs' },
  { value: 'generic', label: 'Blank' },
];

export function NewTableDialog({ onClose, workbooks, defaultWorkbook }: { onClose: () => void; workbooks: any[]; defaultWorkbook?: string }) {
  const nav = useNavigate();
  const { run, busy } = useAction();
  const [name, setName] = useState('');
  const [entity, setEntity] = useState('companies');
  const [wb, setWb] = useState(defaultWorkbook ?? '');
  const [newWb, setNewWb] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const create = () =>
    run(async () => {
      const t = await api.post('/tables', { name: name || file?.name.replace(/\.(csv|xlsx)$/i, '') || 'Untitled table', entity: file ? 'generic' : entity, workbook_id: wb || undefined, workbook_name: !wb ? newWb || name || undefined : undefined, columns: file ? [] : undefined });
      if (file) {
        const fmt = /\.xlsx$/i.test(file.name) ? 'xlsx' : 'csv';
        await api.upload(`/tables/${t.id}/import?format=${fmt}&create_columns=true`, file, fmt === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv');
      }
      onClose();
      nav(`/tables/${t.id}`);
    });
  return (
    <Modal title="New table" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={create}>Create table</Button></>}>
      <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Texas construction companies" /></Field>
      <Field label="Start from">
        <Seg value={file ? 'file' : 'blank'} onChange={(v) => (v === 'blank' ? setFile(null) : document.getElementById('nt-file')?.click())} options={[{ value: 'blank', label: 'Template' }, { value: 'file', label: 'Import CSV / XLSX' }]} />
        <input id="nt-file" type="file" accept=".csv,.xlsx,text/csv" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {file && <div className="small muted">{file.name} · {(file.size / 1024).toFixed(0)} KB — columns are created from the header row</div>}
      </Field>
      {!file && (
        <Field label="Table type" hint="Sets the starting columns; you can add any column later.">
          <Seg value={entity} onChange={setEntity} options={ENTITIES} />
        </Field>
      )}
      <Field label="Workbook">
        <Select value={wb} onChange={(e) => setWb(e.target.value)} options={[{ value: '', label: '+ New workbook' }, ...workbooks.map((w) => ({ value: w.id, label: w.name }))]} />
      </Field>
      {!wb && <Field label="New workbook name"><Input value={newWb} onChange={(e) => setNewWb(e.target.value)} placeholder={name || 'Workbook'} /></Field>}
    </Modal>
  );
}

export function TablesBrowser() {
  const { can } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useSearchParams();
  const { data, error, loading, reload } = useApi<any>('/tree');
  const [filter, setFilter] = useState('');
  const [showNew, setShowNew] = useState(q.get('new') === '1');
  const [newWbIn, setNewWbIn] = useState<string | undefined>();
  const [rename, setRename] = useState<{ kind: 'workbook' | 'folder' | 'table'; id: string; name: string } | null>(null);
  const [move, setMove] = useState<{ kind: 'workbook' | 'table'; id: string; to: string } | null>(null);
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({});
  const confirm = useConfirm();
  const { run } = useAction();
  useEffect(() => {
    if (q.get('new') === '1') setShowNew(true);
  }, [q]);
  const workbooks = data?.workbooks ?? [];
  const folders = data?.folders ?? [];
  const match = (s: string) => !filter || s.toLowerCase().includes(filter.toLowerCase());
  const visibleWb = useMemo(() => workbooks.filter((w: any) => match(w.name) || w.tables.some((t: any) => match(t.name))), [workbooks, filter]);
  if (loading && !data) return <Loading />;
  const closeNew = () => {
    setShowNew(false);
    setNewWbIn(undefined);
    if (q.get('new')) setQ({});
    reload();
  };

  const wbCard = (w: any) => (
    <div key={w.id} className="card" style={{ overflow: 'hidden' }}>
      <div className="card-head">
        <div className="row grow" style={{ minWidth: 0 }}>
          <Icon name="book" />
          <b className="ellipsis">{w.name}</b>
          <span className="tiny faint">{w.tables.length} table{w.tables.length === 1 ? '' : 's'}</span>
        </div>
        {can('editor') && (
          <Menu
            align="right"
            trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="Workbook actions" />}
            items={[
              { label: 'New table here', icon: 'plus', onClick: () => { setNewWbIn(w.id); setShowNew(true); } },
              { label: 'Rename', icon: 'edit', onClick: () => setRename({ kind: 'workbook', id: w.id, name: w.name }) },
              { label: 'Move to folder', icon: 'folder', onClick: () => setMove({ kind: 'workbook', id: w.id, to: w.folder_id ?? '' }) },
              'sep',
              { label: 'Delete workbook', icon: 'trash', danger: true, onClick: async () => { if (await confirm({ title: `Delete "${w.name}"?`, body: `This deletes ${w.tables.length} table(s) and all their rows.`, danger: true, confirmLabel: 'Delete', typeToConfirm: w.tables.length ? w.name : undefined })) run(() => api.del(`/workbooks/${w.id}`).then(reload), 'Workbook deleted'); } },
            ]}
          />
        )}
      </div>
      {w.tables.filter((t: any) => match(t.name) || match(w.name)).map((t: any) => (
        <div key={t.id} className="list-item click" onClick={() => nav(`/tables/${t.id}`)}>
          <Icon name="table" />
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="ellipsis bold">{t.name}</div>
            <div className="tiny faint">{fmtNum(t.row_count)} rows · updated {ago(t.updated_at)}</div>
          </div>
          <Badge>{t.entity}</Badge>
          {can('editor') && (
            <span onClick={(e) => e.stopPropagation()}>
              <Menu
                align="right"
                trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="Table actions" />}
                items={[
                  { label: 'Rename', icon: 'edit', onClick: () => setRename({ kind: 'table', id: t.id, name: t.name }) },
                  { label: 'Duplicate', icon: 'copy', onClick: () => run(() => api.post(`/tables/${t.id}/duplicate`, { with_rows: true }).then((c) => nav(`/tables/${c.id}`)), 'Table duplicated') },
                  { label: 'Duplicate structure only', icon: 'copy', onClick: () => run(() => api.post(`/tables/${t.id}/duplicate`, { with_rows: false }).then(reload), 'Structure copied') },
                  { label: 'Move to workbook', icon: 'book', onClick: () => setMove({ kind: 'table', id: t.id, to: w.id }) },
                  'sep',
                  { label: 'Delete table', icon: 'trash', danger: true, onClick: async () => { if (await confirm({ title: `Delete "${t.name}"?`, body: `${fmtNum(t.row_count)} rows will be permanently removed.`, danger: true, confirmLabel: 'Delete' })) run(() => api.del(`/tables/${t.id}`).then(reload), 'Table deleted'); } },
                ]}
              />
            </span>
          )}
        </div>
      ))}
      {!w.tables.length && <div className="faint small" style={{ padding: 12 }}>Empty workbook</div>}
    </div>
  );

  const root = visibleWb.filter((w: any) => !w.folder_id || !folders.some((f: any) => f.id === w.folder_id));
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Tables</h1>
          <div className="sub">Workbooks group related tables. Add enrichment, waterfall, AI, formula and lookup columns to any table.</div>
        </div>
        <div className="row wrap">
          <Input placeholder="Filter tables…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 200 }} />
          {can('editor') && <Button icon="folder" onClick={() => run(async () => { const name = prompt('Folder name'); if (name) { await api.post('/folders', { name }); reload(); } })}>New folder</Button>}
          {can('editor') && <Button icon="plus" variant="primary" onClick={() => setShowNew(true)}>New table</Button>}
        </div>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {!workbooks.length && !error ? (
        <div className="card">
          <Empty icon="table" title="Create your first table" action={can('editor') ? <Button variant="primary" onClick={() => setShowNew(true)}>New table</Button> : undefined}>
            Import a CSV, start from a companies or people template, or send search results from Find leads.
          </Empty>
        </div>
      ) : (
        <div className="col gap-lg">
          {folders.map((f: any) => {
            const inF = visibleWb.filter((w: any) => w.folder_id === f.id);
            const open = openFolders[f.id] !== false;
            return (
              <div key={f.id}>
                <div className="row mb">
                  <Button variant="ghost" size="sm" icon={open ? 'chevDown' : 'chevRight'} onClick={() => setOpenFolders({ ...openFolders, [f.id]: !open })}>{f.name}</Button>
                  <span className="tiny faint">{inF.length} workbook{inF.length === 1 ? '' : 's'}</span>
                  {can('editor') && (
                    <Menu
                      trigger={(o) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={o} aria-label="Folder actions" />}
                      items={[
                        { label: 'Rename', icon: 'edit', onClick: () => setRename({ kind: 'folder', id: f.id, name: f.name }) },
                        { label: 'Delete folder', icon: 'trash', danger: true, onClick: async () => { if (await confirm({ title: `Delete folder "${f.name}"?`, body: 'Workbooks inside move to the top level; nothing is deleted.' })) run(() => api.del(`/folders/${f.id}`).then(reload)); } },
                      ]}
                    />
                  )}
                </div>
                {open && <div className="grid auto">{inF.map(wbCard)}</div>}
              </div>
            );
          })}
          <div className="grid auto">{root.map(wbCard)}</div>
        </div>
      )}
      {showNew && <NewTableDialog onClose={closeNew} workbooks={workbooks} defaultWorkbook={newWbIn} />}
      {rename && (
        <Modal title={`Rename ${rename.kind}`} onClose={() => setRename(null)} footer={<><Button onClick={() => setRename(null)}>Cancel</Button><Button variant="primary" onClick={() => run(async () => { const path = rename.kind === 'table' ? `/tables/${rename.id}` : rename.kind === 'workbook' ? `/workbooks/${rename.id}` : `/folders/${rename.id}`; await api.patch(path, { name: rename.name }); setRename(null); reload(); }, 'Renamed')}>Save</Button></>}>
          <Field label="Name"><Input autoFocus value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} /></Field>
        </Modal>
      )}
      {move && (
        <Modal title={move.kind === 'table' ? 'Move table to workbook' : 'Move workbook to folder'} onClose={() => setMove(null)} footer={<><Button onClick={() => setMove(null)}>Cancel</Button><Button variant="primary" onClick={() => run(async () => { if (move.kind === 'table') await api.patch(`/tables/${move.id}`, { workbook_id: move.to }); else await api.patch(`/workbooks/${move.id}`, { folder_id: move.to || null }); setMove(null); reload(); }, 'Moved')}>Move</Button></>}>
          <Select value={move.to} onChange={(e) => setMove({ ...move, to: e.target.value })} options={move.kind === 'table' ? workbooks.map((w: any) => ({ value: w.id, label: w.name })) : [{ value: '', label: '(top level)' }, ...folders.map((f: any) => ({ value: f.id, label: f.name }))]} />
        </Modal>
      )}
    </div>
  );
}
