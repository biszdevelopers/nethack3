import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { ConflictError, NotFoundError } from "../../../core/errors.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { CompetitionsContract, EditionSummary } from "../../competitions/contracts.js";
import type { OrganizationsContract } from "../../organizations/contracts.js";
import type { ParticipantsContract } from "../../participants/contracts.js";
import type { SubmissionsContract } from "../../submissions/contracts.js";
import { TeamService } from "../application/team-service.js";
import type { TeamRepository, TeamRow } from "../infrastructure/team-repository.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const editionId = "22222222-2222-4222-8222-222222222222";
const otherEditionId = "22222222-2222-4222-8222-222222222229";
const teamId = "33333333-3333-4333-8333-333333333333";
const divisionId = "44444444-4444-4444-8444-444444444444";
const userId = "55555555-5555-4555-8555-555555555555";
const actor = { userId, ip: null };

function edition(overrides: Partial<EditionSummary> = {}): EditionSummary {
    return {
        id: editionId,
        organizationId,
        seriesId: "66666666-6666-4666-8666-666666666666",
        seriesName: "Series",
        name: "Edition",
        slug: "edition",
        description: "",
        status: "active",
        timezone: "UTC",
        registrationOpensAt: null,
        registrationClosesAt: null,
        startsAt: null,
        endsAt: null,
        teamMinSize: 1,
        teamMaxSize: 4,
        maxParticipants: null,
        rulesMarkdown: "",
        publishedAt: null,
        themeName: null,
        themeDescription: null,
        showScores: false,
        showRanking: false,
        ...overrides,
    };
}

function teamRow(overrides: Partial<TeamRow> = {}): TeamRow {
    return {
        id: teamId,
        organizationId,
        editionId,
        divisionId,
        name: "Fixture Team",
        description: "",
        status: "forming",
        statusReason: "",
        lockedAt: null,
        captainUserId: userId,
        maxMembers: 4,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        ...overrides,
    };
}

function auth(): AuthContext {
    return {
        method: "session",
        sessionId: null,
        sessionTokenHash: null,
        csrfToken: null,
        csrfHash: null,
        user: {
            id: userId,
            displayName: "Captain",
            email: "captain@example.test",
            avatarUrl: null,
            locale: "en",
            status: "active",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        memberships: [],
        globalAdministrator: false,
        permissions: [],
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    };
}

function serviceFor(options: {
    readonly team: TeamRow;
    readonly repository?: Record<string, unknown>;
    readonly edition?: EditionSummary;
    readonly divisionMax?: number;
    readonly now?: Date;
}): {
    readonly service: TeamService;
    readonly audit: { readonly record: ReturnType<typeof vi.fn> };
    readonly repository: Record<string, ReturnType<typeof vi.fn>>;
} {
    const now = options.now ?? new Date("2026-01-02T00:00:00.000Z");
    const session = { db: {}, organizationId, userId } as unknown as DatabaseSession;
    const database = {
        transaction: async (
            _options: unknown,
            work: (current: DatabaseSession) => Promise<unknown>,
        ) => work(session),
    } as unknown as DatabaseConnection;
    const repository = {
        findByIdForUpdate: vi.fn(async () => options.team),
        countMembers: vi.fn(async () => 1),
        countPendingInvitations: vi.fn(async () => 0),
        update: vi.fn(async () => options.team),
        delete: vi.fn(async () => true),
        userByEmail: vi.fn(async () => null),
        findInvitationByTeamAndEmail: vi.fn(async () => null),
        updateMemberRole: vi.fn(async () => true),
        insertInvitation: vi.fn(async () => ({
            id: "77777777-7777-4777-8777-777777777777",
            createdAt: now,
        })),
        ...options.repository,
    } as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const audit = { record: vi.fn(async () => undefined) };
    const competitions = {
        getEdition: async () => options.edition ?? edition(),
        getDivision: async () =>
            options.divisionMax === undefined
                ? null
                : {
                      id: divisionId,
                      organizationId,
                      editionId,
                      name: "Open",
                      slug: "open",
                      description: "",
                      minTeamSize: null,
                      maxTeamSize: options.divisionMax,
                  },
    } as unknown as CompetitionsContract;
    const service = new TeamService(
        database,
        repository as unknown as TeamRepository,
        { publish: vi.fn(async () => undefined) } as unknown as OutboxPublisher,
        audit as unknown as AuditLogger,
        { now: () => now } as Clock,
        competitions,
        {} as ParticipantsContract,
        {
            getMembershipRole: async () => "participant",
            getSummary: async () => ({ id: organizationId, name: "Organization" }),
        } as unknown as OrganizationsContract,
        () => ({}) as SubmissionsContract,
    );
    return { service, audit, repository };
}

describe("TeamService live size limits", () => {
    it("enforces the division maximum instead of the stored team maximum", async () => {
        const { service, repository } = serviceFor({
            team: teamRow({ maxMembers: 4 }),
            divisionMax: 2,
            repository: { countMembers: vi.fn(async () => 2) },
        });

        await expect(
            service.invite(auth(), organizationId, teamId, { email: "other@example.test" }, null),
        ).rejects.toThrow(/team is full/i);
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("stores the live maximum when an invitation is sent", async () => {
        const { service, repository } = serviceFor({
            team: teamRow({ maxMembers: 3 }),
            divisionMax: 2,
            repository: { countMembers: vi.fn(async () => 1) },
        });

        await service.invite(auth(), organizationId, teamId, { email: "other@example.test" }, null);

        expect(repository.update).toHaveBeenCalledWith(
            expect.anything(),
            teamId,
            expect.objectContaining({ maxMembers: 2 }),
        );
    });
});

describe("TeamService submission window", () => {
    it("refuses team changes after the deadline", async () => {
        const { service, repository } = serviceFor({
            team: teamRow(),
            edition: edition({
                status: "active",
                endsAt: "2026-01-01T00:00:00.000Z",
            }),
        });

        await expect(
            service.update(
                auth(),
                organizationId,
                teamId,
                "participant",
                { description: "Too late." },
                null,
            ),
        ).rejects.toThrow(/deadline has passed/i);
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("refuses invites before the window opens", async () => {
        const { service } = serviceFor({
            team: teamRow(),
            edition: edition({ startsAt: "2026-06-01T00:00:00.000Z" }),
        });

        await expect(
            service.invite(auth(), organizationId, teamId, { email: "other@example.test" }, null),
        ).rejects.toThrow(/not opened/i);
    });
});

describe("TeamService status override", () => {
    it("restores a withdrawn team and audits the override", async () => {
        const { service, audit, repository } = serviceFor({
            team: teamRow({ status: "withdrawn", statusReason: "Withdrew early." }),
        });

        await service.overrideTeamStatus(actor, organizationId, teamId, "ready", "");

        expect(repository.update).toHaveBeenCalledWith(
            expect.anything(),
            teamId,
            expect.objectContaining({ status: "ready", statusReason: "" }),
        );
        expect(audit.record).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                action: "team.status.overridden",
                metadata: {
                    from: "withdrawn",
                    status: "ready",
                    reason: "",
                    before: { status: "withdrawn" },
                    after: { status: "ready" },
                },
            }),
        );
    });

    it("keeps a disbanded team terminal", async () => {
        const { service, repository } = serviceFor({
            team: teamRow({ status: "disbanded" }),
        });

        await expect(
            service.overrideTeamStatus(actor, organizationId, teamId, "forming", ""),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(repository.update).not.toHaveBeenCalled();
    });
});

describe("TeamService captain transfer", () => {
    it("refuses captain transfer while the team is locked after submission", async () => {
        const { service, repository } = serviceFor({
            team: teamRow({
                lockedAt: new Date("2026-01-02T00:00:00.000Z"),
            }),
        });

        await expect(
            service.transferCaptain(
                auth(),
                organizationId,
                teamId,
                "99999999-9999-4999-8999-999999999999",
                "participant",
                null,
            ),
        ).rejects.toThrow(/locked/i);
        expect(repository.updateMemberRole).not.toHaveBeenCalled();
    });
});

describe("TeamService force delete", () => {
    it("deletes a team that still has members and audits the actor", async () => {
        const { service, audit, repository } = serviceFor({
            team: teamRow(),
            repository: { countMembers: vi.fn(async () => 3) },
        });

        await service.forceDeleteTeam(actor, organizationId, teamId);

        expect(repository.delete).toHaveBeenCalledWith(
            expect.anything(),
            organizationId,
            editionId,
            teamId,
        );
        expect(audit.record).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                actorUserId: userId,
                action: "team.force_deleted",
                metadata: {
                    name: "Fixture Team",
                    editionId,
                    memberCount: 3,
                    before: {
                        teamId,
                        name: "Fixture Team",
                        editionId,
                        status: "forming",
                    },
                },
            }),
        );
    });

    it("rejects a listed team from another edition without deleting anything", async () => {
        const { service, repository } = serviceFor({
            team: teamRow({ editionId: otherEditionId }),
        });

        await expect(
            service.forceDeleteTeams(actor, organizationId, editionId, [teamId]),
        ).rejects.toBeInstanceOf(NotFoundError);
        expect(repository.delete).not.toHaveBeenCalled();
    });
});
