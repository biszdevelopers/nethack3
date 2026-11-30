import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { auditEditionCondition } from "../infrastructure/administration-repository.js";

const editionId = "22222222-2222-4222-8222-222222222222";

function render(): { readonly sql: string; readonly params: unknown[] } {
    return new PgDialect().sqlToQuery(auditEditionCondition(editionId));
}

describe("audit edition filter", () => {
    it("matches edition metadata, the edition entity, and edition-scoped actions", () => {
        const query = render();

        expect(query.sql).toContain(`"audit_logs"."metadata"->>'editionId'`);
        expect(query.sql).toContain(`"audit_logs"."entity_type" = 'competition_edition'`);
        expect(query.sql).toContain(`"audit_logs"."entity_id"`);
        expect(query.params).toEqual([editionId, editionId, editionId]);
    });

    it("binds the edition identifier instead of interpolating it", () => {
        expect(render().sql).not.toContain(editionId);
    });
});
