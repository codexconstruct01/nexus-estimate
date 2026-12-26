import type { MarkStatus } from '../api';

/** QC review states of a mark: a quick sign-off loop for checking a takeoff before it goes out. */
export const REVIEW: Record<Exclude<MarkStatus, ''>, { name: string; glyph: string; color: string; hint: string }> = {
  checked: { name: 'Checked', glyph: '✓', color: '#15803d', hint: 'Quantity and scope checked' },
  question: { name: 'Question', glyph: '?', color: '#b45309', hint: 'Open question / RFI on this mark' },
  fix: { name: 'Needs fix', glyph: '!', color: '#b91c1c', hint: 'Wrong: redraw or correct it' },
};
export const REVIEW_ORDER: MarkStatus[] = ['', 'checked', 'question', 'fix'];
export const reviewName = (s: MarkStatus | undefined) => (s ? REVIEW[s].name : 'Not reviewed');
