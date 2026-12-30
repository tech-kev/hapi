package app.hapi.protocol.chat

import app.hapi.protocol.wire.BackgroundTask
import app.hapi.protocol.wire.TodoItem
import java.util.Locale
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Port of `web/src/chat/sessionStatus.ts` (SOF-72): the "what is happening
 * right now" snapshot behind the chat's live status panel — thread goal, todo
 * list, in-flight subagents and the running background tasks. Built from the
 * reduced block tree plus the session record; rendering consumes it
 * read-only. Timestamps are epoch milliseconds received from the hub.
 */

/** Subagent lifecycle states shown in the panel. */
object SessionSubagentState {
    const val RUNNING = "running"
    const val WAITING = "waiting"
    const val ERROR = "error"
}

/** Thread goal statuses produced by the goal tracker. */
object ThreadGoalStatus {
    const val ACTIVE = "active"
    const val PAUSED = "paused"
    const val BUDGET_LIMITED = "budgetLimited"
    const val USAGE_LIMITED = "usageLimited"
    const val BLOCKED = "blocked"
    const val COMPLETE = "complete"
}

/**
 * A thread goal as normalized by the event pipeline: `threadId`, `objective`
 * and `status` are mandatory, numeric counters default to 0.
 */
data class ThreadGoal(
    val threadId: String,
    val objective: String,
    val status: String,
    val tokenBudget: Double? = null,
    val tokensUsed: Double = 0.0,
    val timeUsedSeconds: Double = 0.0,
) {
    companion object {
        /** Lenient read over the reducer's `latestGoal` object; null when unusable. */
        fun from(raw: JsonObject?): ThreadGoal? {
            if (raw == null) return null
            val threadId = asString(raw["threadId"]) ?: return null
            val objective = asString(raw["objective"]) ?: return null
            val status = asString(raw["status"]) ?: return null
            return ThreadGoal(
                threadId = threadId,
                objective = objective,
                status = status,
                tokenBudget = asNumber(raw["tokenBudget"].orNull()),
                tokensUsed = asNumber(raw["tokensUsed"].orNull()) ?: 0.0,
                timeUsedSeconds = asNumber(raw["timeUsedSeconds"].orNull()) ?: 0.0,
            )
        }
    }
}

/** A subagent call that is still running, waiting or failed. */
data class SessionStatusSubagent(
    val id: String,
    val title: String,
    val detail: String? = null,
    /** One of [SessionSubagentState]. */
    val state: String,
    /** Null while the call is queued and has not started executing yet. */
    val startedAt: Long? = null,
    /** Only set for failed calls; freezes the elapsed display at that instant. */
    val endedAt: Long? = null,
)

/**
 * A background task the hub reports as running (shell, agent, monitor …),
 * enriched with the launching Bash call when the window still holds it.
 */
data class SessionStatusTerminal(
    /** Background task id (for example `"bg-1"`); the stop action targets it. */
    val id: String,
    /** Claude's task type, e.g. `local_bash` or `local_agent`. */
    val type: String,
    val command: String,
    val cwd: String? = null,
    /** Start of the launching call, else the hub's stamp; null hides the elapsed time. */
    val startedAt: Long? = null,
    /** Agents only: the Agent call whose output can be opened. */
    val agentCallId: String? = null,
)

data class SessionStatusData(
    val goal: ThreadGoal? = null,
    val tasks: List<TodoItem> = emptyList(),
    val subagents: List<SessionStatusSubagent> = emptyList(),
    val terminals: List<SessionStatusTerminal> = emptyList(),
) {
    /** Completed todos, for the `done/total` progress. */
    val completedTaskCount: Int
        get() = tasks.count { it.status == "completed" }

    /**
     * Whether any elapsed timer is still advancing: a live terminal with a
     * known start, or a subagent that has started and not failed. When false
     * the caller should not keep a clock ticking for this snapshot.
     */
    val hasLiveElapsed: Boolean
        get() = terminals.any { (it.startedAt ?: 0L) > 0L } ||
            subagents.any { it.state != SessionSubagentState.ERROR && it.endedAt == null && it.startedAt != null }
}

/** Any string inside [value] (depth-first) matching [pattern]. */
private fun matchesText(value: JsonElement?, pattern: Regex): Boolean = when (value) {
    is JsonPrimitive -> value.isString && pattern.containsMatchIn(value.content)
    is JsonArray -> value.any { matchesText(it, pattern) }
    is JsonObject -> value.values.any { matchesText(it, pattern) }
    else -> false
}

/**
 * Web `backgroundLaunchPattern`: "running in background with ID: <id>" and
 * "moved to the background (ID: <id>)"; the id must not continue as a word.
 */
private fun backgroundLaunchPattern(taskId: String): Regex =
    Regex("background[^\\n]*\\bID: ${Regex.escape(taskId)}(?![\\w-])")

/** Web `hasClaudeAgentLaunchId`: the Agent result names the background agent it started. */
private fun agentLaunchPattern(taskId: String): Regex =
    Regex("\\bagentId: ${Regex.escape(taskId)}(?![\\w-])")

/** Command line of a Bash input: `command`/`cmd` string, or a string array joined by spaces. */
private fun commandFromInput(input: JsonElement?): String? {
    getInputStringAny(input, listOf("command", "cmd"))?.let { return it }
    val array = asObject(input)?.get("command") as? JsonArray ?: return null
    val parts = array.mapNotNull { item -> (item as? JsonPrimitive)?.takeIf { it.isString }?.content }
    return if (parts.isNotEmpty()) parts.joinToString(" ") else null
}

/** All tool-call blocks in the tree, parents before their children. */
private fun collectToolBlocks(blocks: List<ChatBlock>): List<ToolCallBlock> {
    val tools = mutableListOf<ToolCallBlock>()
    for (block in blocks) {
        if (block !is ToolCallBlock) continue
        tools.add(block)
        tools.addAll(collectToolBlocks(block.children))
    }
    return tools
}

/**
 * Web `buildBackgroundTerminals`: one row per hub task, in the hub's order.
 * Claude's snapshot carries the Bash description, not the command; the tool
 * result that started a shell task names its exact id, so the command, cwd
 * and start come from that call when the window still holds it.
 */
private fun buildBackgroundTerminals(
    tools: List<ToolCallBlock>,
    tasks: List<BackgroundTask>,
): List<SessionStatusTerminal> = tasks.map { task ->
    val isAgent = task.type == "local_agent"
    val block = when {
        task.callId != null -> tools.firstOrNull { it.tool.id == task.callId }
        task.id.isEmpty() -> null
        isAgent -> agentLaunchPattern(task.id).let { pattern ->
            tools.firstOrNull { isSubagentToolName(it.tool.name) && matchesText(it.tool.result, pattern) }
        }
        task.type == "local_bash" -> backgroundLaunchPattern(task.id).let { pattern ->
            tools.firstOrNull { it.tool.name == "Bash" && matchesText(it.tool.result, pattern) }
        }
        else -> null
    }
    SessionStatusTerminal(
        id = task.id,
        type = task.type,
        command = block?.let { commandFromInput(it.tool.input) }
            ?: task.description.ifEmpty { null }
            ?: task.type,
        cwd = block?.let { getInputStringAny(it.tool.input, listOf("cwd", "workdir", "path")) },
        startedAt = block?.let { it.tool.startedAt?.toLong() ?: it.createdAt } ?: task.startedAt,
        agentCallId = if (isAgent) task.callId ?: block?.tool?.id else null,
    )
}

private fun collapseWhitespace(text: String): String = text.replace(Regex("\\s+"), " ").trim()

private fun subagentTitle(block: ToolCallBlock): String {
    getInputStringAny(block.tool.input, listOf("description", "summary", "title"))?.let {
        return truncate(collapseWhitespace(it), 100)
    }
    getInputStringAny(block.tool.input, listOf("prompt", "message"))?.let {
        return truncate(collapseWhitespace(it), 100)
    }
    return getInputStringAny(block.tool.input, listOf("subagent_type", "agent_type")) ?: "Agent"
}

private fun subagentFromBlock(block: ToolCallBlock): SessionStatusSubagent? {
    if (!isSubagentToolName(block.tool.name)) return null
    if (block.tool.state == ToolState.COMPLETED) return null

    val activity = (block.children.lastOrNull() as? ToolCallBlock)?.tool?.let { it.nativeTitle ?: it.name }
    val waiting = block.tool.state == ToolState.PENDING ||
        activity?.lowercase(Locale.ROOT)?.startsWith("waiting") == true

    return SessionStatusSubagent(
        id = block.tool.id,
        title = subagentTitle(block),
        detail = activity,
        state = when {
            block.tool.state == ToolState.ERROR -> SessionSubagentState.ERROR
            waiting -> SessionSubagentState.WAITING
            else -> SessionSubagentState.RUNNING
        },
        startedAt = block.tool.startedAt?.toLong()
            ?: if (block.tool.state == ToolState.PENDING) null else block.createdAt,
        endedAt = if (block.tool.state == ToolState.ERROR) block.tool.completedAt?.toLong() else null,
    )
}

/**
 * Build the session status snapshot (web `buildSessionStatusData`). Returns
 * null when the session has nothing live to show — no goal, todos,
 * subagents or background tasks — so the caller skips the panel entirely.
 *
 * [goal] is the reducer's raw `latestGoal`; [backgroundTasks] is the hub's
 * running-task list (pass an empty list while the session is at rest).
 */
fun buildSessionStatusData(
    goal: JsonObject?,
    tasks: List<TodoItem>?,
    blocks: List<ChatBlock>,
    backgroundTasks: List<BackgroundTask> = emptyList(),
): SessionStatusData? {
    val tools = collectToolBlocks(blocks)
    val data = SessionStatusData(
        goal = ThreadGoal.from(goal),
        tasks = tasks?.toList() ?: emptyList(),
        subagents = tools.mapNotNull(::subagentFromBlock),
        terminals = buildBackgroundTerminals(tools, backgroundTasks),
    )
    val visible = data.goal != null || data.tasks.isNotEmpty() ||
        data.subagents.isNotEmpty() || data.terminals.isNotEmpty()
    return if (visible) data else null
}

/**
 * Compact duration (web `formatDuration`-like): one decimal below a minute
 * ("7.3s"), then whole h/m/s segments with zero segments omitted ("1m 5s", "2h").
 */
fun formatCompactDuration(ms: Double): String {
    val seconds = ms / 1000
    if (seconds < 60) return String.format(Locale.ROOT, "%.1fs", seconds)

    val totalSeconds = Math.round(seconds)
    val hours = totalSeconds / 3_600
    val minutes = (totalSeconds % 3_600) / 60
    val remainingSeconds = totalSeconds % 60
    val parts = mutableListOf<String>()
    if (hours > 0) parts.add("${hours}h")
    if (minutes > 0) parts.add("${minutes}m")
    if (remainingSeconds > 0) parts.add("${remainingSeconds}s")
    return parts.joinToString(" ")
}

/** Elapsed text for a live row: null when [startedAt] is unknown; never negative. */
fun elapsedSince(startedAt: Long?, now: Long): String? {
    if (startedAt == null || startedAt <= 0) return null
    return formatCompactDuration(maxOf(0L, now - startedAt).toDouble())
}
