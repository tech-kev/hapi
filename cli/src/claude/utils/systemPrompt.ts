import { trimIdent } from "@/utils/trimIdent";
import { buildSessionCitationSteerInstruction, SESSION_CITATION_DISABLED_STEER } from "@hapi/protocol/sessionCitation";
import { isPeerToolsDisabled } from "@/modules/common/peerTools";
import { withSessionJobInstruction } from "@/modules/common/sessionJobInstruction";
import { withSessionSummaryInstruction } from "@/modules/common/sessionSummaryInstruction";
import { buildTitleInstruction } from "@/modules/common/titleInstruction";

/**
 * Base system prompt shared across all configurations
 */
const BASE_SYSTEM_PROMPT = (() => trimIdent(`
    ${buildTitleInstruction('mcp__hapi__change_title')}
    ${isPeerToolsDisabled() ? SESSION_CITATION_DISABLED_STEER : buildSessionCitationSteerInstruction({
        inspectTool: 'mcp__hapi__inspect_peer',
    })}
`))();

/**
 * Resolve the Claude append-system-prompt text.
 * The session-summary contract is resolved at call time so hub toggle / env
 * apply after session bootstrap. The fork never asks Claude to credit HAPI in
 * commit messages (Claude's own includeCoAuthoredBy setting stays in charge).
 */
export function getSystemPrompt(): string {
    return withSessionSummaryInstruction(withSessionJobInstruction(BASE_SYSTEM_PROMPT));
}
