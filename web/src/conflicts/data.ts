import { useQuery } from '@powersync/react';
import { itemsIn, type Conflict, type ConflictDetails } from '@salamifocus/domain';

interface ConflictRow {
  id: string;
  kind: string;
  entity: string;
  entity_id: string;
  details: string;
  raised_at: string;
}

export function useConflictCount(): number {
  const { data } = useQuery<{ count: number }>('SELECT count(*) AS count FROM conflicts WHERE resolved_at IS NULL');
  return data[0]?.count ?? 0;
}

/** The conflicts not dealt with yet, oldest first, and what the items they refer to are called now, by id. */
export function useConflicts(): { conflicts: Conflict[]; names: Record<string, string>; loading: boolean } {
  const { data, isLoading } = useQuery<ConflictRow>('SELECT id, kind, entity, entity_id, details, raised_at FROM conflicts WHERE resolved_at IS NULL ORDER BY raised_at, id');
  const conflicts = data.map(
    (row): Conflict => ({ id: row.id, kind: row.kind, entity: row.entity, entityId: row.entity_id, details: JSON.parse(row.details) as ConflictDetails, raisedAt: row.raised_at }),
  );
  const ids = JSON.stringify([...new Set(conflicts.flatMap(itemsIn))].sort());
  // Deleted items are still here, so they have names too.
  const { data: items, isLoading: namesLoading } = useQuery<{ id: string; name: string }>(
    `WITH wanted AS (SELECT value AS id FROM json_each(?))
     SELECT id, title AS name FROM tasks WHERE id IN (SELECT id FROM wanted) UNION ALL SELECT id, name FROM projects WHERE id IN (SELECT id FROM wanted)
     UNION ALL SELECT id, name FROM folders WHERE id IN (SELECT id FROM wanted) UNION ALL SELECT id, name FROM tags WHERE id IN (SELECT id FROM wanted)`,
    [ids],
  );
  return { conflicts, names: Object.fromEntries(items.map(({ id, name }) => [id, name])), loading: isLoading || namesLoading };
}
