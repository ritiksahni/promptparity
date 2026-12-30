export type AuditStatus = 'matched' | 'duplicate' | 'missing' | 'unexpected' | 'mismatch' | 'ambiguous';

interface Source {
  key?: string;
  action?: string;
  where?: Record<string, string | boolean | number>;
}

export interface AuditMapping {
  /** Use one constant action instead of extracting an action from each row. */
  action?: string;
  intents?: Source;
  receipts?: Source & { id?: string };
  /** Intent field path to receipt field path. */
  compare?: Record<string, string>;
}

export interface AuditResult {
  action: string;
  key: string;
  status: AuditStatus;
  intentRows: number[];
  receipts: { id: string; rows: number[]; differences: string[] }[];
  conflicts: string[];
}

export interface AuditReport {
  compare: Record<string, string>;
  summary: Record<AuditStatus, number> & {
    verdict: 'passed' | 'review';
    actions: number;
    issues: number;
  };
  sources: {
    intents: { rows: number; selected: number };
    receipts: { rows: number; selected: number; distinct: number };
  };
  results: AuditResult[];
}

export const guidance: Readonly<Record<AuditStatus, string>>;
export function audit(intents: readonly object[], receipts: readonly object[], mapping?: AuditMapping): AuditReport;
