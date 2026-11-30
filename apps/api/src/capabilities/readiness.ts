import { and, eq } from "drizzle-orm";
import type { DatabaseExecutor } from "../infrastructure/database/client.js";
import { judgingRubrics } from "../infrastructure/database/schema/index.js";

/**
 * Composition-root readiness adapter for capabilities that cannot depend on
 * judging. Judging exposes no rubric-readiness contract, so this reads the
 * rubric table read-only inside the caller's publishing transaction, which
 * already carries the tenant context.
 */
export async function hasActiveJudgingRubric(
    db: DatabaseExecutor,
    organizationId: string,
    editionId: string,
): Promise<boolean> {
    const rows = await db
        .select({ id: judgingRubrics.id })
        .from(judgingRubrics)
        .where(
            and(
                eq(judgingRubrics.organizationId, organizationId),
                eq(judgingRubrics.editionId, editionId),
                eq(judgingRubrics.active, true),
            ),
        )
        .limit(1);
    return rows.length > 0;
}
