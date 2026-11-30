import type { CapabilityDefinition } from "../../core/capability.js";
import { COMPETITIONS_CONTRACT, type CompetitionsContract } from "../competitions/contracts.js";
import { PARTICIPANTS_CONTRACT, type ParticipantsContract } from "../participants/contracts.js";
import { ORGANIZATIONS_CONTRACT, type OrganizationsContract } from "../organizations/contracts.js";
import { SUBMISSIONS_CONTRACT, type SubmissionsContract } from "../submissions/contracts.js";
import { TeamService, toTeam } from "./application/team-service.js";
import { TeamRepository } from "./infrastructure/team-repository.js";
import { registerTeamRoutes } from "./http/team-routes.js";
import { TEAMS_CONTRACT, type TeamsContract, type TeamSummary } from "./contracts.js";

export const teamsCapability: CapabilityDefinition = {
    id: "teams",
    version: "1.0.0",
    dependencies: ["competitions", "participants"],
    async register(context) {
        const repository = new TeamRepository();
        const competitions = context.contracts.get<CompetitionsContract>(COMPETITIONS_CONTRACT);
        const participants = context.contracts.get<ParticipantsContract>(PARTICIPANTS_CONTRACT);
        const organizations = context.contracts.get<OrganizationsContract>(ORGANIZATIONS_CONTRACT);
        const service = new TeamService(
            context.database,
            repository,
            context.events,
            context.audit,
            context.clock,
            competitions,
            participants,
            organizations,
            () => context.contracts.get<SubmissionsContract>(SUBMISSIONS_CONTRACT),
        );

        const contract: TeamsContract = {
            async getTeam(organizationId, teamId) {
                return context.database.transaction({ organizationId }, async (session) => {
                    const team = await repository.findById(session.db, organizationId, teamId);
                    if (team === null) {
                        return null;
                    }
                    const memberCount = await repository.countMembers(session.db, teamId);
                    return toSummary(toTeam(team, memberCount));
                });
            },
            async listEditionTeams(organizationId, editionId) {
                return context.database.transaction({ organizationId }, async (session) => {
                    const rows = await repository.listByEdition(
                        session.db,
                        organizationId,
                        editionId,
                    );
                    return rows.map((row) => toSummary(toTeam(row, row.memberCount)));
                });
            },
            async listEditionTeamsWithMembers(organizationId, editionId) {
                const teams = await service.listEditionTeamsWithMembers(organizationId, editionId);
                return teams.map((team) => ({
                    ...toSummary(team),
                    members: team.members,
                }));
            },
            async isTeamMember(organizationId, teamId, userId) {
                return context.database.transaction({ organizationId }, async (session) => {
                    const member = await repository.findMember(session.db, teamId, userId);
                    return member !== null;
                });
            },
            async hasActiveTeamMembership(organizationId, userId) {
                return context.database.transaction({ organizationId, userId }, async (session) =>
                    repository.hasActiveTeamMembership(session.db, organizationId, userId),
                );
            },
            async getTeamForUser(organizationId, editionId, userId) {
                return context.database.transaction({ organizationId }, async (session) => {
                    const team = await repository.findByUserInEdition(
                        session.db,
                        organizationId,
                        editionId,
                        userId,
                    );
                    if (team === null) {
                        return null;
                    }
                    const memberCount = await repository.countMembers(session.db, team.id);
                    return toSummary(toTeam(team, memberCount));
                });
            },
            async countTeams(organizationId, editionId) {
                return context.database.transaction({ organizationId }, async (session) =>
                    repository.countByEdition(session.db, organizationId, editionId),
                );
            },
            async listUserTeamHistory(organizationId, userId) {
                const rows = await context.database.transaction(
                    { organizationId, userId },
                    async (session) =>
                        repository.listUserTeamHistory(session.db, organizationId, userId),
                );
                return rows.map((row) => ({
                    teamId: row.teamId,
                    teamName: row.teamName,
                    editionId: row.editionId,
                    editionName: row.editionName,
                    editionSlug: row.editionSlug,
                    joinedAt: row.joinedAt.toISOString(),
                    leftAt: row.leftAt === null ? null : row.leftAt.toISOString(),
                }));
            },
            async lockTeam(organizationId, teamId, at, session) {
                if (session !== undefined) {
                    await service.lockTeam(session, organizationId, teamId, at);
                    return;
                }
                await context.database.transaction({ organizationId }, async (transaction) =>
                    service.lockTeam(transaction, organizationId, teamId, at),
                );
            },
            async unlockTeam(organizationId, teamId, at, session) {
                if (session !== undefined) {
                    await service.unlockTeam(session, organizationId, teamId, at);
                    return;
                }
                await context.database.transaction({ organizationId }, async (transaction) =>
                    service.unlockTeam(transaction, organizationId, teamId, at),
                );
            },
            async updateTeamStatus(actor, organizationId, editionId, teamId, status, reason) {
                await service.updateTeamStatus(
                    actor,
                    organizationId,
                    editionId,
                    teamId,
                    status,
                    reason,
                );
            },
            async deleteTeam(actor, organizationId, editionId, teamId) {
                await service.deleteTeam(actor, organizationId, editionId, teamId);
            },
            async forceDeleteTeam(actor, organizationId, teamId) {
                await service.forceDeleteTeam(actor, organizationId, teamId);
            },
            async forceDeleteTeams(actor, organizationId, editionId, teamIds) {
                await service.forceDeleteTeams(actor, organizationId, editionId, teamIds);
            },
            async overrideTeamStatus(actor, organizationId, teamId, status, reason) {
                await service.overrideTeamStatus(actor, organizationId, teamId, status, reason);
            },
        };

        return {
            contracts: { [TEAMS_CONTRACT]: contract },
            registerRoutes: async (app) => {
                await registerTeamRoutes(app, context, service);
            },
        };
    },
};

function toSummary(team: TeamSummary): TeamSummary {
    return {
        id: team.id,
        organizationId: team.organizationId,
        editionId: team.editionId,
        divisionId: team.divisionId,
        name: team.name,
        description: team.description,
        status: team.status,
        statusReason: team.statusReason,
        lockedAt: team.lockedAt,
        captainUserId: team.captainUserId,
        memberCount: team.memberCount,
        maxMembers: team.maxMembers,
    };
}
