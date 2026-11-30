/** The plain words used for complaints, the same for customers and staff. */
export const TOPICS: Record<string, string> = {
  ACCOUNT: 'My account', DEPOSIT: 'A deposit', WITHDRAWAL: 'A withdrawal', TRANSFER: 'A transfer', LOAN: 'A loan', CARD: 'A card or card payment',
  CHARGES: 'A charge or interest', STAFF_CONDUCT: 'How I was treated', SECURITY: 'Security or fraud', OTHER: 'Something else',
};
export const STATUS_WORDS: Record<string, string> = { OPEN: 'Received', IN_PROGRESS: 'Being looked at', RESOLVED: 'Answered', ESCALATED: 'Referred upward' };
export const OUTCOME_WORDS: Record<string, string> = { UPHELD: 'Upheld: we agreed with you', PARTLY_UPHELD: 'Partly upheld', NOT_UPHELD: 'Not upheld', WITHDRAWN: 'Withdrawn' };
export const CHANNEL_WORDS: Record<string, string> = { APP: 'In the app', OFFICE: 'At the office', PHONE: 'By phone', EMAIL: 'By email or letter', OTHER: 'Other' };
export type ComplaintTone = 'green' | 'amber' | 'red' | 'blue' | 'slate';
export const statusTone = (c: { status: string; overdue?: boolean }): ComplaintTone => (c.status === 'RESOLVED' ? 'green' : c.overdue ? 'red' : c.status === 'OPEN' ? 'amber' : 'blue');
