export interface MergeConflictLogEntry {
  id: string;
  branch: string;
  base: string;
  sessionName: string;
  detectedAt: string;
  files: string[];
  status: 'unresolved' | 'resolved' | 'abandoned';
  resolvedAt?: string;
  resolution?: string;
  mergeCommit?: string;
}

export const MAX_ENTRIES = 10;

export function trimToMax(
  log: MergeConflictLogEntry[],
  max: number = MAX_ENTRIES,
): MergeConflictLogEntry[] {
  if (log.length <= max) return log;
  return log.slice(0, max);
}

export function appendEntry(
  log: MergeConflictLogEntry[],
  entry: MergeConflictLogEntry,
): MergeConflictLogEntry[] {
  return trimToMax([entry, ...log.filter(e => e.id !== entry.id)]);
}

export function markResolved(
  log: MergeConflictLogEntry[],
  id: string,
  patch: { resolvedAt: string; resolution: string; mergeCommit?: string },
): MergeConflictLogEntry[] {
  return log.map(e =>
    e.id === id
      ? {
          ...e,
          status: 'resolved' as const,
          resolvedAt: patch.resolvedAt,
          resolution: patch.resolution,
          mergeCommit: patch.mergeCommit ?? e.mergeCommit,
        }
      : e,
  );
}

export function markAbandoned(
  log: MergeConflictLogEntry[],
  id: string,
  at: string,
): MergeConflictLogEntry[] {
  return log.map(e =>
    e.id === id ? { ...e, status: 'abandoned' as const, resolvedAt: at } : e,
  );
}

export function renderMarkdown(log: MergeConflictLogEntry[]): string {
  const header = [
    '# Vibeyard merge conflict log',
    '',
    '_Last 10 merge conflicts in this project. Newest first._',
    '',
  ].join('\n');

  if (log.length === 0) return header + '\n';

  const sections = log.map(e => {
    const lines: string[] = [];
    lines.push(`## ${e.sessionName} — ${e.status} (${e.detectedAt})`);
    lines.push(`- **Branch:** ${e.branch} → ${e.base}`);
    lines.push(`- **Files:** ${e.files.length > 0 ? e.files.join(', ') : '—'}`);
    lines.push(
      `- **Resolution:** ${
        e.resolution ?? (e.status === 'unresolved' ? 'unresolved' : '—')
      }`,
    );
    lines.push(`- **Merge commit:** ${e.mergeCommit ?? '—'}`);
    return lines.join('\n');
  });

  return header + '\n' + sections.join('\n\n') + '\n';
}
