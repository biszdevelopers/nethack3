import { describe, expect, it } from "vitest";
import { teamDetailSchema, type TeamDetail } from "@nethack/contracts";

const organizationId = "11111111-1111-4111-8111-111111111111";
const editionId = "22222222-2222-4222-8222-222222222222";
const teamId = "33333333-3333-4333-8333-333333333333";
const userId = "55555555-5555-4555-8555-555555555555";

function detail(email: string | null): TeamDetail {
    return {
        id: teamId,
        organizationId,
        editionId,
        divisionId: null,
        name: "Fixture Team",
        description: "",
        status: "forming",
        statusReason: "",
        lockedAt: null,
        captainUserId: userId,
        memberCount: 1,
        maxMembers: 4,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        members: [
            {
                userId,
                displayName: "Captain",
                email,
                avatarUrl: null,
                role: "captain",
                joinedAt: "2026-01-01T00:00:00.000Z",
            },
        ],
        invitations: [],
    };
}

describe("TeamDetail member email", () => {
    it("keeps member emails when the response is parsed", () => {
        const parsed = teamDetailSchema.parse(detail("captain@example.test"));
        expect(parsed.members[0]?.email).toBe("captain@example.test");
    });

    it("allows a member without an email address", () => {
        const parsed = teamDetailSchema.parse(detail(null));
        expect(parsed.members[0]?.email).toBeNull();
    });
});
