import { describe, expect, it } from "vitest";
import type { DatabaseSession } from "../../infrastructure/database/client.js";
import { applyInitialAdministratorGrant, type AdministratorGrantStore } from "../user-service.js";

const session = { organizationId: null, userId: null } as unknown as DatabaseSession;
const grantedAt = new Date("2026-01-01T00:00:00.000Z");
const userId = "11111111-1111-4111-8111-111111111111";
const allowlist = ["admin@example.test"];

class RecordingAdministratorGrantStore implements AdministratorGrantStore {
    readonly grants: { readonly userId: string; readonly grantedAt: Date }[] = [];
    hasAnyCalls = 0;

    constructor(private readonly existingAdministrator: boolean) {}

    async hasAny(): Promise<boolean> {
        this.hasAnyCalls += 1;
        return this.existingAdministrator;
    }

    async grant(_session: DatabaseSession, grantedUserId: string, at: Date): Promise<void> {
        this.grants.push({ userId: grantedUserId, grantedAt: at });
    }
}

describe("initial administrator bootstrap", () => {
    it("grants an allowlisted user when no global administrator exists", async () => {
        const administrators = new RecordingAdministratorGrantStore(false);

        await applyInitialAdministratorGrant(
            administrators,
            allowlist,
            session,
            { id: userId, email: "Admin@Example.test" },
            grantedAt,
        );

        expect(administrators.grants).toEqual([{ userId, grantedAt }]);
    });

    it("does not grant when any global administrator already exists", async () => {
        const administrators = new RecordingAdministratorGrantStore(true);

        await applyInitialAdministratorGrant(
            administrators,
            allowlist,
            session,
            { id: userId, email: "admin@example.test" },
            grantedAt,
        );

        expect(administrators.hasAnyCalls).toBe(1);
        expect(administrators.grants).toEqual([]);
    });

    it("does not re-grant a revoked initial administrator", async () => {
        const administrators = new RecordingAdministratorGrantStore(true);

        await applyInitialAdministratorGrant(
            administrators,
            allowlist,
            session,
            { id: userId, email: "admin@example.test" },
            grantedAt,
        );

        expect(administrators.grants).toEqual([]);
    });
});
