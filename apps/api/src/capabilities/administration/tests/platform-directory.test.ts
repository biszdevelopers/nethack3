import { describe, expect, it } from "vitest";
import type { AuthContext } from "../../../authentication/types.js";
import { FixedClock } from "../../../core/clock.js";
import type { AuditEntry, AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { OrganizationsContract } from "../../organizations/contracts.js";
import type { TeamsContract, UserTeamHistory } from "../../teams/contracts.js";
import { AdministrationService } from "../application/administration-service.js";
import type { UserDeletionBlockers } from "../domain/administration-rules.js";
import type {
    AccountDeletionRepository,
    DeletableUserRow,
} from "../infrastructure/account-deletion-repository.js";
import type {
    AdministrationRepository,
    GlobalAdministratorRow,
    PlatformMembershipRow,
    PlatformUserRow,
} from "../infrastructure/administration-repository.js";

const actorId = "11111111-1111-4111-8111-111111111111";
const adminUserId = "22222222-2222-4222-8222-222222222222";
const memberUserId = "33333333-3333-4333-8333-333333333333";
const plainUserId = "44444444-4444-4444-8444-444444444444";
const missingUserId = "55555555-5555-4555-8555-555555555555";
const conflictUserId = "66666666-6666-4666-8666-666666666666";
const failingUserId = "77777777-7777-4777-8777-777777777777";

const organizationOneId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const organizationTwoId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function auth(): AuthContext {
    return {
        method: "session",
        sessionId: null,
        sessionTokenHash: null,
        csrfToken: null,
        csrfHash: null,
        user: {
            id: actorId,
            displayName: "Operator",
            email: "operator@example.test",
            avatarUrl: null,
            locale: "en",
            status: "active",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        memberships: [],
        globalAdministrator: true,
        permissions: [],
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    };
}

const noBlockers: UserDeletionBlockers = {
    captainedTeams: 0,
    ownedProjects: 0,
    authoredAnnouncements: 0,
    submissionVersions: 0,
    submissionFiles: 0,
    awards: 0,
    teamAwards: 0,
    editionResults: 0,
    judgeFlags: 0,
    flaggedAssignments: 0,
    submittedEvaluations: 0,
    soleOwnedOrganizations: 0,
};

function platformUserRow(overrides: Partial<PlatformUserRow>): PlatformUserRow {
    return {
        userId: adminUserId,
        displayName: "Platform Admin",
        email: "admin@example.test",
        avatarUrl: null,
        status: "active",
        isGlobalAdministrator: false,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        ...overrides,
    };
}

const adminRow = platformUserRow({
    userId: adminUserId,
    displayName: "Platform Admin",
    email: "admin@example.test",
    isGlobalAdministrator: true,
});

const memberRow = platformUserRow({
    userId: memberUserId,
    displayName: "Team Member",
    email: "member@example.test",
    avatarUrl: "https://example.test/avatars/member.png",
});

const plainRow = platformUserRow({
    userId: plainUserId,
    displayName: "Plain User",
    email: null,
});

const memberships: readonly PlatformMembershipRow[] = [
    {
        userId: adminUserId,
        organizationId: organizationOneId,
        organizationName: "Alpha Workspace",
        organizationSlug: "alpha-workspace",
        role: "owner",
        status: "active",
    },
    {
        userId: memberUserId,
        organizationId: organizationOneId,
        organizationName: "Alpha Workspace",
        organizationSlug: "alpha-workspace",
        role: "participant",
        status: "active",
    },
    {
        userId: memberUserId,
        organizationId: organizationTwoId,
        organizationName: "Beta Workspace",
        organizationSlug: "beta-workspace",
        role: "judge",
        status: "suspended",
    },
];

const adminTeam: UserTeamHistory = {
    teamId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    teamName: "Admin Team",
    editionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    editionName: "Alpha Edition",
    editionSlug: "alpha-edition",
    joinedAt: "2026-01-02T00:00:00.000Z",
    leftAt: null,
};

const memberTeam: UserTeamHistory = {
    teamId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    teamName: "Member Team",
    editionId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    editionName: "Alpha Edition",
    editionSlug: "alpha-edition",
    joinedAt: "2026-01-03T00:00:00.000Z",
    leftAt: null,
};

const pastTeam: UserTeamHistory = {
    teamId: "99999999-9999-4999-8999-999999999999",
    teamName: "Past Team",
    editionId: "abababab-abab-4bab-8bab-abababababab",
    editionName: "Beta Edition",
    editionSlug: "beta-edition",
    joinedAt: "2025-11-01T00:00:00.000Z",
    leftAt: "2025-12-01T00:00:00.000Z",
};

interface DirectoryHarness {
    readonly service: AdministrationService;
    readonly listCalls: { query: string | null; limit: number }[];
    readonly membershipCalls: string[][];
    readonly teamCalls: { organizationId: string; userId: string }[];
}

function directoryHarness(options: {
    readonly users?: readonly PlatformUserRow[];
    readonly user?: PlatformUserRow | null;
    readonly memberships?: readonly PlatformMembershipRow[];
    readonly teamHistory?: (organizationId: string, userId: string) => readonly UserTeamHistory[];
}): DirectoryHarness {
    const listCalls: { query: string | null; limit: number }[] = [];
    const membershipCalls: string[][] = [];
    const teamCalls: { organizationId: string; userId: string }[] = [];
    const session = {
        db: {},
        organizationId: null,
        userId: actorId,
    } as unknown as DatabaseSession;
    const database = {
        db: {},
        transaction: async <T>(
            _options: unknown,
            work: (current: DatabaseSession) => Promise<T>,
        ): Promise<T> => work(session),
    } as unknown as DatabaseConnection;
    const repository = {
        listPlatformUsers: async (
            _db: unknown,
            query: string | null,
            limit: number,
        ): Promise<readonly PlatformUserRow[]> => {
            listCalls.push({ query, limit });
            return options.users ?? [];
        },
        findPlatformUser: async (): Promise<PlatformUserRow | null> => options.user ?? null,
        listMembershipsForUsers: async (
            _db: unknown,
            userIds: readonly string[],
        ): Promise<readonly PlatformMembershipRow[]> => {
            membershipCalls.push([...userIds]);
            return options.memberships ?? [];
        },
    } as unknown as AdministrationRepository;
    const teams = {
        listUserTeamHistory: async (
            organizationId: string,
            userId: string,
        ): Promise<readonly UserTeamHistory[]> => {
            teamCalls.push({ organizationId, userId });
            return options.teamHistory?.(organizationId, userId) ?? [];
        },
    } as unknown as TeamsContract;
    const service = new AdministrationService(
        database,
        repository,
        {} as unknown as AccountDeletionRepository,
        {} as unknown as AuditLogger,
        new FixedClock(new Date("2026-01-02T00:00:00.000Z")),
        {} as unknown as OrganizationsContract,
        teams,
    );
    return { service, listCalls, membershipCalls, teamCalls };
}

describe("AdministrationService platform directory", () => {
    it("maps global administrator flags, memberships, and per-organization team history", async () => {
        const current = directoryHarness({
            users: [adminRow, memberRow, plainRow],
            memberships,
            teamHistory: (organizationId, userId) => {
                if (userId === adminUserId) {
                    return [adminTeam];
                }
                return organizationId === organizationOneId ? [memberTeam] : [pastTeam];
            },
        });

        const users = await current.service.listPlatformUsers("fixture", 25);

        expect(current.listCalls).toEqual([{ query: "fixture", limit: 25 }]);
        expect(current.membershipCalls).toEqual([[adminUserId, memberUserId, plainUserId]]);
        expect(users).toHaveLength(3);

        expect(users[0]).toMatchObject({
            userId: adminUserId,
            displayName: "Platform Admin",
            email: "admin@example.test",
            avatarUrl: null,
            status: "active",
            isGlobalAdministrator: true,
            createdAt: "2026-01-01T00:00:00.000Z",
        });
        expect(users[0]?.memberships).toEqual([
            {
                organizationId: organizationOneId,
                organizationName: "Alpha Workspace",
                organizationSlug: "alpha-workspace",
                role: "owner",
                status: "active",
            },
        ]);
        expect(users[0]?.teams).toEqual([adminTeam]);

        expect(users[1]?.isGlobalAdministrator).toBe(false);
        expect(users[1]?.memberships).toEqual([
            {
                organizationId: organizationOneId,
                organizationName: "Alpha Workspace",
                organizationSlug: "alpha-workspace",
                role: "participant",
                status: "active",
            },
            {
                organizationId: organizationTwoId,
                organizationName: "Beta Workspace",
                organizationSlug: "beta-workspace",
                role: "judge",
                status: "suspended",
            },
        ]);
        expect(users[1]?.teams.map((team) => team.teamId).toSorted()).toEqual(
            [memberTeam.teamId, pastTeam.teamId].toSorted(),
        );
        expect(users[1]?.teams).toContainEqual(pastTeam);
        expect(users[1]?.teams).toContainEqual(memberTeam);
        expect(users[1]?.createdAt).toBe("2026-01-01T00:00:00.000Z");

        expect(users[2]).toMatchObject({
            userId: plainUserId,
            email: null,
            isGlobalAdministrator: false,
            memberships: [],
            teams: [],
        });

        expect(current.teamCalls).toHaveLength(3);
        expect(current.teamCalls).toEqual(
            expect.arrayContaining([
                { organizationId: organizationOneId, userId: adminUserId },
                { organizationId: organizationOneId, userId: memberUserId },
                { organizationId: organizationTwoId, userId: memberUserId },
            ]),
        );
    });

    it("loads one account with its memberships and teams", async () => {
        const current = directoryHarness({
            user: memberRow,
            memberships: memberships.filter((membership) => membership.userId === memberUserId),
            teamHistory: (organizationId) =>
                organizationId === organizationOneId ? [memberTeam] : [pastTeam],
        });

        const user = await current.service.getPlatformUser(memberUserId);

        expect(user).toMatchObject({
            userId: memberUserId,
            displayName: "Team Member",
            email: "member@example.test",
            avatarUrl: "https://example.test/avatars/member.png",
            isGlobalAdministrator: false,
        });
        expect(user?.memberships).toHaveLength(2);
        expect(user?.teams).toEqual([memberTeam, pastTeam]);
        expect(current.membershipCalls).toEqual([[memberUserId]]);

        const missing = directoryHarness({ user: null });
        expect(await missing.service.getPlatformUser(missingUserId)).toBeNull();
        expect(missing.membershipCalls).toEqual([]);
    });

    it("returns an empty directory without loading memberships", async () => {
        const current = directoryHarness({ users: [] });

        expect(await current.service.listPlatformUsers(null, 50)).toEqual([]);
        expect(current.membershipCalls).toEqual([]);
        expect(current.teamCalls).toEqual([]);
    });
});

interface DeletionHarness {
    readonly service: AdministrationService;
    readonly audits: AuditEntry[];
    readonly deletedDependents: string[];
    readonly transactionCalls: { count: number };
}

function deletionHarness(
    options: {
        readonly blockers?: Readonly<Record<string, Partial<UserDeletionBlockers>>>;
        readonly missing?: readonly string[];
        readonly failOnDelete?: string;
        readonly administratorIds?: readonly string[];
        readonly administratorCount?: number;
    } = {},
): DeletionHarness {
    const audits: AuditEntry[] = [];
    const deletedDependents: string[] = [];
    const transactionCalls = { count: 0 };
    const missing = new Set(options.missing ?? []);
    const administrators = new Set(options.administratorIds ?? []);
    const session = {
        db: {},
        organizationId: null,
        userId: actorId,
    } as unknown as DatabaseSession;
    const database = {
        db: {},
        transaction: async <T>(
            _options: unknown,
            work: (current: DatabaseSession) => Promise<T>,
        ): Promise<T> => {
            transactionCalls.count += 1;
            return work(session);
        },
    } as unknown as DatabaseConnection;
    const repository = {
        findAdministrator: async (
            _db: unknown,
            userId: string,
        ): Promise<GlobalAdministratorRow | null> =>
            administrators.has(userId)
                ? {
                      userId,
                      displayName: "Target",
                      email: "target@example.test",
                      grantedAt: new Date("2026-01-01T00:00:00.000Z"),
                      grantedByUserId: null,
                  }
                : null,
        lockAdministratorCount: async (): Promise<number> => options.administratorCount ?? 2,
        listOrganizationIds: async (): Promise<readonly string[]> => [],
    } as unknown as AdministrationRepository;
    const accountDeletion = {
        findUser: async (_db: unknown, userId: string): Promise<DeletableUserRow | null> =>
            missing.has(userId)
                ? null
                : { id: userId, displayName: `Target ${userId}`, email: null },
        countBlockers: async (_db: unknown, userId: string): Promise<UserDeletionBlockers> => ({
            ...noBlockers,
            ...options.blockers?.[userId],
        }),
        deleteDependents: async (_session: DatabaseSession, userId: string): Promise<void> => {
            if (options.failOnDelete === userId) {
                throw new Error("The database connection was lost.");
            }
            deletedDependents.push(userId);
        },
    } as unknown as AccountDeletionRepository;
    const audit = {
        record: async (_session: DatabaseSession, entry: AuditEntry): Promise<void> => {
            audits.push(entry);
        },
    } as unknown as AuditLogger;
    const service = new AdministrationService(
        database,
        repository,
        accountDeletion,
        audit,
        new FixedClock(new Date("2026-01-02T00:00:00.000Z")),
        {} as unknown as OrganizationsContract,
        {} as unknown as TeamsContract,
    );
    return { service, audits, deletedDependents, transactionCalls };
}

describe("AdministrationService.deleteUsers", () => {
    it("partitions deleted and blocked accounts and deduplicates identifiers", async () => {
        const current = deletionHarness({
            blockers: { [conflictUserId]: { ownedProjects: 1 } },
            missing: [missingUserId],
        });

        const result = await current.service.deleteUsers(
            auth(),
            [adminUserId, conflictUserId, actorId, missingUserId, adminUserId],
            "127.0.0.1",
        );

        expect(result).toEqual({
            deleted: [adminUserId],
            blocked: [
                {
                    userId: conflictUserId,
                    reason: "This account cannot be deleted while it is owning a project.",
                },
                { userId: actorId, reason: "You cannot delete your own account." },
                {
                    userId: missingUserId,
                    reason: "No user account matches that identifier.",
                },
            ],
        });
        expect(current.deletedDependents).toEqual([adminUserId]);
        expect(current.audits).toHaveLength(1);
        expect(current.audits[0]).toMatchObject({
            action: "administration.user.deleted",
            entityId: adminUserId,
            ip: "127.0.0.1",
        });
    });

    it("rethrows unexpected failures instead of reporting them as blocked", async () => {
        const current = deletionHarness({ failOnDelete: failingUserId });

        await expect(current.service.deleteUsers(auth(), [failingUserId], null)).rejects.toThrow(
            "The database connection was lost.",
        );
        expect(current.deletedDependents).toEqual([]);
    });

    it("returns empty lists for an empty selection", async () => {
        const current = deletionHarness();

        expect(await current.service.deleteUsers(auth(), [], null)).toEqual({
            deleted: [],
            blocked: [],
        });
        expect(current.transactionCalls.count).toBe(0);
    });
});
