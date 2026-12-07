import type { Tx } from '../db/types';

/** Explicit audit-log entry for actions that are not a plain table change (uploads, manual corrections, header edits). */
export async function audit(tx: Tx, actor: string, action: string, entity: string, entityId: string | null, before: unknown, after: unknown, detail?: unknown) {
  await tx.query(`insert into audit_logs (actor, actor_email, action, entity, entity_id, before, after, detail) values ($1::uuid, (select email from profiles where id = $1::uuid), $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)`,
    [actor, action, entity, entityId, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), detail == null ? null : JSON.stringify(detail)]);
}
