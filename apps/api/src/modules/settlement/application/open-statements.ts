import { Prisma } from '../../../generated/prisma/client.js';

/**
 * A statement (alias `s`) whose remainder, `net − paid + collected`, is still its own: approved
 * onwards and not carried by an approved statement (settlement-lifecycle §4.5). The one definition
 * of "outstanding", used by the invariant check and the in-flight report. A source is "carried"
 * only once its carrier is approved; until then it is still open.
 */
export const HOLDS_OUTSTANDING = Prisma.sql`s.status NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED')
  AND NOT EXISTS (
    SELECT 1 FROM settlement_carries c
    JOIN settlement_statements t ON t.id = c.to_statement_id
    WHERE c.from_statement_id = s.id
      AND t.status NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED'))`;
