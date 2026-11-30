import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { DatabaseExecutor, DatabaseSession } from "../../../infrastructure/database/client.js";
import {
    auditLogs,
    globalAdministrators,
    organizationMemberships,
    organizations,
    users,
} from "../../../infrastructure/database/schema/index.js";

export interface GlobalAdministratorRow {
    readonly userId: string;
    readonly displayName: string;
    readonly email: string | null;
    readonly grantedAt: Date;
    readonly grantedByUserId: string | null;
}

export interface AuditRow {
    readonly id: string;
    readonly organizationId: string | null;
    readonly actorUserId: string | null;
    readonly actorDisplayName: string | null;
    readonly action: string;
    readonly entityType: string;
    readonly entityId: string | null;
    readonly metadata: Record<string, unknown>;
    readonly createdAt: Date;
}

export interface AuditOptions {
    readonly organizationId: string;
    readonly limit: number;
    readonly before: Date | null;
    readonly action: string | null;
    readonly entityType: string | null;
    readonly actorUserId: string | null;
    readonly editionId: string | null;
}

export interface GlobalAuditOptions {
    readonly organizationId: string | null;
    readonly limit: number;
    readonly before: Date | null;
    readonly action: string | null;
    readonly entityType: string | null;
    readonly actorUserId: string | null;
    readonly editionId: string | null;
}

export interface PlatformUserRow {
    readonly userId: string;
    readonly displayName: string;
    readonly email: string | null;
    readonly avatarUrl: string | null;
    readonly status: "active" | "disabled";
    readonly isGlobalAdministrator: boolean;
    readonly createdAt: Date;
}

export interface PlatformMembershipRow {
    readonly userId: string;
    readonly organizationId: string;
    readonly organizationName: string;
    readonly organizationSlug: string;
    readonly role: "owner" | "organizer" | "judge" | "participant";
    readonly status: "pending" | "active" | "suspended" | "removed";
}

const administratorColumns = {
    userId: globalAdministrators.userId,
    displayName: users.displayName,
    email: users.email,
    grantedAt: globalAdministrators.grantedAt,
    grantedByUserId: globalAdministrators.grantedByUserId,
};

/**
 * Audit rows that belong to one edition: rows that name it in metadata (for
 * example team and submission operations), the edition row itself, and any
 * edition-scoped action recorded with both the entity and the metadata.
 * Every identifier is bound as a parameter.
 */
export function auditEditionCondition(editionId: string): SQL {
    return sql`(
        ${auditLogs.metadata}->>'editionId' = ${editionId}
        or (${auditLogs.entityType} = 'competition_edition' and ${auditLogs.entityId} = ${editionId})
        or (${auditLogs.entityType} = 'competition_edition' and ${auditLogs.metadata}->>'editionId' = ${editionId})
    )`;
}

export class AdministrationRepository {
    /**
     * Platform directory used by global administrator tools. Organization
     * business data is still reached through capability contracts.
     */
    async listOrganizationIds(db: DatabaseExecutor): Promise<readonly string[]> {
        const rows = await db
            .select({ id: organizations.id })
            .from(organizations)
            .orderBy(organizations.id);
        return rows.map((row) => row.id);
    }

    async listPlatformUsers(
        db: DatabaseExecutor,
        query: string | null,
        limit: number,
    ): Promise<readonly PlatformUserRow[]> {
        const search =
            query === null || query.length === 0
                ? undefined
                : sql`(lower(${users.displayName}) like ${`%${query.toLowerCase()}%`} or lower(coalesce(${users.email}, '')) like ${`%${query.toLowerCase()}%`})`;
        return db
            .select({
                userId: users.id,
                displayName: users.displayName,
                email: users.email,
                avatarUrl: users.avatarUrl,
                status: users.status,
                isGlobalAdministrator: sql<boolean>`${globalAdministrators.userId} is not null`,
                createdAt: users.createdAt,
            })
            .from(users)
            .leftJoin(globalAdministrators, eq(globalAdministrators.userId, users.id))
            .where(search)
            .orderBy(users.displayName)
            .limit(limit);
    }

    async findPlatformUser(db: DatabaseExecutor, userId: string): Promise<PlatformUserRow | null> {
        const rows = await db
            .select({
                userId: users.id,
                displayName: users.displayName,
                email: users.email,
                avatarUrl: users.avatarUrl,
                status: users.status,
                isGlobalAdministrator: sql<boolean>`${globalAdministrators.userId} is not null`,
                createdAt: users.createdAt,
            })
            .from(users)
            .leftJoin(globalAdministrators, eq(globalAdministrators.userId, users.id))
            .where(eq(users.id, userId))
            .limit(1);
        return rows[0] ?? null;
    }

    async listMembershipsForUsers(
        db: DatabaseExecutor,
        userIds: readonly string[],
    ): Promise<readonly PlatformMembershipRow[]> {
        if (userIds.length === 0) {
            return [];
        }
        return db
            .select({
                userId: organizationMemberships.userId,
                organizationId: organizationMemberships.organizationId,
                organizationName: organizations.name,
                organizationSlug: organizations.slug,
                role: organizationMemberships.role,
                status: organizationMemberships.status,
            })
            .from(organizationMemberships)
            .innerJoin(organizations, eq(organizations.id, organizationMemberships.organizationId))
            .where(inArray(organizationMemberships.userId, [...userIds]))
            .orderBy(organizations.name);
    }

    async listAdministrators(db: DatabaseExecutor): Promise<readonly GlobalAdministratorRow[]> {
        return db
            .select(administratorColumns)
            .from(globalAdministrators)
            .innerJoin(users, eq(users.id, globalAdministrators.userId))
            .orderBy(desc(globalAdministrators.grantedAt));
    }

    async findAdministrator(
        db: DatabaseExecutor,
        userId: string,
    ): Promise<GlobalAdministratorRow | null> {
        const rows = await db
            .select(administratorColumns)
            .from(globalAdministrators)
            .innerJoin(users, eq(users.id, globalAdministrators.userId))
            .where(eq(globalAdministrators.userId, userId))
            .limit(1);
        return rows[0] ?? null;
    }

    async findUserByEmail(
        db: DatabaseExecutor,
        email: string,
    ): Promise<{ id: string; displayName: string; email: string | null } | null> {
        const rows = await db
            .select({ id: users.id, displayName: users.displayName, email: users.email })
            .from(users)
            .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
            .limit(1);
        return rows[0] ?? null;
    }

    async insertGrant(
        session: DatabaseSession,
        values: {
            userId: string;
            grantedByUserId: string;
            reason: string;
            grantedAt: Date;
        },
    ): Promise<void> {
        await session.db.insert(globalAdministrators).values(values);
    }

    async deleteGrant(session: DatabaseSession, userId: string): Promise<boolean> {
        const rows = await session.db
            .delete(globalAdministrators)
            .where(eq(globalAdministrators.userId, userId))
            .returning({ userId: globalAdministrators.userId });
        return rows.length > 0;
    }

    // Row locks keep concurrent revocations from removing the last administrator together.
    async lockAdministratorCount(session: DatabaseSession): Promise<number> {
        const rows = await session.db
            .select({ userId: globalAdministrators.userId })
            .from(globalAdministrators)
            .for("update");
        return rows.length;
    }

    async auditPage(db: DatabaseExecutor, options: AuditOptions): Promise<readonly AuditRow[]> {
        const conditions = [eq(auditLogs.organizationId, options.organizationId)];
        if (options.before !== null) {
            conditions.push(lt(auditLogs.createdAt, options.before));
        }
        if (options.action !== null) {
            conditions.push(eq(auditLogs.action, options.action));
        }
        if (options.entityType !== null) {
            conditions.push(eq(auditLogs.entityType, options.entityType));
        }
        if (options.actorUserId !== null) {
            conditions.push(eq(auditLogs.actorUserId, options.actorUserId));
        }
        if (options.editionId !== null) {
            conditions.push(auditEditionCondition(options.editionId));
        }
        return db
            .select({
                id: auditLogs.id,
                organizationId: auditLogs.organizationId,
                actorUserId: auditLogs.actorUserId,
                actorDisplayName: users.displayName,
                action: auditLogs.action,
                entityType: auditLogs.entityType,
                entityId: auditLogs.entityId,
                metadata: auditLogs.metadata,
                createdAt: auditLogs.createdAt,
            })
            .from(auditLogs)
            .leftJoin(users, eq(users.id, auditLogs.actorUserId))
            .where(and(...conditions))
            .orderBy(desc(auditLogs.createdAt))
            .limit(options.limit);
    }

    async globalAuditPage(
        db: DatabaseExecutor,
        options: GlobalAuditOptions,
    ): Promise<readonly AuditRow[]> {
        const conditions: SQL[] = [];
        if (options.organizationId !== null) {
            conditions.push(eq(auditLogs.organizationId, options.organizationId));
        }
        if (options.before !== null) {
            conditions.push(lt(auditLogs.createdAt, options.before));
        }
        if (options.action !== null) {
            conditions.push(eq(auditLogs.action, options.action));
        }
        if (options.entityType !== null) {
            conditions.push(eq(auditLogs.entityType, options.entityType));
        }
        if (options.actorUserId !== null) {
            conditions.push(eq(auditLogs.actorUserId, options.actorUserId));
        }
        if (options.editionId !== null) {
            conditions.push(auditEditionCondition(options.editionId));
        }
        return db
            .select({
                id: auditLogs.id,
                organizationId: auditLogs.organizationId,
                actorUserId: auditLogs.actorUserId,
                actorDisplayName: users.displayName,
                action: auditLogs.action,
                entityType: auditLogs.entityType,
                entityId: auditLogs.entityId,
                metadata: auditLogs.metadata,
                createdAt: auditLogs.createdAt,
            })
            .from(auditLogs)
            .leftJoin(users, eq(users.id, auditLogs.actorUserId))
            .where(conditions.length === 0 ? undefined : and(...conditions))
            .orderBy(desc(auditLogs.createdAt))
            .limit(options.limit);
    }
}
