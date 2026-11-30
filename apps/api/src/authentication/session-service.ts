import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { decodeJwt } from "jose";
import type { AppConfig } from "../core/configuration.js";
import type { Clock } from "../core/clock.js";
import type { Logger } from "../core/logger.js";
import type { DatabaseConnection } from "../infrastructure/database/client.js";
import {
    globalAdministrators,
    organizationMemberships,
    organizations,
    revokedAccessTokens,
    sessions,
    users,
} from "../infrastructure/database/schema/index.js";
import {
    deriveCsrfToken,
    decryptSecret,
    encryptSecret,
    hashIp,
    randomToken,
    sha256Hex,
} from "./crypto.js";
import type {
    AuthContext,
    RequestMetadata,
    SessionCreationResult,
    SessionMembership,
} from "./types.js";
import type { TokenResult } from "./basis-auth-client.js";

export interface SessionTokens {
    readonly accessToken: string;
    readonly refreshToken: string | null;
    readonly accessTokenExpiresAt: Date;
}

export class SessionService {
    private readonly database: DatabaseConnection;
    private readonly config: AppConfig;
    private readonly clock: Clock;
    private readonly logger: Logger;
    private internalStateResolver:
        | ((
              subject: string,
          ) => Promise<{ disabled: boolean; tokensValidAfter: number | null } | null>)
        | null = null;
    private readonly internalStateCache = new Map<
        string,
        {
            readonly expiresAt: number;
            readonly state: { disabled: boolean; tokensValidAfter: number | null };
        }
    >();

    constructor(database: DatabaseConnection, config: AppConfig, clock: Clock, logger: Logger) {
        this.database = database;
        this.config = config;
        this.clock = clock;
        this.logger = logger.child({ component: "sessions" });
    }

    /**
     * The bearer path already checks revocation and provider state. Cookie
     * sessions must apply the same checks to the stored access token so a
     * backchannel revocation or a disabled account ends the browser session.
     */
    setInternalStateResolver(
        resolver: (subject: string) => Promise<{
            disabled: boolean;
            tokensValidAfter: number | null;
        } | null>,
    ): void {
        this.internalStateResolver = resolver;
    }

    async create(
        userId: string,
        tokens: TokenResult,
        metadata: RequestMetadata,
    ): Promise<SessionCreationResult> {
        const sessionToken = randomToken(32);
        const sessionTokenHash = sha256Hex(sessionToken);
        const currentKey = this.config.session.encryptionKeys[0];
        if (currentKey === undefined) {
            throw new Error("No session encryption key configured.");
        }
        const csrfToken = deriveCsrfToken(sessionToken, currentKey.key);
        const access = encryptSecret(tokens.accessToken, this.config.session.encryptionKeys);
        const refresh =
            tokens.refreshToken === null
                ? null
                : encryptSecret(tokens.refreshToken, this.config.session.encryptionKeys);
        const now = this.clock.now();
        const expiresAt = new Date(now.getTime() + this.config.session.ttlSeconds * 1000);
        const refreshExpiresAt =
            tokens.refreshToken === null
                ? null
                : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        const primaryKey = currentKey.key;

        const created = await this.database.db
            .insert(sessions)
            .values({
                userId,
                tokenHash: sessionTokenHash,
                csrfHash: sha256Hex(csrfToken),
                accessTokenEncrypted: access.ciphertext,
                refreshTokenEncrypted: refresh?.ciphertext ?? null,
                tokenKeyVersion: access.keyVersion,
                accessTokenExpiresAt: tokens.accessTokenExpiresAt,
                refreshTokenExpiresAt: refreshExpiresAt,
                ipHash: hashIp(metadata.ip, primaryKey),
                userAgent: metadata.userAgent.slice(0, 400),
                expiresAt,
            })
            .returning({ id: sessions.id });

        const sessionId = created[0]?.id;
        if (sessionId === undefined) {
            throw new Error("The application session could not be created.");
        }

        return {
            sessionId,
            sessionToken,
            csrfToken,
            expiresAt,
        };
    }

    async resolve(sessionToken: string, _metadata: RequestMetadata): Promise<AuthContext | null> {
        const sessionTokenHash = sha256Hex(sessionToken);
        const now = this.clock.now();
        const rows = await this.database.db
            .select({
                session: sessions,
                user: users,
            })
            .from(sessions)
            .innerJoin(users, eq(users.id, sessions.userId))
            .where(
                and(
                    eq(sessions.tokenHash, sessionTokenHash),
                    isNull(sessions.revokedAt),
                    gt(sessions.expiresAt, now),
                ),
            )
            .limit(1);

        const row = rows[0];
        if (row === undefined) {
            return null;
        }
        if (row.user.status !== "active") {
            await this.revoke(row.session.id, "account_disabled");
            return null;
        }

        if (!(await this.validateStoredToken(row.session.accessTokenEncrypted, now))) {
            await this.revoke(row.session.id, "identity_token_invalid");
            return null;
        }

        const memberships = await this.loadMemberships(row.user.id);
        const administrator = await this.isGlobalAdministrator(row.user.id);
        const currentKey = this.config.session.encryptionKeys[0];
        const csrfToken =
            currentKey === undefined ? null : deriveCsrfToken(sessionToken, currentKey.key);

        if (now.getTime() - row.session.lastUsedAt.getTime() > 60_000) {
            await this.database.db
                .update(sessions)
                .set({ lastUsedAt: now })
                .where(eq(sessions.id, row.session.id));
        }

        return {
            method: "session",
            sessionId: row.session.id,
            sessionTokenHash,
            csrfToken,
            csrfHash: row.session.csrfHash,
            user: row.user,
            memberships,
            globalAdministrator: administrator,
            permissions: [],
            expiresAt: row.session.expiresAt,
        };
    }

    private async validateStoredToken(encrypted: string | null, now: Date): Promise<boolean> {
        if (encrypted === null) {
            return true;
        }
        let payload: ReturnType<typeof decodeJwt>;
        try {
            payload = decodeJwt(decryptSecret(encrypted, this.config.session.encryptionKeys));
        } catch {
            return false;
        }

        if (typeof payload.jti === "string") {
            const denied = await this.database.db
                .select({
                    jti: revokedAccessTokens.jti,
                    validAfter: revokedAccessTokens.validAfter,
                })
                .from(revokedAccessTokens)
                .where(eq(revokedAccessTokens.jti, payload.jti))
                .limit(1);
            const denial = denied[0];
            if (
                denial !== undefined &&
                typeof payload.iat === "number" &&
                payload.iat >= Math.floor(denial.validAfter.getTime() / 1000)
            ) {
                return false;
            }
        }

        if (this.internalStateResolver === null || typeof payload.sub !== "string") {
            return true;
        }
        const state = await this.internalState(payload.sub, now);
        if (state === null || state.disabled) {
            return false;
        }
        if (
            state.tokensValidAfter !== null &&
            typeof payload.iat === "number" &&
            payload.iat <= state.tokensValidAfter
        ) {
            return false;
        }
        return true;
    }

    private async internalState(
        subject: string,
        now: Date,
    ): Promise<{ disabled: boolean; tokensValidAfter: number | null } | null> {
        const cached = this.internalStateCache.get(subject);
        if (cached !== undefined && cached.expiresAt > now.getTime()) {
            return cached.state;
        }
        const resolver = this.internalStateResolver;
        if (resolver === null) {
            return null;
        }
        const state = await resolver(subject).catch(() => null);
        if (state === null) {
            return null;
        }
        this.internalStateCache.set(subject, { expiresAt: now.getTime() + 60_000, state });
        return state;
    }

    async loadMemberships(userId: string): Promise<readonly SessionMembership[]> {
        const rows = await this.database.db
            .select({
                organizationId: organizationMemberships.organizationId,
                role: organizationMemberships.role,
                status: organizationMemberships.status,
                organizationName: organizations.name,
                organizationSlug: organizations.slug,
            })
            .from(organizationMemberships)
            .innerJoin(organizations, eq(organizations.id, organizationMemberships.organizationId))
            .where(eq(organizationMemberships.userId, userId));

        return rows.map((row) => ({
            organizationId: row.organizationId,
            organizationName: row.organizationName,
            organizationSlug: row.organizationSlug,
            role: row.role,
            status: row.status,
        }));
    }

    async isGlobalAdministrator(userId: string): Promise<boolean> {
        const rows = await this.database.db
            .select({ userId: globalAdministrators.userId })
            .from(globalAdministrators)
            .where(eq(globalAdministrators.userId, userId))
            .limit(1);
        return rows.length > 0;
    }

    async revoke(sessionId: string, reason: string): Promise<void> {
        await this.database.db
            .update(sessions)
            .set({ revokedAt: this.clock.now(), revokedReason: reason })
            .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
    }

    async revokeByToken(sessionToken: string, reason: string): Promise<void> {
        await this.database.db
            .update(sessions)
            .set({ revokedAt: this.clock.now(), revokedReason: reason })
            .where(
                and(eq(sessions.tokenHash, sha256Hex(sessionToken)), isNull(sessions.revokedAt)),
            );
    }

    async revokeAllForUser(userId: string, reason: string): Promise<number> {
        const result = await this.database.db
            .update(sessions)
            .set({ revokedAt: this.clock.now(), revokedReason: reason })
            .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
            .returning({ id: sessions.id });
        return result.length;
    }

    async markTokenRefreshed(
        sessionId: string,
        accessToken: string,
        refreshToken: string | null,
        accessTokenExpiresAt: Date,
        refreshTokenExpiresAt: Date | null,
    ): Promise<void> {
        const access = encryptSecret(accessToken, this.config.session.encryptionKeys);
        const refresh =
            refreshToken === null
                ? null
                : encryptSecret(refreshToken, this.config.session.encryptionKeys);
        await this.database.db
            .update(sessions)
            .set({
                accessTokenEncrypted: access.ciphertext,
                refreshTokenEncrypted: refresh?.ciphertext ?? null,
                tokenKeyVersion: access.keyVersion,
                accessTokenExpiresAt,
                refreshTokenExpiresAt,
                lastUsedAt: this.clock.now(),
            })
            .where(eq(sessions.id, sessionId));
    }

    async readTokens(sessionId: string): Promise<SessionTokens | null> {
        const rows = await this.database.db
            .select({
                accessTokenEncrypted: sessions.accessTokenEncrypted,
                refreshTokenEncrypted: sessions.refreshTokenEncrypted,
                accessTokenExpiresAt: sessions.accessTokenExpiresAt,
                revokedAt: sessions.revokedAt,
            })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
            .limit(1);
        const row = rows[0];
        if (
            row === undefined ||
            row.revokedAt !== null ||
            row.accessTokenEncrypted === null ||
            row.accessTokenExpiresAt === null
        ) {
            return null;
        }
        return {
            accessToken: decryptSecret(
                row.accessTokenEncrypted,
                this.config.session.encryptionKeys,
            ),
            refreshToken:
                row.refreshTokenEncrypted === null
                    ? null
                    : decryptSecret(row.refreshTokenEncrypted, this.config.session.encryptionKeys),
            accessTokenExpiresAt: row.accessTokenExpiresAt,
        };
    }

    async pruneExpired(before: Date): Promise<number> {
        const result = await this.database.db.execute(sql`
            delete from sessions
            where revoked_at is not null and revoked_at < ${before}
        `);
        return result.rowCount ?? 0;
    }

    cookieOptions(): {
        httpOnly: boolean;
        secure: boolean;
        sameSite: "lax";
        path: string;
        maxAge: number;
    } {
        return {
            httpOnly: true,
            secure: true,
            sameSite: "lax",
            path: "/",
            maxAge: this.config.session.ttlSeconds,
        };
    }

    logSecurityEvent(message: string, context: Record<string, unknown>): void {
        this.logger.warn(message, context);
    }
}
