import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type TestHarness } from "../support/app-harness.js";
import { queryAsOwner, uniqueEmail } from "../support/test-database.js";

describe("platform user directory", () => {
    let harness: TestHarness;

    beforeAll(async () => {
        harness = await startHarness();
    });

    afterAll(async () => {
        await harness.closeHarness();
    });

    it("lists and returns every account for a global administrator", async () => {
        const admin = await harness.signIn({
            email: uniqueEmail("platform-admin"),
            name: "Platform Administrator",
        });
        const member = await harness.signIn({
            email: uniqueEmail("platform-member"),
            name: "Platform Member",
        });
        await queryAsOwner(
            "insert into global_administrators (user_id, reason) values ($1, 'test bootstrap')",
            [admin.userId],
        );

        const list = await harness.authenticatedRequest(admin, {
            method: "GET",
            url: "/api/v1/admin/users?query=platform",
        });
        expect(list.statusCode).toBe(200);
        const body = list.json() as {
            items: { userId: string; displayName: string; isGlobalAdministrator: boolean }[];
        };
        expect(body.items.some((user) => user.userId === admin.userId)).toBe(true);
        expect(body.items.some((user) => user.userId === member.userId)).toBe(true);
        expect(body.items.find((user) => user.userId === admin.userId)?.isGlobalAdministrator).toBe(
            true,
        );

        const detail = await harness.authenticatedRequest(admin, {
            method: "GET",
            url: `/api/v1/admin/users/${member.userId}`,
        });
        expect(detail.statusCode).toBe(200);
        const user = detail.json() as {
            userId: string;
            memberships: unknown[];
            teams: unknown[];
        };
        expect(user.userId).toBe(member.userId);
        expect(Array.isArray(user.memberships)).toBe(true);
        expect(Array.isArray(user.teams)).toBe(true);
    });

    it("rejects the directory for a non-administrator", async () => {
        const member = await harness.signIn({
            email: uniqueEmail("platform-denied"),
            name: "Platform Denied",
        });
        const response = await harness.authenticatedRequest(member, {
            method: "GET",
            url: "/api/v1/admin/users",
        });
        expect(response.statusCode).toBe(403);
    });
});
