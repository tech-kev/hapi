package app.hapi.companion.feature.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import app.hapi.companion.R
import app.hapi.companion.feature.chat.stop.ScheduleStopDialog
import app.hapi.companion.feature.chat.tasks.ScheduledStopChipHost
import app.hapi.companion.feature.chat.tasks.SessionTasksBarHost
import app.hapi.companion.feature.chat.tasks.rememberScheduleTaskOptions
import app.hapi.companion.feature.chat.attachments.AttachmentPickerSheet
import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.chat.attachments.CameraCapture
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.composer.ChatComposer
import app.hapi.companion.feature.chat.composer.Mentions
import app.hapi.companion.feature.chat.composer.QueuedMessagesBar
import app.hapi.companion.feature.chat.quotes.LocalQuoteSink
import app.hapi.companion.feature.chat.quotes.QuoteChipsBar
import app.hapi.companion.feature.chat.quotes.QuoteSink
import app.hapi.companion.feature.chat.search.SessionSearchSheet
import app.hapi.companion.feature.files.FolderGlyph
import app.hapi.companion.feature.home.GlobalConnectionNotice
import app.hapi.companion.feature.home.OfflineBanner
import app.hapi.companion.feature.home.ReconnectingBanner
import app.hapi.companion.feature.home.connectionFailureReasonText
import app.hapi.companion.feature.sessions.DeleteSessionDialog
import app.hapi.companion.feature.sessions.RenameSessionDialog
import app.hapi.companion.feature.sessions.SessionExportDialog
import app.hapi.companion.feature.sessions.SessionExportSupport
import app.hapi.companion.ui.components.rememberWorkingDuration
import app.hapi.companion.ui.markdown.LocalMarkdownRenderCache
import app.hapi.companion.ui.markdown.LocalMarkdownLinkHandler
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.ConversationOutlineItem
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.buildMessageMetadataLabels
import app.hapi.protocol.chat.messageMetadataForBlock
import app.hapi.data.sse.ConnectionFailure
import java.io.File
import java.util.Locale
import kotlinx.coroutines.launch

/** Pending camera capture across rotation/process death: uri + scratch path. */
private val CameraCaptureSaver = listSaver<CameraCapture?, String>(
    save = { capture ->
        if (capture == null) emptyList() else listOf(capture.uri.toString(), capture.file.absolutePath)
    },
    restore = { saved ->
        if (saved.size < 2) null else CameraCapture(Uri.parse(saved[0]), File(saved[1]))
    },
)

/** Conversation destination. ChatHost owns the shared session and reader navigation. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatScreen(
    viewModel: ChatViewModel,
    media: ChatMedia,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    snackbarHostState: SnackbarHostState = remember { SnackbarHostState() },
    /** Top-bar folder icon → session files browser (B-M4c). */
    onOpenFiles: () -> Unit = {},
    /** Markdown file citations → file viewer (full mode; optional line hint). */
    onOpenFile: (path: String, line: Int?) -> Unit = { _, _ -> },
    /** null ⇒ no scratchlist top-bar entry (tests / previews). */
    onOpenScratchlist: (() -> Unit)? = null,
    /** null ⇒ no terminal entry in the overflow menu (tests / previews). */
    onOpenTerminal: (() -> Unit)? = null,
    /** null ⇒ no export entry in the overflow menu (tests / previews). */
    sessionExport: SessionExportSupport? = null,
    transcriptList: androidx.compose.foundation.lazy.LazyListState = androidx.compose.foundation.lazy.rememberLazyListState(),
    readingState: TranscriptReadingState = rememberTranscriptReadingState(viewModel.sessionId),
    /** Status panel → an agent's output (call id, title); null ⇒ rows are not clickable (tests / previews). */
    onOpenAgent: ((String, String) -> Unit)? = null,
) {
    val state by viewModel.uiState.collectAsState()
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycleState.isAtLeast(Lifecycle.State.RESUMED)
    val reconnecting by viewModel.reconnecting.collectAsState()
    val sessionOutage by viewModel.sessionOutageNotice.collectAsState()
    val globalConnectionNotice by viewModel.globalConnectionNotice.collectAsState()
    val isOffline = globalConnectionNotice is GlobalConnectionNotice.Offline
    val historyPaging by viewModel.historyPaging.collectAsState()
    val jumpToken by viewModel.jumpToken.collectAsState()
    val jumpingLatest by viewModel.jumpingLatest.collectAsState()
    val composerState by viewModel.composer.collectAsState()
    val pendingSchedule by viewModel.pendingSchedule.collectAsState()
    val codexPlanActions by viewModel.codexPlanActions.collectAsState()
    val queuedRows by viewModel.queuedRows.collectAsState()
    val configState by viewModel.config.collectAsState()
    val quota by viewModel.quota.collectAsState()
    val headerExtras by viewModel.headerExtras.collectAsState()
    val backgroundTasks by viewModel.backgroundTasks.collectAsState()
    val scratchlistCount by viewModel.scratchlistCount.collectAsState()
    val backgroundTaskStops by viewModel.backgroundTaskStopStates.collectAsState()
    val hubSettings by viewModel.hubSettings.collectAsState()
    val stopNotice by viewModel.stopNotice.collectAsState()
    var quotaDialogOpen by remember { mutableStateOf(false) }
    // Live status panel (SOF-72): collapsed by default, survives rotation.
    var statusPanelExpanded by rememberSaveable { mutableStateOf(false) }
    var focusTerminalsRequest by remember { mutableIntStateOf(0) }
    val toolbarHeight = maxOf(64.dp, with(LocalDensity.current) { 24.sp.toDp() + 16.sp.toDp() } + 16.dp)
    var configSheetOpen by remember { mutableStateOf(false) }
    var renameDialogOpen by remember { mutableStateOf(false) }
    var deleteDialogOpen by remember { mutableStateOf(false) }
    var messageInfoBlock by remember { mutableStateOf<VisibleChatBlock?>(null) }
    // Saveable: a SAF export picker open on top may rotate/kill this activity,
    // and the dialog must come back to re-register for its picker result.
    var exportDialogOpen by rememberSaveable { mutableStateOf(false) }
    var outlineSheetOpen by remember { mutableStateOf(false) }
    // SOF-68: Suche in der Session; die Eingabe hält der ViewModel.
    var searchSheetOpen by remember { mutableStateOf(false) }
    // SOF-66/67/68: Sprünge im Verlauf (Suchtreffer, Antwort-Navigation, Zitatquelle).
    val navigator = rememberTranscriptNavigator(viewModel, transcriptList, readingState)
    val quotes by viewModel.quotes.quotes.collectAsState()
    val quoteSink = remember(viewModel) { QuoteSink { text, source -> viewModel.quotes.add(text, source) } }
    // SOF-107: "Stopp planen…" dialog and the armed stop it edits.
    var scheduleStopOpen by remember { mutableStateOf(false) }
    val scheduledStop by viewModel.scheduledStop.stop.collectAsState()

    DisposableEffect(viewModel) {
        viewModel.setTranscriptVisible(true)
        onDispose { viewModel.setTranscriptVisible(false) }
    }

    LaunchedEffect(foreground, state.readThroughRevision, state.isSyncingTail, state.warning) {
        if (foreground && state.blocks.isEmpty() && !state.hasMore) {
            viewModel.markDisplayed(state.readThroughRevision, state.renderedReadState)
        }
    }

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val slashSuggestions by viewModel.slashSuggestions.collectAsState()
    val mentionSuggestions by viewModel.mentionSuggestions.collectAsState()
    val skillSuggestions by viewModel.skillSuggestions.collectAsState()

    // --------------------------------------------------------- attachments --
    val attachmentItems by viewModel.attachments.items.collectAsState()
    var attachmentSheetOpen by remember { mutableStateOf(false) }
    val preparer = remember { AttachmentPreparer(context) }

    /** Read + policy-apply one pick, then hand it to the upload tray. */
    suspend fun ingestUri(uri: Uri) {
        when (val result = preparer.prepare(uri)) {
            is PrepareResult.Ready -> viewModel.attachments.add(result.attachment)
            is PrepareResult.TooLarge -> snackbarHostState.showSnackbar(
                context.getString(R.string.chat_notice_attachment_too_large, result.filename),
            )
            is PrepareResult.Unreadable -> snackbarHostState.showSnackbar(
                context.getString(R.string.chat_notice_attachment_unreadable, result.filename),
            )
        }
    }

    fun ingestUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch { uris.forEach { ingestUri(it) } }
    }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(),
    ) { uris -> ingestUris(uris) }
    val documentPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris -> ingestUris(uris) }

    // The camera app may rotate/kill us while open — keep the scratch target.
    var pendingCapture by rememberSaveable(stateSaver = CameraCaptureSaver) {
        mutableStateOf<CameraCapture?>(null)
    }
    val takePictureLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture(),
    ) { success ->
        val capture = pendingCapture
        pendingCapture = null
        if (capture == null) return@rememberLauncherForActivityResult
        if (!success) {
            capture.discard()
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            ingestUri(capture.uri)
            capture.discard()
        }
    }

    fun launchCamera() {
        val capture = preparer.newCameraCapture()
        pendingCapture = capture
        takePictureLauncher.launch(capture.uri)
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            launchCamera()
        } else {
            scope.launch {
                snackbarHostState.showSnackbar(context.getString(R.string.chat_notice_camera_permission))
            }
        }
    }
    val onTakePhoto: () -> Unit = {
        // The manifest declares CAMERA (QR pairing), which makes the runtime
        // grant mandatory for ACTION_IMAGE_CAPTURE too.
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) launchCamera() else cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
    }

    val interactions = remember(state.flavor, state.permissionOverrides, codexPlanActions, viewModel) {
        ChatInteractions(
            flavor = state.flavor,
            permissionOverrides = state.permissionOverrides,
            resolvePermission = viewModel::resolvePermission,
            retryFailedMessage = viewModel::retryFailedMessage,
            codexPlanActions = codexPlanActions,
            implementCodexPlan = viewModel::implementCodexPlan,
            continueCodexPlan = viewModel::continueCodexPlan,
        )
    }

    /**
     * Reveal an outline entry's message in the transcript. Detaching from
     * the tail comes first — the follow-tail correction would otherwise
     * snap the list straight back to the newest message. The list keeps a
     * fixed header row at index 0, hence the +1; each outline entry targets
     * a block id the transcript rows are keyed by, so the lookup cannot
     * drift between the panel and the list.
     */
    val onOutlineSelect: (ConversationOutlineItem) -> Unit = { item ->
        outlineSheetOpen = false
        viewModel.dismissOutlinePaging()
        readingState.followsTail = false
        val rowIndex = state.blocks.indexOfFirst { it.stableId == item.targetBlockId }
        if (rowIndex >= 0) {
            scope.launch { transcriptList.scrollToItem(rowIndex + 1) }
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                expandedHeight = toolbarHeight,
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.chat_back))
                    }
                },
                title = {
                    ChatTitle(
                        header = state.header,
                        extras = headerExtras,
                        reconnecting = reconnecting && !isOffline,
                        isOffline = isOffline,
                        disconnectFailure = sessionOutage?.failure,
                        retry = viewModel::retry,
                    )
                },
                actions = {
                    // Few icons (device feedback: four icons squeezed the
                    // title out) — search (SOF-68), gear for the frequent
                    // config switches, everything else in the overflow menu.
                    IconButton(onClick = { searchSheetOpen = true }, modifier = Modifier.testTag("chat-search-open")) {
                        Icon(painterResource(R.drawable.ic_sym_search), contentDescription = stringResource(R.string.session_search_open))
                    }
                    IconButton(onClick = { configSheetOpen = true }) {
                        Icon(Icons.Filled.Settings, contentDescription = stringResource(R.string.chat_open_settings))
                    }
                    val inputTranslationAvailable by viewModel.inputTranslationAvailable.collectAsState()
                    SessionOverflowMenu(
                        active = state.header.active,
                        onOpenFiles = onOpenFiles,
                        scratchlistCount = scratchlistCount,
                        onOpenScratchlist = if (viewModel.scratchlistEnabled) onOpenScratchlist else null,
                        // Web gating: active session on a host that reports
                        // terminal support (SOF-73).
                        onOpenTerminal = if (state.header.active && state.header.terminalSupported) onOpenTerminal else null,
                        onOpenOutline = { outlineSheetOpen = true },
                        onRename = { renameDialogOpen = true },
                        onExport = if (sessionExport != null) {
                            { exportDialogOpen = true }
                        } else {
                            null
                        },
                        translateInputEnabled = state.header.translateInput,
                        // Web parity: offered when the hub has a provider, or to
                        // switch off a session that was left translating.
                        onToggleTranslateInput = if (inputTranslationAvailable || state.header.translateInput) {
                            viewModel::toggleTranslateInput
                        } else {
                            null
                        },
                        onReopen = viewModel::reopenSession,
                        onDelete = { deleteDialogOpen = true },
                        // Draft-level action, relocated from the composer's
                        // own overflow (one less button in the input bar).
                        onParkDraft = if (
                            viewModel.scratchlistEnabled &&
                            (composerState.text.isNotBlank() || attachmentItems.isNotEmpty())
                        ) {
                            viewModel::parkComposerDraft
                        } else {
                            null
                        },
                        // SOF-39: hidden until the hub settings answered.
                        mute = hubSettings?.let { settings ->
                            SessionMuteMenu(
                                mutedDirectly = ChatMute.isSessionMutedDirectly(
                                    settings,
                                    viewModel.sessionId,
                                    System.currentTimeMillis(),
                                ),
                                onMute = viewModel::muteSession,
                                onUnmute = viewModel::unmuteSession,
                            )
                        },
                        onArchive = viewModel::archiveSession,
                        // Web gating: an active session, or one with a stop to change.
                        onScheduleStop = if (state.header.active || scheduledStop != null) {
                            { scheduleStopOpen = true }
                        } else {
                            null
                        },
                        scheduledStopArmed = scheduledStop != null,
                        onForkSession = if (state.canForkSession) {
                            { viewModel.onHistoryAction(HistoryAction.Fork(null)) }
                        } else {
                            null
                        },
                        onBranchSession = if (state.canBranchSession) {
                            { viewModel.onHistoryAction(HistoryAction.Branch(BranchPoint())) }
                        } else {
                            null
                        },
                        onCopyReference = {
                            val reference = Mentions.buildSessionReferenceText(state.header.title, viewModel.sessionId)
                            // Text only; a clipboard failure is a silent no-op (web `safeCopyToClipboard`).
                            val copied = runCatching {
                                context.getSystemService(ClipboardManager::class.java)
                                    .setPrimaryClip(ClipData.newPlainText("HAPI", reference))
                            }.isSuccess
                            if (copied) {
                                scope.launch {
                                    snackbarHostState.showSnackbar(context.getString(R.string.chat_reference_copied))
                                }
                            }
                        },
                    )
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            app.hapi.companion.ui.theme.ReadingColumn {
                // Edge-to-edge (enforced by targetSdk 35+): the bar owns its own
                // system insets — nav-bar padding when the keyboard is closed,
                // IME padding when open (inset consumption prevents doubling).
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .imePadding(),
                ) {
                    ChatStatusStrip(
                        quota = quota,
                        backgroundTasks = backgroundTasks,
                        onOpenQuota = { quotaDialogOpen = true },
                        onOpenBackgroundTasks = {
                            // The task list with "Beenden" lives in the status panel.
                            statusPanelExpanded = true
                            focusTerminalsRequest += 1
                        },
                    )
                    SessionTasksBarHost(controller = viewModel.sessionTasks, sessionBusy = composerState.canSteer)
                    QueuedMessagesBar(
                        rows = queuedRows,
                        onSteer = viewModel::steerQueuedMessage,
                        onDeliverNow = viewModel::deliverQueuedMessageNow,
                        onRetry = viewModel::retryIndeterminateMessage,
                        onEdit = viewModel::editQueuedMessage,
                        onCancel = viewModel::cancelQueuedMessage,
                    )
                    QuoteChipsBar(
                        quotes = quotes,
                        onJump = { quote -> navigator.jumpToMessage(quote.sourceBlockId) },
                        onRemove = { quote -> viewModel.quotes.remove(quote.id) },
                    )
                    ChatComposer(
                        state = composerState,
                        onTextChange = viewModel::onComposerChange,
                        onSend = { viewModel.sendMessage() },
                        onSendSteer = { viewModel.sendMessage(steer = true) },
                        onSendQueue = { viewModel.sendMessage(queue = true) },
                        limitResetAt = quota.limitResetAt,
                        scheduleTasks = rememberScheduleTaskOptions(
                            controller = viewModel.sessionTasks,
                            draftText = composerState.text,
                            onDraftConsumed = { viewModel.onComposerChange("", 0, 0) },
                        ),
                        onAbort = viewModel::abortSession,
                        attachments = attachmentItems,
                        onAddAttachment = { attachmentSheetOpen = true },
                        onAttachmentRetry = viewModel.attachments::retry,
                        onAttachmentRemove = viewModel.attachments::remove,
                        slashSuggestions = slashSuggestions,
                        onSlashCommandSelected = viewModel::selectSlashCommand,
                        mentionSuggestions = mentionSuggestions.ifEmpty { skillSuggestions },
                        onMentionSelected = viewModel::selectMentionSuggestion,
                        pendingSchedule = pendingSchedule,
                        onScheduleSelected = viewModel::setPendingSchedule,
                        onClearSchedule = { viewModel.setPendingSchedule(null) },
                        // SOF-75: scratchlist mode — Send parks the draft as an entry.
                        scratchlistCount = scratchlistCount,
                        onToggleScratchlist = if (viewModel.scratchlistEnabled) {
                            viewModel::toggleScratchlistMode
                        } else {
                            null
                        },
                    )
                }
            }
        },
    ) { padding ->
        CompositionLocalProvider(
            LocalMarkdownRenderCache provides viewModel.markdownCache,
            LocalChatMedia provides media,
            LocalMarkdownLinkHandler provides rememberChatLinkHandler(onOpenFile = onOpenFile),
            LocalChatInteractions provides interactions,
            LocalTranscriptNavigator provides navigator,
            LocalQuoteSink provides quoteSink,
        ) {
            // The expanded status panel never takes more than half of the
            // space left between the bars (keyboard included), capped at 24rem.
            var contentHeightPx by remember { mutableIntStateOf(0) }
            val density = LocalDensity.current
            val statusBodyMax = if (contentHeightPx > 0) {
                minOf(with(density) { (contentHeightPx * 0.5f).toDp() }, SessionStatusBodyMaxHeight)
            } else {
                SessionStatusBodyMaxHeight
            }
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .onSizeChanged { contentHeightPx = it.height },
            ) {
                // Global pipe state: offline always shows; a global outage only
                // while the session pipe is fine (its own state is in the title).
                when (val notice = globalConnectionNotice) {
                    GlobalConnectionNotice.Offline -> OfflineBanner()
                    is GlobalConnectionNotice.Reconnecting -> if (!reconnecting) ReconnectingBanner(notice)
                    else -> Unit
                }
                ScheduledStopChipHost(
                    controller = viewModel.scheduledStop,
                    onOpen = { scheduleStopOpen = true },
                    snackbarHostState = snackbarHostState,
                )
                state.sessionStatus?.let { status ->
                    SessionStatusPanel(
                        status = status,
                        expanded = statusPanelExpanded,
                        onExpandedChange = { statusPanelExpanded = it },
                        stopStates = backgroundTaskStops,
                        onStopTask = viewModel::stopBackgroundTask,
                        bodyMaxHeight = statusBodyMax,
                        focusTerminalsRequest = focusTerminalsRequest,
                        onFocusTerminalsHandled = { focusTerminalsRequest = 0 },
                        onOpenAgent = onOpenAgent,
                    )
                }
                Box(modifier = Modifier.weight(1f)) {
                    when {
                        state.isInitialLoading -> InitialLoading()
                        state.loadFailed -> LoadFailed(onRetry = viewModel::retry)
                        state.blocks.isEmpty() && !state.hasMore -> EmptyChat()
                        else -> ChatTranscript(
                            state = state, paging = historyPaging, jumpToken = jumpToken,
                            jumpingLatest = jumpingLatest,
                            onViewport = viewModel::readingViewportChanged,
                            onLayout = viewModel::historyLaidOut,
                            foreground = foreground, onTailDisplayed = viewModel::markDisplayed,
                            onRetryHistory = viewModel::loadOlder,
                            onJumpToLatest = viewModel::jumpToLatest,
                            listState = transcriptList, readingState = readingState,
                            messageAggregates = state.messageAggregates,
                            onShowMessageInfo = { messageInfoBlock = it },
                            onHistoryAction = viewModel::onHistoryAction,
                        )
                    }
                    if (!state.loadFailed) state.warning?.let { warning ->
                        Box(Modifier.align(Alignment.TopCenter).padding(8.dp)) {
                            DegradedBanner(warning, viewModel::retry)
                        }
                    }
                    if (
                        !state.isInitialLoading &&
                        !state.loadFailed &&
                        state.isSyncingTail &&
                        state.blocks.isNotEmpty() &&
                        state.warning == null
                    ) {
                        Box(Modifier.align(Alignment.TopCenter).padding(top = 8.dp)) {
                            SyncingTailPill()
                        }
                    }
                    // SOF-60: what became of the last stop.
                    stopNotice?.let { notice ->
                        StopNoticeCard(
                            notice = notice,
                            onForce = viewModel::forceStopSession,
                            onDismiss = viewModel::dismissStopNotice,
                            modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }
        }
    }

    if (attachmentSheetOpen) {
        AttachmentPickerSheet(
            onDismiss = { attachmentSheetOpen = false },
            onPickPhotos = {
                photoPickerLauncher.launch(
                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo),
                )
            },
            onTakePhoto = onTakePhoto,
            onPickFiles = { documentPickerLauncher.launch(arrayOf("*/*")) },
        )
    }
    if (scheduleStopOpen) {
        ScheduleStopDialog(
            scheduledStop = scheduledStop,
            quotaBuckets = quota.buckets,
            onSchedule = viewModel.scheduledStop::schedule,
            onCancelStop = viewModel.scheduledStop::cancel,
            onDismiss = { scheduleStopOpen = false },
        )
    }
    if (quotaDialogOpen && quota.buckets.isNotEmpty()) {
        QuotaDetailsDialog(quota = quota, onDismiss = { quotaDialogOpen = false })
    }
    if (configSheetOpen) {
        SessionConfigSheet(
            config = configState,
            contextUsage = state.contextUsage,
            quota = quota,
            onDismiss = { configSheetOpen = false },
            onSetPermissionMode = viewModel::setPermissionMode,
            onSetModel = viewModel::setModel,
            onSetEffort = viewModel::setEffort,
            onLoadModelOptions = viewModel::loadModelOptions,
        )
    }
    if (outlineSheetOpen) {
        OutlinePanel(
            items = state.conversationOutline,
            hasMore = state.hasMore,
            loadingMore = state.isLoadingOlder || state.isSyncingTail,
            // Bounded: one page per tap, in history mode; never the
            // transcript's persistent viewport demand.
            onLoadMore = viewModel::loadOlderForOutline,
            onSelect = onOutlineSelect,
            onDismiss = {
                outlineSheetOpen = false
                viewModel.dismissOutlinePaging()
            },
        )
    }
    if (searchSheetOpen) {
        SessionSearchSheet(
            controller = viewModel.contentSearch,
            onSelect = { match ->
                searchSheetOpen = false
                navigator.jumpToMessage(match.messageId) {
                    // Zwischen Suche und Sprung zurückgespult oder gelöscht.
                    scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.session_search_match_gone)) }
                }
            },
            onDismiss = { searchSheetOpen = false },
        )
    }
    if (renameDialogOpen) {
        RenameSessionDialog(
            initialName = state.header.name ?: state.header.title,
            onConfirm = { name ->
                renameDialogOpen = false
                viewModel.renameSession(name)
            },
            onDismiss = { renameDialogOpen = false },
            onClearName = if (state.header.name.isNullOrBlank()) {
                null
            } else {
                {
                    renameDialogOpen = false
                    viewModel.clearSessionName()
                }
            },
        )
    }
    if (deleteDialogOpen) {
        DeleteSessionDialog(
            sessionTitle = state.header.title,
            onConfirm = {
                deleteDialogOpen = false
                viewModel.deleteSession()
            },
            onDismiss = { deleteDialogOpen = false },
        )
    }
    if (exportDialogOpen && sessionExport != null) {
        SessionExportDialog(
            sessionId = viewModel.sessionId,
            support = sessionExport,
            onDismiss = { exportDialogOpen = false },
            onSaved = { filename ->
                scope.launch {
                    snackbarHostState.showSnackbar(
                        context.getString(R.string.session_export_saved, filename),
                    )
                }
            },
        )
    }
    // SOF-99 part 2: fork / rewind preview and branch dialogs.
    val forkFlow by viewModel.forkFlow.state.collectAsState()
    ForkFlowDialogs(flow = forkFlow, prefixMayHaveMore = state.hasMore, controller = viewModel.forkFlow)
    val branchDialog by viewModel.branchDialog.collectAsState()
    val branchModels by viewModel.branchModels.collectAsState()
    branchDialog?.let { dialog ->
        BranchConversationDialog(
            ui = dialog,
            models = branchModels,
            onDismiss = viewModel::closeBranch,
            onSubmit = viewModel::submitBranch,
        )
    }
    messageInfoBlock?.let { infoBlock ->
        val labels = remember(infoBlock, state.messageAggregates) {
            messageMetadataForBlock(infoBlock, state.messageAggregates)
                ?.let(::buildMessageMetadataLabels)
                .orEmpty()
        }
        if (labels.isNotEmpty()) {
            MessageMetadataDialog(
                labels = labels,
                onDismiss = { messageInfoBlock = null },
            )
        }
    }
}

/**
 * Top-bar ⋮ menu: navigation entries first (Files always, Scratchlist with
 * entry count when enabled, the conversation outline), then Rename always,
 * Export when supported; the input-translation toggle when offered; Reopen
 * only for inactive sessions; Delete last.
 */
@Composable
private fun SessionOverflowMenu(
    active: Boolean,
    onRename: () -> Unit,
    onReopen: () -> Unit,
    onDelete: () -> Unit,
    onOpenFiles: () -> Unit = {},
    /** Entry-count suffix on the scratchlist row. */
    scratchlistCount: Int = 0,
    /** null ⇒ scratchlist row hidden (feature off / tests). */
    onOpenScratchlist: (() -> Unit)? = null,
    /** null ⇒ terminal row hidden (inactive/unsupported session / tests). */
    onOpenTerminal: (() -> Unit)? = null,
    /** null ⇒ outline row hidden (tests / previews). */
    onOpenOutline: (() -> Unit)? = null,
    /** null ⇒ hidden (no export support / tests). */
    onExport: (() -> Unit)? = null,
    /** null ⇒ hidden (scratchlist off or empty composer). */
    onParkDraft: (() -> Unit)? = null,
    /** null ⇒ hidden (hub has no translation provider and the session is off). */
    onToggleTranslateInput: (() -> Unit)? = null,
    translateInputEnabled: Boolean = false,
    /** SOF-39 mute entry; null ⇒ hidden (hub settings not loaded). */
    mute: SessionMuteMenu? = null,
    /** Stop a running session (`POST /archive`); offered while active. */
    onArchive: (() -> Unit)? = null,
    /** Copy the session reference prose (web "Referenz kopieren"). */
    onCopyReference: (() -> Unit)? = null,
    /** "Abzweigen": fork the current conversation; null ⇒ hidden. */
    onForkSession: (() -> Unit)? = null,
    /** "Abzweigen mit Optionen…" (branch); null ⇒ hidden. */
    onBranchSession: (() -> Unit)? = null,
    /** "Stopp planen…" (SOF-107); null ⇒ hidden. */
    onScheduleStop: (() -> Unit)? = null,
    /** A stop is armed: the entry reads "Geplanten Stopp ändern…". */
    scheduledStopArmed: Boolean = false,
) {
    var open by remember { mutableStateOf(false) }
    var muteExpanded by remember { mutableStateOf(false) }
    IconButton(onClick = {
        muteExpanded = false
        open = true
    }) {
        Icon(Icons.Filled.MoreVert, contentDescription = stringResource(R.string.chat_session_actions))
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
        DropdownMenuItem(
            text = { Text(stringResource(R.string.chat_open_files)) },
            leadingIcon = { Icon(FolderGlyph, contentDescription = null) },
            onClick = {
                open = false
                onOpenFiles()
            },
        )
        if (onOpenTerminal != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_open_terminal)) },
                leadingIcon = { Icon(painterResource(R.drawable.ic_sym_terminal), contentDescription = null) },
                onClick = {
                    open = false
                    onOpenTerminal()
                },
            )
        }
        if (onOpenScratchlist != null) {
            DropdownMenuItem(
                text = {
                    Text(
                        if (scratchlistCount > 0) {
                            stringResource(R.string.chat_open_scratchlist_count, scratchlistCount)
                        } else {
                            stringResource(R.string.chat_open_scratchlist)
                        },
                    )
                },
                onClick = {
                    open = false
                    onOpenScratchlist()
                },
            )
        }
        if (onOpenOutline != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.outline_open)) },
                onClick = {
                    open = false
                    onOpenOutline()
                },
            )
        }
        HorizontalDivider()
        DropdownMenuItem(
            text = { Text(stringResource(R.string.sessions_action_rename)) },
            onClick = {
                open = false
                onRename()
            },
        )
        if (onExport != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.sessions_action_export)) },
                onClick = {
                    open = false
                    onExport()
                },
            )
        }
        if (onToggleTranslateInput != null) {
            DropdownMenuItem(
                text = {
                    Text(
                        stringResource(
                            if (translateInputEnabled) {
                                R.string.chat_translate_input_off
                            } else {
                                R.string.chat_translate_input_on
                            },
                        ),
                    )
                },
                onClick = {
                    open = false
                    onToggleTranslateInput()
                },
            )
        }
        if (onForkSession != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_session_fork)) },
                onClick = {
                    open = false
                    onForkSession()
                },
            )
        }
        if (onBranchSession != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_history_branch)) },
                onClick = {
                    open = false
                    onBranchSession()
                },
            )
        }
        if (onParkDraft != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_park_draft)) },
                onClick = {
                    open = false
                    onParkDraft()
                },
            )
        }
        if (onCopyReference != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_copy_reference)) },
                onClick = {
                    open = false
                    onCopyReference()
                },
            )
        }
        if (mute != null) {
            if (mute.mutedDirectly) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_mute_unmute)) },
                    onClick = {
                        open = false
                        mute.onUnmute()
                    },
                )
            } else {
                // Web `MuteMenuItems`: "Mute…" unfolds the durations in place.
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_mute_menu)) },
                    onClick = { muteExpanded = !muteExpanded },
                )
                if (muteExpanded) {
                    ChatMute.Duration.entries.forEach { duration ->
                        DropdownMenuItem(
                            text = {
                                Text(
                                    stringResource(muteDurationLabel(duration)),
                                    modifier = Modifier.padding(start = 16.dp),
                                )
                            },
                            onClick = {
                                open = false
                                muteExpanded = false
                                mute.onMute(duration)
                            },
                        )
                    }
                }
            }
        }
        if (onScheduleStop != null) {
            DropdownMenuItem(
                text = {
                    Text(
                        stringResource(
                            if (scheduledStopArmed) R.string.scheduled_stop_menu_change else R.string.scheduled_stop_menu,
                        ),
                    )
                },
                onClick = {
                    open = false
                    onScheduleStop()
                },
            )
        }
        if (active && onArchive != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.sessions_action_archive)) },
                onClick = {
                    open = false
                    onArchive()
                },
            )
        }
        if (!active) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.sessions_action_reopen)) },
                onClick = {
                    open = false
                    onReopen()
                },
            )
        }
        DropdownMenuItem(
            text = { Text(stringResource(R.string.sessions_action_delete), color = MaterialTheme.colorScheme.error) },
            onClick = {
                open = false
                onDelete()
            },
        )
    }
}


/** The chat menu's mute entry (SOF-39). */
internal class SessionMuteMenu(
    val mutedDirectly: Boolean,
    val onMute: (ChatMute.Duration) -> Unit,
    val onUnmute: () -> Unit,
)

internal fun muteDurationLabel(duration: ChatMute.Duration): Int = when (duration) {
    ChatMute.Duration.OneHour -> R.string.chat_mute_1h
    ChatMute.Duration.EightHours -> R.string.chat_mute_8h
    ChatMute.Duration.OneDay -> R.string.chat_mute_1d
    ChatMute.Duration.OneWeek -> R.string.chat_mute_1w
    ChatMute.Duration.Forever -> R.string.chat_mute_forever
}

@Composable
private fun ChatTitle(
    header: ChatHeaderUi,
    extras: ChatHeaderExtras,
    reconnecting: Boolean,
    isOffline: Boolean = false,
    disconnectFailure: ConnectionFailure? = null,
    retry: () -> Unit,
) {
    Column(Modifier.heightIn(min = 48.dp).then(if (reconnecting) Modifier.clickable(onClick = retry) else Modifier),
        verticalArrangement = Arrangement.Center) {
        Text(header.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        // Always reserve the subtitle slot; reconnect phases never resize the transcript.
        // While Claude works, the running turn time leads the line (SOF-55).
        val working = header.thinkingSince?.let { stringResource(R.string.chat_working_for, rememberWorkingDuration(it)) }
        // SOF-99 (web SessionHeader): flavor · model · effort · cost · machine · worktree.
        val cost = extras.costUsd?.let { usd ->
            stringResource(
                if (extras.showCostLabel) R.string.chat_cost else R.string.chat_cost_short,
                formatSessionCost(usd),
            )
        }
        val meta = if (extras.modelLabel != null || extras.effortLabel != null || cost != null) {
            listOfNotNull(header.flavorLabel, extras.modelLabel, extras.effortLabel, cost, header.location)
                .joinToString(" · ")
                .takeIf { it.isNotEmpty() }
        } else {
            header.subtitle
        }
        val subtitle = when {
            isOffline -> stringResource(R.string.chat_header_offline)
            reconnecting && disconnectFailure != null ->
                stringResource(R.string.chat_reconnecting_with_reason, connectionFailureReasonText(disconnectFailure))
            reconnecting -> stringResource(R.string.chat_reconnecting_retry)
            else -> listOfNotNull(working, meta).joinToString(" · ")
        }
        Text(
            subtitle,
            style = app.hapi.companion.ui.theme.HapiTypography.caption,
            color = if (isOffline || reconnecting) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Small pill over the transcript while the tail catches up (rows already shown). */
@Composable
private fun SyncingTailPill() {
    Surface(
        shape = androidx.compose.foundation.shape.RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface,
        tonalElevation = 2.dp,
        shadowElevation = 2.dp,
        modifier = Modifier.testTag("chat-syncing-tail-pill"),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        ) {
            CircularProgressIndicator(
                strokeWidth = 1.5.dp,
                modifier = Modifier.size(12.dp),
            )
            Text(
                text = stringResource(R.string.chat_syncing_latest_messages),
                style = MaterialTheme.typography.labelSmall,
            )
        }
    }
}

/**
 * Maps raw English exception messages from `MessageWindowStore` into localized
 * string resource ids so `DegradedBanner` never leaks raw socket exceptions.
 */
internal fun localizedWindowWarningRes(rawWarning: String): Int {
    val lower = rawWarning.lowercase(Locale.ROOT)
    return when {
        "merged tool call" in lower -> R.string.chat_warning_refresh_tool_failed
        "older messages" in lower || "history cursor" in lower -> R.string.chat_warning_older_load_failed
        "timed out" in lower || "timeout" in lower || "no answer from the hub" in lower -> R.string.chat_warning_sync_timeout
        "unable to resolve" in lower ||
            "connection abort" in lower ||
            "connection reset" in lower ||
            "connection refused" in lower ||
            "failed to connect" in lower ||
            "network is unreachable" in lower ||
            "unexpected end of stream" in lower ||
            "broken pipe" in lower ||
            "offline" in lower ||
            "econn" in lower ||
            "socket" in lower -> R.string.chat_warning_network_error
        else -> R.string.chat_warning_sync_failed
    }
}

@Composable
private fun DegradedBanner(warning: String, onRetry: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = stringResource(localizedWindowWarningRes(warning)),
                style = MaterialTheme.typography.labelMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 6.dp, bottom = 6.dp),
            )
            TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
        }
    }
}

// ----------------------------------------------------------------- states --

@Composable
private fun InitialLoading() {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Spacer(modifier = Modifier.size(12.dp))
        Text(
            text = stringResource(R.string.chat_loading_messages),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun LoadFailed(onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_load_failed_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_load_failed_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.size(12.dp))
        TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
    }
}

@Composable
private fun EmptyChat() {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_empty_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_empty_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ------------------------------------------------------------- notices --

/**
 * Localize a [ChatNotice] (B-M5a). Server/exception detail text, when
 * present, is shown verbatim — matching the pre-i18n `message ?: fallback`
 * behavior — so hub-side wording is never mistranslated.
 */
internal fun chatNoticeText(context: Context, notice: ChatNotice): String = when (notice) {
    ChatNotice.DraftParked -> context.getString(R.string.chat_notice_draft_parked)
    ChatNotice.ScratchlistFull -> context.getString(R.string.chat_notice_scratchlist_full)
    ChatNotice.ScratchlistParkFailed -> context.getString(R.string.chat_notice_park_failed)
    ChatNotice.ScratchlistPromoteStagingFailed ->
        context.getString(R.string.chat_notice_scratchlist_stage_failed)
    ChatNotice.ScratchlistRehydratePartial ->
        context.getString(R.string.chat_notice_scratchlist_rehydrate_failed)
    ChatNotice.AttachmentsUploading -> context.getString(R.string.chat_notice_attachments_uploading)
    ChatNotice.PromotedAttachmentsLoading ->
        context.getString(R.string.chat_notice_promoted_attachments_loading)
    ChatNotice.ResumeFailed -> context.getString(R.string.chat_notice_resume_failed)
    ChatNotice.QueuedEditKeptDraft -> context.getString(R.string.chat_notice_edit_kept_draft)
    ChatNotice.QueuedEditScheduleDropped -> context.getString(R.string.chat_notice_edit_schedule_dropped)
    ChatNotice.ScheduleAttachmentConflict -> context.getString(R.string.chat_notice_schedule_attachment_conflict)
    ChatNotice.QueuedAlreadyDelivered -> context.getString(R.string.chat_notice_already_delivered)
    ChatNotice.PermissionAlreadyHandled -> context.getString(R.string.chat_notice_request_already_handled)
    ChatNotice.DeleteConflictActive -> context.getString(R.string.sessions_error_delete_active)
    is ChatNotice.AbortFailed -> notice.detail ?: context.getString(R.string.chat_notice_abort_failed)
    is ChatNotice.RenameFailed -> notice.detail ?: context.getString(R.string.chat_notice_rename_failed)
    is ChatNotice.DeleteFailed -> notice.detail ?: context.getString(R.string.chat_notice_delete_failed)
    is ChatNotice.ReopenFailed -> notice.detail ?: context.getString(R.string.sessions_reopen_failed_fallback)
    is ChatNotice.CancelQueuedFailed -> notice.detail ?: context.getString(R.string.chat_notice_cancel_failed)
    is ChatNotice.SteerFailed -> notice.detail ?: context.getString(R.string.chat_notice_steer_failed)
    is ChatNotice.PermissionRequestFailed -> notice.detail ?: context.getString(R.string.chat_notice_request_failed)
    is ChatNotice.ModelsLoadFailed -> notice.detail ?: context.getString(R.string.chat_notice_models_failed)
    is ChatNotice.ReadStateFailed -> notice.detail ?: context.getString(R.string.chat_notice_read_state_failed)
    is ChatNotice.ConfigUpdateFailed -> notice.detail ?: context.getString(R.string.chat_notice_config_failed)
    is ChatNotice.TranslateInputFailed -> notice.detail ?: context.getString(R.string.chat_notice_config_failed)
    is ChatNotice.MuteFailed -> notice.detail ?: context.getString(R.string.chat_notice_mute_failed)
    is ChatNotice.ArchiveFailed -> notice.detail ?: context.getString(R.string.chat_notice_archive_failed)
    ChatNotice.Rewound -> context.getString(R.string.chat_notice_rewound)
    is ChatNotice.BranchWarning -> notice.detail
}
