import type { IconName } from './takeoff/icons';

/** Every page of a project: its name in the sidebar, its icon, and one line on what it is for. */
export const PAGES: Record<string, { label: string; icon: IconName; about: string }> = {
  overview: { label: 'Overview', icon: 'list', about: '' },
  site: { label: 'Site walk', icon: 'pin', about: 'Walk the site before pricing, so the estimate reflects real conditions.' },
  takeoff: { label: 'Takeoff', icon: 'ruler', about: '' },
  schedules: { label: 'Schedules', icon: 'grid', about: 'Tables read from the drawings, with every doubtful cell checked by you.' },
  estimate: { label: 'Estimate', icon: 'calc', about: 'Quantities from the takeoff, priced by division.' },
  quotes: { label: 'Supplier quotes', icon: 'cart', about: 'Ask suppliers for prices, compare them, and use the best in the estimate.' },
  bids: { label: 'Subs and leveling', icon: 'compare', about: 'Invite subcontractors and compare their bids scope by scope.' },
  qc: { label: 'QC checks', icon: 'check', about: 'What has to be fixed before the number goes out.' },
  proposal: { label: 'Proposal', icon: 'send', about: 'One takeoff, one proposal for each general contractor.' },
  contracts: { label: 'Contracts', icon: 'pencil', about: 'Our contract and the subcontracts, from the first review to the last notice.' },
  submittals: { label: 'Submittals', icon: 'clip', about: 'Product data, shop drawings and samples, tracked by who has them.' },
  purchasing: { label: 'Purchase orders', icon: 'price', about: 'Material ordered for this job, with lead times and deliveries.' },
  documents: { label: 'Documents', icon: 'pages', about: 'Addenda, bulletins and revisions, checked against the takeoff.' },
  field: { label: 'Field reports', icon: 'flag', about: 'What happened on site each day, and how much is installed.' },
  changes: { label: 'Changes and RFIs', icon: 'compare', about: 'Extra work with its price, and questions with their answers.' },
  billing: { label: 'Billing', icon: 'dash', about: 'Pay applications, retainage and lien waivers.' },
  closeout: { label: 'Closeout', icon: 'check', about: 'Punch list and the documents to hand over.' },
  chat: { label: 'Project chat', icon: 'callout', about: '' },
  sharing: { label: 'Shared pages', icon: 'people', about: 'Private pages for the general contractor, suppliers and subs, and the emails sent for this job.' },
  settings: { label: 'Settings', icon: 'gear', about: 'Name, dates and markups of this project.' },
};

/** The order of the job. Scheduling sits between Prepare and Build and is not part of Nexus. */
export const STAGES: { name: string; pages: string[] }[] = [
  { name: 'Bid', pages: ['site', 'takeoff', 'schedules', 'estimate', 'quotes', 'bids', 'qc', 'proposal'] },
  { name: 'Award', pages: ['contracts'] },
  { name: 'Prepare', pages: ['submittals', 'purchasing', 'documents'] },
  { name: 'Build', pages: ['field', 'changes'] },
  { name: 'Get paid', pages: ['billing'] },
  { name: 'Hand over', pages: ['closeout'] },
  { name: 'Together', pages: ['chat', 'sharing'] },
];
export const stageOf = (page: string) => STAGES.find((s) => s.pages.includes(page))?.name ?? '';
