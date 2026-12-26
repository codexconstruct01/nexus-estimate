import { api } from '../api';
import type { FlowData } from './Flow';

/** Calls the desk service (desk/server.js). */
export const desk = <T = unknown>(path: string, init?: Parameters<typeof api>[1]) => api<T>(`/desk${path}`, init);
export const post = <T = unknown>(path: string, json: unknown = {}) => desk<T>(path, { method: 'POST', json });
export const patch = <T = unknown>(path: string, json: unknown) => desk<T>(path, { method: 'PATCH', json });
export const put = <T = unknown>(path: string, json: unknown) => desk<T>(path, { method: 'PUT', json });
export const del = (path: string) => desk(path, { method: 'DELETE' });

export interface Company { name: string; sender: string; title: string; phone: string; address: string }
export interface Supplier {
  id: number; company: string; trade: string; first_name: string; last_name: string; title: string; email: string; phone: string;
  location: string; website: string; notes: string; status: string; quotes: number; asked: number;
}
export interface Item { id: number; package_id: number; description: string; qty: number; unit: string; estimate_line_id: number | null }
export interface Package { id: number; project_id: number; name: string; spec_section: string; quote_due: string; items: Item[] }
export interface Mailbox {
  id: number; email: string; from_name: string; provider: string; smtp_host: string | null; smtp_port: number | null; smtp_secure: number; smtp_user: string | null;
  imap_host: string | null; imap_port: number | null; imap_secure: number; daily_limit: number; min_gap_seconds: number; signature: string;
  status: string; last_error: string | null; last_checked_at: string | null; has_password: boolean; sent_today: number;
 
}
export interface Vendor {
  id: number; supplier_id: number; package_id: number; status: string; reason: string; node: string | null; current_step: number; next_send_at: string | null;
  company: string; first_name: string; last_name: string; title: string; email: string; phone: string; location: string; supplier_status: string;
  package: string; spec_section: string; category: string | null; unread: number; last_activity: string | null; has_quote: number;
}
export interface Variant { id: string; subject: string; body: string }
export interface Step { delay_days: number; variants: Variant[] }
export interface Rules {
  stop_on_reply: boolean; stop_on_no_bid: boolean; pause_on_ooo: boolean; ooo_days: number; stop_on_bounce: boolean; bounce_limit_pct: number;
  trade_quotes: boolean; trade_quotes_n: number; stop_on_bid_date: boolean; call_task: boolean;
}
export interface Task { id: number; vendor_id: number | null; kind: string; title: string }
export interface Campaign {
  id: number; status: string; timezone: string; send_days: number[]; send_start: string; send_end: string; max_new_per_day: number; plans_url: string;
  attach_list: number; rules: Rules; steps: Step[]; vendors: Vendor[]; mailbox_ids: number[]; test_messages: number; in_window: boolean; past_bid_date: boolean;
  flow: FlowData; flow_on: number; track: number; public_url: string; tracked: { step: number; sent: number; opened: number; clicked: number }[];
  variables: string[]; results: { step: number; variant_id: string; sent: number; replied: number }[]; tasks: Task[];
}
export interface Preflight { problems: string[]; notes: string[]; test: boolean; count: number; from: string[] }
export interface Message {
  id: number; direction: 'in' | 'out'; kind: string; step: number | null; subject: string; body: string; from_addr: string; to_addr: string; sent_at: string;
  category: string | null; test: number; files: { id: number; name: string; size: number }[];
}
export interface Thread { vendor: Vendor; project_id: number; messages: Message[] }
export type InboxRow = Vendor & { project_id: number; project: string; snippet: string; replied_at: string; test: number };
export interface QuoteColumn {
  id: number; supplier_id: number; company: string; quote_no: string; received_on: string; valid_until: string; lead_days: number | null; freight: number;
  exclusions: string; prices: Record<string, number>; base: number; missing: string[]; leveled: number;
}
export interface Comparison { package: Package; rows: (Item & { prices: (number | null)[]; low: number | null; average: number | null })[]; columns: QuoteColumn[]; unpriced: string[]; split_total: number }

export const CATEGORY: Record<string, [label: string, badge: string]> = {
  quote: ['Quote', 'ok'], interested: ['Will quote', 'accent'], question: ['Question', 'warn'], no_bid: ['No bid', 'danger'],
  out_of_office: ['Out of office', ''], wrong_person: ['Wrong person', 'warn'], do_not_contact: ['Do not contact', 'danger'], other: ['Other', ''],
};

/** One word for where a supplier stands on a package, and its badge and square colour. */
export function vendorState(v: Vendor): [label: string, badge: string, dot: string] {
  if (v.has_quote || v.category === 'quote') return ['Quote received', 'ok', 'ok'];
  if (v.status === 'bounced') return ['Bounced', 'danger', 'out'];
  if (v.supplier_status === 'do not contact') return ['Do not contact', 'danger', 'out'];
  if (v.status === 'error') return ['Needs a look', 'danger', 'bad'];
  if (v.status === 'declined' || v.category === 'no_bid') return ['No bid', 'danger', 'bad'];
  if (v.category === 'question' || v.category === 'wrong_person') return [CATEGORY[v.category][0], 'warn', 'warn'];
  if (v.category === 'interested') return ['Will quote', 'accent', 'accent'];
  if (v.category === 'other') return ['Replied', 'accent', 'accent'];
  if (v.status === 'queued') return ['Not asked yet', '', 'new'];
  if (v.category === 'out_of_office') return ['Out of office', '', 'mute'];
  if (v.status === 'in_progress' || v.status === 'sending') return ['Following up', '', 'mute'];
  if (v.status === 'stopped') return ['Stopped', '', 'mute'];
  return ['No reply', '', 'mute'];
}

export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const day = (d: string) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
