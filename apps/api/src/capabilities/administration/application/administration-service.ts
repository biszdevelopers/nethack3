import type {
    AdministrationUser,
    AuditLog,
    BulkDeleteAdministrationUsersResult,
    GlobalAdministrator,
    GrantGlobalAdministratorRequest,
    OrganizationRole,
    PlatformUser,
    RevokeGlobalAdministratorRequest,
} from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../../core/errors.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type { DatabaseConnection } from "../../../infrastructure/database/client.js";
import type { OrganizationsContract } from "../../organizations/contracts.js";
import type { TeamsContract } from "../../teams/contracts.js";
import { redactAuditMetadata } from "./audit-metadata.js";
import { AdministrationRules } from "../domain/administration-rules.js";
import type { AccountDeletionRepository } from "../infrastructure/account-deletion-repository.js";
import type {
    AdministrationRepository,
    AuditOptions,
    AuditRow,
    GlobalAdministratorRow,
    GlobalAuditOptions,
    PlatformUserRow,
} from "../infrastructure/administration-repository.js";

export class AdministrationService {
    private readonly database: DatabaseConnection;
    private readonly repository: AdministrationRepository;
    private readonly accountDeletion: AccountDeletionRepository;
    private readonly audit: AuditLogger;
    private readonly clock: Clock;
    private readonly organizations: OrganizationsContract;
    private readonly teams: TeamsContract;

    constructor(
        database: DatabaseConnection,
        repository: AdministrationRepository,
        accountDeletion: AccountDeletionRepository,
        audit: AuditLogger,
        clock: Clock,
        organizations: OrganizationsContract,
        teams: TeamsContract,
    ) {
        this.database = database;
        this.repository = repository;
        this.accountDeletion = accountDeletion;
        this.audit = audit;
        this.clock = clock;
        this.organizations = organizations;
        this.teams = teams;
    }

    async listGlobalAdministrators(): Promise<readonly GlobalAdministrator[]> {
        const rows = await this.repository.listAdministrators(this.database.db);
        return rows.map(toGlobalAdministrator);
    }

    async listPlatformUsers(query: string | null, limit: number): Promise<readonly PlatformUser[]> {
        const rows = await this.repository.listPlatformUsers(this.database.db, query, limit);
        return this.attachPlatformDetails(rows);
    }

    async getPlatformUser(userId: string): Promise<PlatformUser | null> {
        const row = await this.repository.findPlatformUser(this.database.db, userId);
        if (row === null) {
            return null;
        }
        const [user] = await this.attachPlatformDetails([row]);
        return user ?? null;
    }

    private async attachPlatformDetails(
        rows: readonly PlatformUserRow[],
    ): Promise<readonly PlatformUser[]> {
        if (rows.length === 0) {
            return [];
        }
        const userIds = rows.map((row) => row.userId);
        const memberships = await this.repository.listMembershipsForUsers(
            this.database.db,
            userIds,
        );
        const membershipsByUser = new Map<string, PlatformUser["memberships"][number][]>();
        for (const membership of memberships) {
            const list = membershipsByUser.get(membership.userId) ?? [];
            list.push({
                organizationId: membership.organizationId,
                organizationName: membership.organizationName,
                organizationSlug: membership.organizationSlug,
                role: membership.role,
                status: membership.status,
            });
            membershipsByUser.set(membership.userId, list);
        }
        const teamsByUser = new Map<string, PlatformUser["teams"][number][]>();
        await Promise.all(
            rows.flatMap((row) =>
                (membershipsByUser.get(row.userId) ?? []).map(async (membership) => {
                    const history = await this.teams.listUserTeamHistory(
                        membership.organizationId,
                        row.userId,
                    );
                    const list = teamsByUser.get(row.userId) ?? [];
                    for (const team of history) {
                        list.push({
                            teamId: team.teamId,
                            teamName: team.teamName,
                            editionId: team.editionId,
                            editionName: team.editionName,
                            editionSlug: team.editionSlug,
                            joinedAt: team.joinedAt,
                            leftAt: team.leftAt,
                        });
                    }
                    teamsByUser.set(row.userId, list);
                }),
            ),
        );
        return rows.map((row) => ({
            userId: row.userId,
            displayName: row.displayName,
            email: row.email,
            avatarUrl: row.avatarUrl,
            status: row.status,
            isGlobalAdministrator: row.isGlobalAdministrator,
            memberships: membershipsByUser.get(row.userId) ?? [],
            teams: teamsByUser.get(row.userId) ?? [],
            createdAt: row.createdAt.toISOString(),
        }));
    }

    async grant(
        auth: AuthContext,
        input: GrantGlobalAdministratorRequest,
        ip: string | null,
    ): Promise<GlobalAdministrator> {
        const user = await this.repository.findUserByEmail(this.database.db, input.email);
        if (user === null) {
            throw new NotFoundError("No user account matches that email address.");
        }
        try {
            const row = await this.database.transaction(
                { organizationId: null, userId: auth.user.id },
                async (session) => {
                    const existing = await this.repository.findAdministrator(session.db, user.id);
                    if (existing !== null) {
                        throw new ConflictError("That user is already a global administrator.");
                    }
                    await this.repository.insertGrant(session, {
                        userId: user.id,
                        grantedByUserId: auth.user.id,
                        reason: input.reason,
                        grantedAt: this.clock.now(),
                    });
                    await this.audit.record(session, {
                        organizationId: null,
                        actorUserId: auth.user.id,
                        action: "administration.global_administrator.granted",
                        entityType: "global_administrator",
                        entityId: user.id,
                        metadata: {
                            reason: input.reason,
                            before: { isGlobalAdministrator: false },
                            after: { isGlobalAdministrator: true },
                        },
                        ip,
                    });
                    const created = await this.repository.findAdministrator(session.db, user.id);
                    if (created === null) {
                        throw new Error("The global administrator grant could not be read back.");
                    }
                    return created;
                },
            );
            return toGlobalAdministrator(row);
        } catch (error) {
            if (isUniqueViolation(error)) {
                throw new ConflictError("That user is already a global administrator.");
            }
            throw error;
        }
    }

    async revoke(
        auth: AuthContext,
        userId: string,
        input: RevokeGlobalAdministratorRequest,
        ip: string | null,
    ): Promise<void> {
        AdministrationRules.assertNotSelfRevocation(auth.user.id, userId);
        await this.database.transaction(
            { organizationId: null, userId: auth.user.id },
            async (session) => {
                const grant = await this.repository.findAdministrator(session.db, userId);
                if (grant === null) {
                    throw new NotFoundError("That user is not a global administrator.");
                }
                const count = await this.repository.lockAdministratorCount(session);
                AdministrationRules.assertCanRevoke(count);
                await this.repository.deleteGrant(session, userId);
                await this.audit.record(session, {
                    organizationId: null,
                    actorUserId: auth.user.id,
                    action: "administration.global_administrator.revoked",
                    entityType: "global_administrator",
                    entityId: userId,
                    metadata: {
                        reason: input.reason,
                        before: { isGlobalAdministrator: true },
                        after: { isGlobalAdministrator: false },
                    },
                    ip,
                });
            },
        );
    }

    async auditPage(options: AuditOptions): Promise<readonly AuditLog[]> {
        const rows = await this.repository.auditPage(this.database.db, options);
        return rows.map(toAuditLog);
    }

    async globalAuditPage(options: GlobalAuditOptions): Promise<readonly AuditLog[]> {
        const rows = await this.repository.globalAuditPage(this.database.db, options);
        return rows.map(toAuditLog);
    }

    async listOrganizationUsers(organizationId: string): Promise<readonly AdministrationUser[]> {
        const [memberships, administrators] = await Promise.all([
            this.organizations.listMembershipsWithUsers(organizationId),
            this.repository.listAdministrators(this.database.db),
        ]);
        const globalAdministratorIds = new Set(
            administrators.map((administrator) => administrator.userId),
        );
        return memberships.map((membership) => ({
            userId: membership.userId,
            displayName: membership.displayName,
            email: membership.email,
            role: membership.role,
            status: membership.status,
            isJudge: membership.role === "judge",
            isGlobalAdministrator: globalAdministratorIds.has(membership.userId),
            joinedAt: membership.createdAt,
        }));
    }

    async updateOrganizationUserRole(
        auth: AuthContext,
        organizationId: string,
        targetUserId: string,
        role: OrganizationRole,
        ip: string | null,
    ): Promise<void> {
        await this.organizations.updateMemberRole(
            { userId: auth.user.id, ip },
            organizationId,
            targetUserId,
            role,
        );
    }

    async deleteUsers(
        auth: AuthContext,
        userIds: readonly string[],
        ip: string | null,
    ): Promise<BulkDeleteAdministrationUsersResult> {
        const deleted: string[] = [];
        const blocked: { userId: string; reason: string }[] = [];
        for (const userId of new Set(userIds)) {
            try {
                await this.deleteUserAccount(auth, userId, ip);
                deleted.push(userId);
            } catch (error) {
                if (
                    error instanceof ConflictError ||
                    error instanceof ForbiddenError ||
                    error instanceof NotFoundError
                ) {
                    blocked.push({ userId, reason: error.message });
                    continue;
                }
                throw error;
            }
        }
        return { deleted, blocked };
    }

    async deleteUserAccount(
        auth: AuthContext,
        targetUserId: string,
        ip: string | null,
    ): Promise<void> {
        AdministrationRules.assertNotSelfDeletion(auth.user.id, targetUserId);
        await this.database.transaction(
            { organizationId: null, userId: auth.user.id },
            async (session) => {
                const target = await this.accountDeletion.findUser(session.db, targetUserId);
                if (target === null) {
                    throw new NotFoundError("No user account matches that identifier.");
                }
                const isAdministrator =
                    (await this.repository.findAdministrator(session.db, targetUserId)) !== null;
                const administratorCount = isAdministrator
                    ? await this.repository.lockAdministratorCount(session)
                    : 0;
                AdministrationRules.assertCanDeleteAdministrator(
                    isAdministrator,
                    administratorCount,
                );
                const organizationIds = await this.repository.listOrganizationIds(session.db);
                const blockers = await this.accountDeletion.countBlockers(
                    session.db,
                    targetUserId,
                    organizationIds,
                );
                AdministrationRules.assertCanDeleteAccount(blockers);
                await this.audit.record(session, {
                    organizationId: null,
                    actorUserId: auth.user.id,
                    action: "administration.user.deleted",
                    entityType: "user",
                    entityId: targetUserId,
                    metadata: { displayName: target.displayName, email: target.email },
                    ip,
                });
                await this.accountDeletion.deleteDependents(session, targetUserId, organizationIds);
            },
        );
    }
}

function toAuditLog(row: AuditRow): AuditLog {
    return {
        id: row.id,
        organizationId: row.organizationId,
        actorUserId: row.actorUserId,
        actorDisplayName: row.actorDisplayName,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        metadata: redactAuditMetadata(row.metadata),
        createdAt: row.createdAt.toISOString(),
    };
}

function toGlobalAdministrator(row: GlobalAdministratorRow): GlobalAdministrator {
    return {
        userId: row.userId,
        displayName: row.displayName,
        email: row.email,
        grantedAt: row.grantedAt.toISOString(),
        grantedByUserId: row.grantedByUserId,
    };
}

function isUniqueViolation(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "23505"
    );
}
