import { identityCapability } from "./identity/index.js";
import { organizationsCapability } from "./organizations/index.js";
import { createCompetitionsDefinition } from "./competitions/index.js";
import { hasActiveJudgingRubric } from "./readiness.js";
import { participantsCapability } from "./participants/index.js";
import { teamsCapability } from "./teams/index.js";
import { projectsCapability } from "./projects/index.js";
import { filesCapability } from "./files/index.js";
import { submissionsCapability } from "./submissions/index.js";
import { judgingCapability } from "./judging/index.js";
import { votingCapability } from "./voting/index.js";
import { announcementsCapability } from "./announcements/index.js";
import { notificationsCapability } from "./notifications/index.js";
import { administrationCapability } from "./administration/index.js";
import { recognitionCapability } from "./recognition/index.js";
import type { CapabilityDefinition } from "../core/capability.js";

/**
 * Competitions cannot depend on judging, so the composition root supplies the
 * rubric half of blank-start activation readiness. The check runs inside the
 * publish transaction and reads the rubric table with its tenant context.
 */
const competitionsCapability = createCompetitionsDefinition(async (db, organizationId, editionId) =>
    (await hasActiveJudgingRubric(db, organizationId, editionId)) ? [] : ["judging rubric"],
);

export const capabilities = [
    identityCapability,
    organizationsCapability,
    competitionsCapability,
    participantsCapability,
    teamsCapability,
    projectsCapability,
    filesCapability,
    submissionsCapability,
    judgingCapability,
    votingCapability,
    announcementsCapability,
    notificationsCapability,
    administrationCapability,
    recognitionCapability,
] satisfies readonly CapabilityDefinition[];
