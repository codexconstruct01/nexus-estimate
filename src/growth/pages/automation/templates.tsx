// Template marketplace: built-in table, workflow, agent and function templates plus community templates, with
// install (navigates to the created item) and a publish dialog for admins.
import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Textarea, Field, Checkbox, Tabs, Badge, Modal, Empty, ErrorBox, Loading, Icon, useToast } from '../../ui.tsx';
import { EntitySelect, useShared, invalidate } from './common.tsx';

const KIND_PATH: Record<string, string> = { table: '/tables', workflow: '/workflows', agent: '/agents', function: '/functions' };
const KIND_ICON: Record<string, string> = { table: 'table', workflow: 'flow', agent: 'bot', function: 'fn' };

interface Item {
  key: string;
  kind: 'table' | 'workflow' | 'agent' | 'function' | 'community';
  target: string; // what install creates
  id: string;
  name: string;
  description: string;
  category: string;
  meta: string;
  mine?: boolean;
}

export function TemplatesPage() {
  const { can, ws } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const [search, setSearch] = useSearchParams();
  const t = useApi<any>('/templates');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [tableTpl, setTableTpl] = useState<Item | null>(null);
  const tab = search.get('kind') ?? 'all';
  const publishOpen = search.get('publish') === '1';

  const items: Item[] = t.data
    ? [
        ...t.data.tables.map((x: any) => ({ key: `t:${x.id}`, kind: 'table', target: 'table', id: x.id, name: x.name, description: x.description, category: x.category, meta: `${x.columns.length} columns · ${x.entity}` })),
        ...t.data.workflows.map((x: any) => ({ key: `w:${x.id}`, kind: 'workflow', target: 'workflow', id: x.id, name: x.name, description: x.description, category: x.category, meta: `${x.steps} steps` })),
        ...t.data.agents.map((x: any) => ({ key: `a:${x.name}`, kind: 'agent', target: 'agent', id: x.name, name: x.name, description: x.description, category: x.kind, meta: `${(x.config.output_fields ?? []).length} output fields · ${(x.config.inputs ?? []).map((i: any) => i.key).join(', ') || 'no inputs'}` })),
        ...t.data.functions.map((x: any) => ({ key: `f:${x.id}`, kind: 'function', target: 'function', id: x.id, name: x.name, description: x.description, category: 'Function', meta: `${x.draft.inputs.length} inputs · ${x.draft.steps.length} steps · ${x.draft.outputs.length} outputs` })),
        ...t.data.community.map((x: any) => ({ key: `c:${x.id}`, kind: 'community', target: x.kind, id: x.id, name: x.name, description: x.description, category: x.category, meta: `${x.kind} · ${fmtNum(x.installs)} install${x.installs === 1 ? '' : 's'} · ${ago(x.created_at)}`, mine: x.workspace_id === ws?.id })),
      ]
    : [];
  const shown = items.filter((i) => (tab === 'all' || i.kind === tab) && (!q || `${i.name} ${i.description} ${i.category}`.toLowerCase().includes(q.toLowerCase())));
  const count = (k: string) => items.filter((i) => i.kind === k).length;

  const install = async (it: Item, extra: Record<string, any> = {}) => {
    setBusy(it.key);
    try {
      const r = await api.post('/templates/install', { kind: it.kind, id: it.id, ...extra });
      invalidate(KIND_PATH[r.kind] ?? '/');
      if (r.kind === 'table') invalidate('/tree');
      toast(`Installed “${it.name}”`);
      nav(`${KIND_PATH[r.kind]}/${r.id}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Templates</h1>
          <div className="sub">Start from proven tables, workflows, research agents and functions. Installing creates an editable copy in this workspace.</div>
        </div>
        {can('admin') && <Button icon="upload" onClick={() => setSearch({ ...(tab !== 'all' ? { kind: tab } : {}), publish: '1' })}>Publish a template</Button>}
      </div>
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <Tabs
          value={tab}
          onChange={(k) => setSearch(k === 'all' ? {} : { kind: k }, { replace: true })}
          tabs={[
            { id: 'all', label: `All (${items.length})` },
            { id: 'table', label: `Tables (${count('table')})` },
            { id: 'workflow', label: `Workflows (${count('workflow')})` },
            { id: 'agent', label: `Agents (${count('agent')})` },
            { id: 'function', label: `Functions (${count('function')})` },
            { id: 'community', label: `Community (${count('community')})` },
          ]}
        />
        <div style={{ width: 260, maxWidth: '100%' }}>
          <Input placeholder="Search templates…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {t.error && <ErrorBox error={t.error} onRetry={t.reload} />}
      {t.loading && !t.data && <Loading />}
      {t.data && !shown.length && (
        <Empty icon="layers" title={q ? 'No templates match' : tab === 'community' ? 'No community templates yet' : 'No templates'}>
          {tab === 'community' ? 'Admins can publish a workflow, agent or function from this workspace as a template.' : 'Try another search.'}
        </Empty>
      )}
      <div className="auto-cards">
        {shown.map((it) => (
          <div key={it.key} className="card auto-card">
            <div className="row">
              <span className="badge accent" style={{ padding: 5 }}><Icon name={KIND_ICON[it.target] ?? 'layers'} size={14} /></span>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="bold ellipsis" title={it.name}>{it.name}</div>
                <div className="tiny faint">{it.kind === 'community' ? 'Community' : it.target} · {it.category}</div>
              </div>
              {it.mine && <Badge tone="info">yours</Badge>}
            </div>
            <div className="desc">{it.description || <span className="faint">No description</span>}</div>
            <div className="tiny faint">{it.meta}</div>
            {can('editor') ? (
              <Button size="sm" variant="primary" icon="download" loading={busy === it.key} disabled={!!busy && busy !== it.key} onClick={() => (it.kind === 'table' ? setTableTpl(it) : install(it))}>
                Install
              </Button>
            ) : (
              <div className="tiny faint">Editors can install templates.</div>
            )}
          </div>
        ))}
      </div>
      {tableTpl && <TableInstallModal item={tableTpl} busy={busy === tableTpl.key} onClose={() => setTableTpl(null)} onInstall={(wb) => install(tableTpl, wb ? { workbook_id: wb } : {})} />}
      {publishOpen && (
        <PublishTemplateModal
          onClose={() => setSearch(tab !== 'all' ? { kind: tab } : {}, { replace: true })}
          onDone={() => {
            t.reload();
            setSearch({ kind: 'community' }, { replace: true });
          }}
        />
      )}
    </div>
  );
}

function TableInstallModal({ item, busy, onClose, onInstall }: { item: Item; busy: boolean; onClose: () => void; onInstall: (workbookId: string | null) => void }) {
  const tree = useShared<any>('/tree');
  const [wb, setWb] = useState('');
  return (
    <Modal
      title={`Install “${item.name}”`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => onInstall(wb || null)}>Create table</Button>
        </>
      }
    >
      <div className="small muted">{item.description}</div>
      <Field label="Workbook" hint="Leave on “New workbook” to create one for this table.">
        <Select value={wb} onChange={(e) => setWb(e.target.value)} placeholder="New workbook" options={(tree.data?.workbooks ?? []).map((w: any) => ({ value: w.id, label: w.name }))} />
      </Field>
    </Modal>
  );
}

// Publish a workflow, agent or function as a template (admins). Connection ids are stripped server-side.
export function PublishTemplateModal({ kind: fixedKind, sourceId, defaultName, defaultDescription, onClose, onDone }: { kind?: 'workflow' | 'agent' | 'function'; sourceId?: string; defaultName?: string; defaultDescription?: string; onClose: () => void; onDone?: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<'workflow' | 'agent' | 'function'>(fixedKind ?? 'workflow');
  const [src, setSrc] = useState(sourceId ?? '');
  const [name, setName] = useState(defaultName ?? '');
  const [description, setDescription] = useState(defaultDescription ?? '');
  const [category, setCategory] = useState('General');
  const [pub, setPub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const path = KIND_PATH[kind];
  const list = useShared<any[]>(path);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/templates/publish', { kind, source_id: src, name: name.trim(), description, category: category.trim() || 'General', public: pub });
      toast(`Template “${name.trim()}” published${pub ? ' publicly' : ' to this workspace'}`);
      // onDone (when given) is responsible for closing the dialog.
      if (onDone) onDone();
      else onClose();
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Publish a template"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="upload" loading={busy} disabled={!src || !name.trim()} onClick={submit}>Publish template</Button>
        </>
      }
    >
      {!fixedKind && (
        <Field label="Type">
          <Select value={kind} options={[{ value: 'workflow', label: 'Workflow' }, { value: 'agent', label: 'Research agent' }, { value: 'function', label: 'Function' }]} onChange={(e) => { setKind(e.target.value as any); setSrc(''); }} />
        </Field>
      )}
      {!sourceId && (
        <Field label="Source">
          <EntitySelect
            path={path}
            value={src}
            onChange={(v) => {
              setSrc(v);
              const s = (list.data ?? []).find((x) => x.id === v);
              if (s) {
                if (!name) setName(s.name);
                if (!description) setDescription(s.description ?? '');
              }
            }}
            toOption={(x) => ({ value: x.id, label: x.name })}
            placeholder={`Choose a ${kind}…`}
            empty={`No ${kind}s in this workspace yet.`}
          />
        </Field>
      )}
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      <Field label="Description">
        <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
      </Field>
      <Field label="Category">
        <Input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} list="tpl-cats" />
        <datalist id="tpl-cats">{['General', 'Inbound', 'Research', 'Signals', 'Data quality', 'Outbound', 'CRM'].map((c) => <option key={c} value={c} />)}</datalist>
      </Field>
      <Checkbox checked={pub} onChange={setPub} label={<span>Make public <span className="small faint">— visible to every workspace on this server (otherwise only this workspace)</span></span>} />
      <div className="small faint">The {kind === 'function' ? 'draft' : kind === 'agent' ? 'current configuration' : 'current draft graph'} is copied. Connection ids are removed so the template works in other workspaces.</div>
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}
