import { trimIdent } from "@/utils/trimIdent";
import { withSessionJobInstruction } from "@/modules/common/sessionJobInstruction";
import { withSessionSummaryInstruction } from "@/modules/common/sessionSummaryInstruction";
import { buildTitleInstruction } from "@/modules/common/titleInstruction";
import { withUserInstructions } from "@/modules/common/userInstructions";

/**
 * Base system prompt shared across all configurations
 */
const BASE_SYSTEM_PROMPT = (() => trimIdent(`
    ${buildTitleInstruction('mcp__hapi__change_title')}
`))();

/**
 * Resolve the Claude append-system-prompt text.
 * The session-summary contract is resolved at call time so hub toggle / env
 * apply after session bootstrap. The fork never asks Claude to credit HAPI in
 * commit messages (Claude's own includeCoAuthoredBy setting stays in charge).
 */
export function getSystemPrompt(): string {
    return withUserInstructions(withSessionSummaryInstruction(withSessionJobInstruction(BASE_SYSTEM_PROMPT)));
}
