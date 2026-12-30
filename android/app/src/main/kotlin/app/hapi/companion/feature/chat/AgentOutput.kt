package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.ReadingColumn
import app.hapi.companion.ui.theme.hapi
import app.hapi.data.api.MessagesApi
import app.hapi.data.api.MessagesQuery
import app.hapi.protocol.chat.ChatBlock
import app.hapi.protocol.chat.SessionStatusData
import app.hapi.protocol.chat.SessionSubagentState
import app.hapi.protocol.chat.buildAgentOutputBlocks
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.MessagesPage
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val PAGE_SIZE = 100
private const val POLL_MS = 3_000L

internal enum class AgentOutputStatus { Loading, Failed, Ready }

internal data class AgentOutputUi(
    val callId: String,
    val blocks: List<ChatBlock> = emptyList(),
    val status: AgentOutputStatus = AgentOutputStatus.Loading,
    val canLoadOlder: Boolean = false,
)

/** Whether the panel still lists the agent behind [callId] as at work. */
internal fun SessionStatusData?.isAgentRunning(callId: String): Boolean = this != null && (
    terminals.any { it.agentCallId == callId } ||
        subagents.any { it.id == callId && it.state != SessionSubagentState.ERROR }
    )

/**
 * Reads one agent's rows straight from the hub instead of the chat window
 * (web `useAgentOutput`), so it also works when the Agent card is far up in
 * the history. Kept by the view model: opening a step and coming back keeps
 * the loaded rows. [publish] hands the blocks to the tool inspector.
 */
internal class AgentOutputController(
    private val api: MessagesApi,
    private val sessionId: String,
    private val context: CoroutineContext,
    private val publish: (List<ChatBlock>) -> Unit = {},
) {
    private val mutex = Mutex()
    private var rows = emptyMap<String, DecryptedMessage>()
    private var olderCursor: Pair<Long, Long>? = null
    private var hasFirstPage = false
    private val mutableState = MutableStateFlow(AgentOutputUi(callId = ""))
    val state = mutableState.asStateFlow()

    /** Newest rows; a failed refresh keeps what is already on screen. */
    suspend fun refresh(callId: String) = withContext(context) {
        mutex.withLock {
            if (mutableState.value.callId != callId) {
                rows = emptyMap()
                olderCursor = null
                hasFirstPage = false
                mutableState.value = AgentOutputUi(callId)
            } else if (mutableState.value.status == AgentOutputStatus.Failed) {
                mutableState.value = mutableState.value.copy(status = AgentOutputStatus.Loading)
            }
            try {
                val response = api.getMessages(sessionId, MessagesQuery.Subagent(callId, PAGE_SIZE))
                // Only the first page sets the cursor; later polls would move it forward again.
                if (!hasFirstPage && response.messages.isNotEmpty()) {
                    hasFirstPage = true
                    olderCursor = response.page.olderCursor()
                }
                apply(callId, response.messages)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (mutableState.value.status != AgentOutputStatus.Ready) {
                    mutableState.value = mutableState.value.copy(status = AgentOutputStatus.Failed)
                }
            }
        }
    }

    suspend fun loadOlder() = withContext(context) {
        mutex.withLock {
            val (at, seq) = olderCursor ?: return@withLock
            val callId = mutableState.value.callId
            try {
                val response = api.getMessages(sessionId, MessagesQuery.Subagent(callId, PAGE_SIZE, beforeAt = at, beforeSeq = seq))
                olderCursor = response.page.olderCursor()
                apply(callId, response.messages)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // The button stays, so the user can simply try again.
            }
        }
    }

    private fun apply(callId: String, incoming: List<DecryptedMessage>) {
        rows = rows + incoming.associateBy { it.id }
        val ordered = rows.values.sortedWith(compareBy({ it.invokedAtOrNull ?: it.createdAt }, { it.seq ?: 0L }))
        val blocks = buildAgentOutputBlocks(ordered)
        publish(blocks)
        mutableState.value = AgentOutputUi(callId, blocks, AgentOutputStatus.Ready, canLoadOlder = olderCursor != null)
    }

    private fun MessagesPage.olderCursor(): Pair<Long, Long>? {
        val at = nextBeforeAt ?: return null
        val seq = nextBeforeSeq ?: return null
        return if (hasMore) at to seq else null
    }
}

/** One agent's output as its own page; follows a running agent until the reader scrolls up. */
@Composable
internal fun AgentOutputScreen(
    callId: String,
    title: String,
    running: Boolean,
    controller: AgentOutputController,
    basePath: String?,
    back: () -> Unit,
    close: () -> Unit,
) {
    val current by controller.state.collectAsState()
    val state = current.takeIf { it.callId == callId } ?: AgentOutputUi(callId)
    var attempt by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(callId, running, attempt) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            // Once more after the agent ends, to catch its last rows.
            controller.refresh(callId)
            while (running) {
                delay(POLL_MS)
                controller.refresh(callId)
            }
        }
    }

    val list = rememberLazyListState()
    var follow by rememberSaveable(callId) { mutableStateOf(true) }
    LaunchedEffect(list) {
        var dragged = false
        snapshotFlow { list.isScrollInProgress }.collect { scrolling ->
            if (scrolling) dragged = true
            else if (dragged) follow = !list.canScrollForward
        }
    }
    LaunchedEffect(state.blocks) {
        if (follow && state.blocks.isNotEmpty()) list.scrollToItem(state.blocks.size + 1)
    }

    val scope = rememberCoroutineScope()
    var loadingOlder by remember { mutableStateOf(false) }
    val secondary = MaterialTheme.hapi.textSecondary
    InspectionScaffold(title, back, close) { padding ->
        ReadingColumn(Modifier.padding(padding)) {
            LazyColumn(
                state = list,
                modifier = Modifier.fillMaxSize().testTag("agent-output"),
                contentPadding = PaddingValues(top = 16.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item("header") {
                    Column(Modifier.fillMaxWidth()) {
                        Text(
                            stringResource(if (running) R.string.session_status_subagent_running else R.string.chat_agent_output_finished),
                            style = HapiTypography.caption, color = secondary,
                        )
                        if (state.canLoadOlder) TextButton(
                            enabled = !loadingOlder,
                            modifier = Modifier.align(Alignment.CenterHorizontally).testTag("agent-output-older"),
                            onClick = {
                                follow = false
                                loadingOlder = true
                                scope.launch { try { controller.loadOlder() } finally { loadingOlder = false } }
                            },
                        ) {
                            Text(stringResource(if (loadingOlder) R.string.chat_agent_steps_loading else R.string.chat_agent_output_older))
                        }
                    }
                }
                items(state.blocks, key = { it.id }, contentType = { it.kind }) { ChatBlockCard(it, basePath) }
                item("footer") {
                    if (state.blocks.isEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            stringResource(
                                when (state.status) {
                                    AgentOutputStatus.Loading -> R.string.chat_agent_steps_loading
                                    AgentOutputStatus.Failed -> R.string.chat_agent_steps_failed
                                    AgentOutputStatus.Ready -> R.string.chat_agent_output_empty
                                },
                            ),
                            style = HapiTypography.caption, color = secondary,
                        )
                        if (state.status == AgentOutputStatus.Failed) {
                            TextButton(onClick = { attempt++ }, modifier = Modifier.testTag("agent-output-retry")) {
                                Text(stringResource(R.string.chat_agent_steps_retry))
                            }
                        }
                    } else Box(Modifier)
                }
            }
        }
    }
}
