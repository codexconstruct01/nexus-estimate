import type { IconName } from './takeoff/icons';

/** The parts of Nexus that come from Growth: finding companies, tables that fill themselves in, and email campaigns. */
export const GROWTH: [to: string, label: string, icon: IconName][] = [
  ['/campaigns', 'Campaigns', 'send'], ['/inbox', 'Campaign inbox', 'callout'], ['/find', 'Find companies', 'search'], ['/tables', 'Tables', 'grid'], ['/leads', 'Leads and lists', 'people'], ['/mailboxes', 'Mailboxes', 'send'],
];
/** Not in the sidebar, but found by search and from the pages above. */
export const GROWTH_MORE: [to: string, label: string, icon: IconName][] = [
  ['/signals', 'Signals', 'activity'], ['/audiences', 'Audiences', 'people'], ['/records/companies', 'Companies', 'file'], ['/records/people', 'People', 'people'], ['/workflows', 'Automations', 'compare'], ['/agents', 'Research agents', 'search'], ['/functions', 'Functions', 'calc'],
  ['/integrations', 'Data sources', 'plug'], ['/deliverability', 'Deliverability', 'check'], ['/reports', 'Growth reports', 'dash'], ['/outreach/settings', 'Do not contact', 'flag'], ['/settings', 'Growth settings', 'gear'],
];
const ROOTS = ['campaigns', 'inbox', 'find', 'tables', 'leads', 'mailboxes', 'signals', 'audiences', 'records', 'workflows', 'agents', 'account-agents', 'functions', 'templates', 'integrations', 'deliverability', 'reports', 'activity', 'docs', 'outreach', 'settings'];
export const isGrowth = (path: string) => ROOTS.includes(path.split('/')[1]);
