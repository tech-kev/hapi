package app.hapi.companion.feature.files

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.launch
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.wire.FileSearchItem

/**
 * Session files browser (`chat/{sessionId}/files`), the Android take on web
 * `files.tsx`: **Changes** (branch header + staged/unstaged sections with
 * status letters and ±counts), **Browse** (lazily expanded directory tree,
 * dirs-first sort, hidden-file toggle), **Search** (debounced ripgrep query).
 * Rows open the file viewer — Changes rows carry their staged side so the
 * viewer opens on the right diff.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FilesScreen(
    viewModel: FilesViewModel,
    onBack: () -> Unit,
    onOpenFile: (path: String, staged: Boolean?) -> Unit,
    modifier: Modifier = Modifier,
    /** Insert a workspace path into the chat composer (SOF-64); null hides the action. */
    onAddToComposer: ((String) -> Unit)? = null,
    /** Session root, for "copy absolute path"; null hides that action. */
    basePath: String? = null,
) {
    DisposableEffect(viewModel) {
        viewModel.start()
        onDispose { }
    }

    val changes by viewModel.changes.collectAsState()
    val browse by viewModel.browse.collectAsState()
    val search by viewModel.search.collectAsState()
    val uploadProgress by viewModel.writes.progress.collectAsState()
    val confirm by viewModel.writes.confirm.collectAsState()
    var tab by rememberSaveable { mutableIntStateOf(0) }
    val snackbar = remember { SnackbarHostState() }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val rootLabel = stringResource(R.string.files_project_root)
    fun dirLabel(dir: String) = dir.ifEmpty { rootLabel }

    LaunchedEffect(viewModel) {
        viewModel.writes.notices.collect { notice ->
            val text = when (notice) {
                is FilesNotice.UploadDone -> context.getString(R.string.files_upload_done, notice.name, dirLabel(notice.dir))
                is FilesNotice.UploadFailed -> context.getString(R.string.files_upload_failed, notice.name, notice.detail)
                is FilesNotice.Deleted -> context.getString(R.string.files_deleted, notice.path.substringAfterLast('/'))
                is FilesNotice.DeleteFailed -> context.getString(R.string.files_delete_failed, notice.detail)
            }
            snackbar.showSnackbar(text)
        }
    }

    // The picker result needs the target folder, which a process death
    // during picking must not lose.
    var uploadTarget by rememberSaveable { mutableStateOf<String?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val dir = uploadTarget ?: return@rememberLauncherForActivityResult
        uploadTarget = null
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val resolver = context.contentResolver
        val sources = uris.map { uri -> uploadSourceOf(resolver, uri) }
        viewModel.uploadTo(dir, sources)
    }
    // SOF-107: save a workspace file through the SAF picker (upstream #2129).
    val download = rememberFileDownload(fetch = viewModel::fetchDownload, snackbar = snackbar)
    val actions = FileRowActions(
        uploadEnabled = uploadProgress == null && confirm == null,
        onUpload = { dir ->
            uploadTarget = dir
            picker.launch(arrayOf("*/*"))
        },
        onDelete = viewModel.writes::requestDelete,
        onAddToComposer = onAddToComposer?.let { add -> { path -> add(formatFileReference(path)) } },
        onCopyPath = { path ->
            copyToClipboard(context, path)
            scope.launch { snackbar.showSnackbar(context.getString(R.string.files_path_copied)) }
        },
        absolutePath = basePath?.let { base -> { path -> joinWorkspacePath(base, path) } },
        onDownload = download::start,
        downloadingPath = download.busyPath,
    )

    confirm?.let { pending ->
        when (pending) {
            is FilesConfirm.Replace -> AlertDialog(
                onDismissRequest = { viewModel.writes.answer(false) },
                title = { Text(stringResource(R.string.files_overwrite_title)) },
                text = { Text(stringResource(R.string.files_overwrite_description, pending.name, dirLabel(pending.dir))) },
                confirmButton = {
                    TextButton(onClick = { viewModel.writes.answer(true) }) {
                        Text(stringResource(R.string.files_overwrite_confirm))
                    }
                },
                dismissButton = {
                    TextButton(onClick = { viewModel.writes.answer(false) }) { Text(stringResource(R.string.files_cancel)) }
                },
            )
            is FilesConfirm.Delete -> AlertDialog(
                onDismissRequest = { viewModel.writes.answer(false) },
                title = { Text(stringResource(R.string.files_delete_title)) },
                text = { Text(stringResource(R.string.files_delete_description, pending.path)) },
                confirmButton = {
                    TextButton(onClick = { viewModel.writes.answer(true) }) {
                        Text(stringResource(R.string.files_delete_confirm), color = MaterialTheme.colorScheme.error)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { viewModel.writes.answer(false) }) { Text(stringResource(R.string.files_cancel)) }
                },
            )
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.files_back))
                    }
                },
                title = { Text(stringResource(R.string.files_title)) },
                actions = {
                    IconButton(
                        onClick = {
                            when (tab) {
                                0 -> viewModel.refreshChanges()
                                1 -> viewModel.refreshBrowse()
                                else -> viewModel.refreshSearch()
                            }
                        },
                    ) {
                        Icon(Icons.Filled.Refresh, contentDescription = stringResource(R.string.files_refresh))
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            TabRow(selectedTabIndex = tab) {
                Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text(stringResource(R.string.files_tab_changes)) })
                Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text(stringResource(R.string.files_tab_browse)) })
                Tab(selected = tab == 2, onClick = { tab = 2 }, text = { Text(stringResource(R.string.files_tab_search)) })
            }
            uploadProgress?.let { progress -> UploadProgressRow(progress, dirLabel(progress.dir)) }
            when (tab) {
                0 -> ChangesTab(changes, onOpenFile)
                1 -> BrowseTab(
                    browse,
                    onToggleDirectory = viewModel::toggleDirectory,
                    onToggleHidden = viewModel::setShowHidden,
                    onOpenFile = { path -> onOpenFile(path, null) },
                    actions = actions,
                    onSort = viewModel::setSort,
                )
                else -> SearchTab(
                    search,
                    onQueryChange = viewModel::setSearchQuery,
                    onOpenFile = { path -> onOpenFile(path, null) },
                )
            }
        }
    }
}

// ------------------------------------------------------------ Changes tab --

@Composable
private fun ChangesTab(
    state: ChangesUiState,
    onOpenFile: (path: String, staged: Boolean?) -> Unit,
) {
    val colors = MaterialTheme.hapi

    Column(modifier = Modifier.fillMaxSize()) {
        state.error?.let { ErrorBanner(it) }

        when {
            state.loading && state.status == null -> CenteredProgress()
            state.status == null && state.notGitRepo -> CenteredHint(stringResource(R.string.files_git_not_repo))
            state.status == null -> CenteredHint(stringResource(R.string.files_git_unavailable))
            else -> {
                val status = state.status

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        GitBranchGlyph,
                        contentDescription = null,
                        tint = colors.hint,
                        modifier = Modifier.size(16.dp),
                    )
                    Column {
                        Text(
                            text = status.branch ?: stringResource(R.string.files_detached_head),
                            fontWeight = FontWeight.SemiBold,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Text(
                            text = stringResource(
                                R.string.files_staged_unstaged,
                                status.totalStaged,
                                status.totalUnstaged,
                            ),
                            fontSize = 12.sp,
                            color = colors.hint,
                        )
                    }
                }

                if (status.stagedFiles.isEmpty() && status.unstagedFiles.isEmpty()) {
                    CenteredHint(stringResource(R.string.files_no_changes))
                } else {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        if (status.stagedFiles.isNotEmpty()) {
                            item(key = "staged-header") {
                                SectionHeader(stringResource(R.string.files_staged_header, status.stagedFiles.size))
                            }
                            items(
                                status.stagedFiles.size,
                                key = { "staged-${status.stagedFiles[it].fullPath}-$it" },
                            ) { index ->
                                val file = status.stagedFiles[index]
                                GitFileRow(file) { onOpenFile(file.fullPath, true) }
                            }
                        }
                        if (status.unstagedFiles.isNotEmpty()) {
                            item(key = "unstaged-header") {
                                SectionHeader(stringResource(R.string.files_unstaged_header, status.unstagedFiles.size))
                            }
                            items(
                                status.unstagedFiles.size,
                                key = { "unstaged-${status.unstagedFiles[it].fullPath}-$it" },
                            ) { index ->
                                val file = status.unstagedFiles[index]
                                GitFileRow(file) { onOpenFile(file.fullPath, false) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionHeader(text: String) {
    Text(
        text = text,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.hapi.hint,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.hapi.codeHeaderBackground)
            .padding(horizontal = 16.dp, vertical = 6.dp),
    )
}

@Composable
private fun GitFileRow(file: GitFileStatus, onClick: () -> Unit) {
    val colors = MaterialTheme.hapi

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = file.fileName,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val subtitle = file.oldPath?.let { "$it → ${file.fullPath}" }
                ?: file.filePath.ifEmpty { stringResource(R.string.files_project_root) }
            Text(
                text = subtitle,
                fontSize = 12.sp,
                color = colors.hint,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
        }
        if (file.linesAdded > 0 || file.linesRemoved > 0) {
            Text(
                text = buildString {
                    if (file.linesAdded > 0) append("+${file.linesAdded}")
                    if (file.linesAdded > 0 && file.linesRemoved > 0) append(' ')
                    if (file.linesRemoved > 0) append("-${file.linesRemoved}")
                },
                fontFamily = HapiTypography.monoFamily,
                fontSize = 11.sp,
                color = colors.hint,
            )
        }
        StatusBadge(file)
    }
}

@Composable
private fun StatusBadge(file: GitFileStatus) {
    val color = statusColor(file.status, MaterialTheme.hapi.isDark)
    Text(
        text = statusLetter(file.status),
        fontSize = 10.sp,
        fontWeight = FontWeight.SemiBold,
        color = color,
        modifier = Modifier
            .border(1.dp, color, RoundedCornerShape(4.dp))
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

// ------------------------------------------------------------- Browse tab --

@Composable
private fun BrowseTab(
    state: BrowseUiState,
    onToggleDirectory: (String) -> Unit,
    onToggleHidden: (Boolean) -> Unit,
    onOpenFile: (path: String) -> Unit,
    actions: FileRowActions,
    onSort: (DirectorySort) -> Unit,
) {
    val colors = MaterialTheme.hapi

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f).clickable { onToggleHidden(!state.showHidden) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = state.showHidden, onCheckedChange = onToggleHidden)
                Text(stringResource(R.string.files_show_hidden), fontSize = 13.sp, color = colors.hint)
            }
            SortMenu(state.sort, onSort)
            TextButton(
                onClick = { actions.onUpload("") },
                enabled = actions.uploadEnabled,
                modifier = Modifier.testTag("files-upload-root"),
            ) {
                Text(stringResource(R.string.files_upload_here), fontSize = 13.sp)
            }
        }

        LazyColumn(modifier = Modifier.fillMaxSize()) {
            items(state.rows.size) { index ->
                when (val row = state.rows[index]) {
                    is BrowseRow.Dir -> DirectoryRow(row, onToggleDirectory, actions)
                    is BrowseRow.File -> FileRow(row, onOpenFile, actions)
                    is BrowseRow.Loading -> Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = rowIndent(row.depth) + 16.dp, top = 10.dp, bottom = 10.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    }
                    is BrowseRow.Error -> Text(
                        text = row.message,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = rowIndent(row.depth) + 16.dp, top = 8.dp, bottom = 8.dp, end = 16.dp),
                    )
                }
            }
        }
    }
}

private fun rowIndent(depth: Int) = (depth * 16).dp

@Composable
private fun DirectoryRow(row: BrowseRow.Dir, onToggle: (String) -> Unit, actions: FileRowActions) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onToggle(row.path) }
            .padding(start = rowIndent(row.depth) + 8.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(
            if (row.expanded) Icons.Filled.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = stringResource(if (row.expanded) R.string.files_collapse else R.string.files_expand),
            tint = MaterialTheme.hapi.hint,
            modifier = Modifier.size(18.dp),
        )
        Icon(
            FolderGlyph,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp),
        )
        Text(
            text = row.name,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        RowActionsMenu(row.name) { close ->
            DropdownMenuItem(
                text = { Text(stringResource(R.string.files_upload_here)) },
                enabled = actions.uploadEnabled,
                onClick = { close(); actions.onUpload(row.path) },
            )
            actions.onAddToComposer?.let { add ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.files_add_to_composer)) },
                    onClick = { close(); add("${row.path}/") },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.files_copy_path)) },
                onClick = { close(); actions.onCopyPath(row.path) },
            )
            actions.absolutePath?.let { absolute ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.files_copy_absolute_path)) },
                    onClick = { close(); actions.onCopyPath(absolute(row.path)) },
                )
            }
        }
    }
}

@Composable
private fun FileRow(row: BrowseRow.File, onOpenFile: (String) -> Unit, actions: FileRowActions) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onOpenFile(row.path) }
            // Files align with sibling directory names (chevron width offset).
            .padding(start = rowIndent(row.depth) + 30.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f).padding(vertical = 6.dp)) {
            Text(
                text = row.name,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            formatFileMetadata(row.size, row.modified)?.let {
                Text(text = it, fontSize = 11.sp, color = MaterialTheme.hapi.hint)
            }
        }
        if (actions.downloadingPath == row.path) {
            CircularProgressIndicator(
                modifier = Modifier.size(16.dp).testTag("files-download-progress"),
                strokeWidth = 2.dp,
            )
        }
        RowActionsMenu(row.name) { close ->
            DropdownMenuItem(
                text = { Text(stringResource(R.string.files_download)) },
                enabled = actions.downloadingPath == null,
                onClick = { close(); actions.onDownload(row.path, row.size) },
            )
            actions.onAddToComposer?.let { add ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.files_add_to_composer)) },
                    onClick = { close(); add(row.path) },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.files_copy_path)) },
                onClick = { close(); actions.onCopyPath(row.path) },
            )
            actions.absolutePath?.let { absolute ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.files_copy_absolute_path)) },
                    onClick = { close(); actions.onCopyPath(absolute(row.path)) },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.files_delete), color = MaterialTheme.colorScheme.error) },
                enabled = actions.uploadEnabled,
                onClick = { close(); actions.onDelete(row.path) },
            )
        }
    }
}

/** Browse order menu (web `files.sort.*`): field + direction in one list. */
@Composable
private fun SortMenu(current: DirectorySort, onSort: (DirectorySort) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val options = listOf(
        DirectorySort(DirectorySort.Field.Name, true) to R.string.files_sort_name_asc,
        DirectorySort(DirectorySort.Field.Name, false) to R.string.files_sort_name_desc,
        DirectorySort(DirectorySort.Field.Modified, false) to R.string.files_sort_newest,
        DirectorySort(DirectorySort.Field.Modified, true) to R.string.files_sort_oldest,
        DirectorySort(DirectorySort.Field.Size, false) to R.string.files_sort_largest,
        DirectorySort(DirectorySort.Field.Size, true) to R.string.files_sort_smallest,
    )
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag("files-sort")) {
            Icon(
                painterResource(R.drawable.ic_filter_list),
                contentDescription = stringResource(R.string.files_sort_title),
                tint = MaterialTheme.hapi.hint,
                modifier = Modifier.size(20.dp),
            )
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (sort, label) ->
                DropdownMenuItem(
                    text = {
                        Text(
                            stringResource(label),
                            fontWeight = if (sort == current) FontWeight.SemiBold else FontWeight.Normal,
                        )
                    },
                    onClick = {
                        open = false
                        onSort(sort)
                    },
                )
            }
        }
    }
}

/** Per-row "⋯" with the file actions; [items] gets a close callback. */
@Composable
private fun RowActionsMenu(name: String, items: @Composable (close: () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag("files-row-actions")) {
            Icon(
                painterResource(R.drawable.ic_sym_more_horiz),
                contentDescription = stringResource(R.string.files_actions) + ": " + name,
                tint = MaterialTheme.hapi.hint,
                modifier = Modifier.size(18.dp),
            )
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            items { open = false }
        }
    }
}

@Composable
private fun UploadProgressRow(progress: UploadProgress, dirLabel: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag("files-upload-progress")) {
        Text(
            stringResource(R.string.files_uploading, "${progress.name} → $dirLabel", progress.percent ?: 0),
            fontSize = 12.sp,
            color = MaterialTheme.hapi.hint,
            maxLines = 1,
            overflow = TextOverflow.MiddleEllipsis,
        )
        val percent = progress.percent
        if (percent != null) {
            LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
        } else {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth().padding(top = 4.dp))
        }
    }
}

/** What the browse rows can do beyond opening (SOF-64). */
private class FileRowActions(
    val uploadEnabled: Boolean,
    val onUpload: (dir: String) -> Unit,
    val onDelete: (path: String) -> Unit,
    val onAddToComposer: ((path: String) -> Unit)?,
    val onCopyPath: (path: String) -> Unit,
    val absolutePath: ((path: String) -> String)?,
    /** SOF-107: SAF download of one file; [downloadingPath] is the one in flight. */
    val onDownload: (path: String, size: Long?) -> Unit,
    val downloadingPath: String?,
)

/** Web `formatFileReference`: a backticked workspace path for the prompt. */
internal fun formatFileReference(relativePath: String): String = "`$relativePath`"

/** Session root + workspace-relative path. */
internal fun joinWorkspacePath(base: String, relativePath: String): String =
    if (relativePath.isEmpty()) base else base.trimEnd('/', '\\') + "/" + relativePath

private fun copyToClipboard(context: Context, text: String) {
    runCatching {
        context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("path", text))
    }
}

/** Name and size of a picked document (falls back to the last path segment). */
private fun uploadSourceOf(resolver: ContentResolver, uri: Uri): UploadSource {
    var name: String? = null
    var size: Long? = null
    runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIndex >= 0) name = cursor.getString(nameIndex)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
            }
        }
    }
    val fileName = name?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
        ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
        ?: "upload"
    return UploadSource(fileName, size) {
        resolver.openInputStream(uri) ?: throw java.io.FileNotFoundException(uri.toString())
    }
}

// ------------------------------------------------------------- Search tab --

@Composable
private fun SearchTab(
    state: SearchUiState,
    onQueryChange: (String) -> Unit,
    onOpenFile: (path: String) -> Unit,
) {
    val colors = MaterialTheme.hapi

    Column(modifier = Modifier.fillMaxSize()) {
        OutlinedTextField(
            value = state.query,
            onValueChange = onQueryChange,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            placeholder = { Text(stringResource(R.string.files_search_placeholder)) },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
            singleLine = true,
        )

        when {
            state.query.isBlank() -> CenteredHint(stringResource(R.string.files_search_hint))
            state.loading -> CenteredProgress()
            state.error != null -> ErrorBanner(state.error)
            state.searched && state.results.isEmpty() -> CenteredHint(stringResource(R.string.files_search_no_match))
            else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                items(state.results, key = { it.fullPath }) { item ->
                    SearchResultRow(item) { onOpenFile(item.fullPath) }
                }
            }
        }
    }
}

@Composable
private fun SearchResultRow(item: FileSearchItem, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = item.fullPath,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
            formatFileMetadata(item.size, item.modified)?.let {
                Text(text = it, fontSize = 11.sp, color = MaterialTheme.hapi.hint)
            }
        }
    }
}

// ------------------------------------------------------------------ misc --

@Composable
private fun ErrorBanner(message: String) {
    Text(
        text = message,
        fontSize = 12.sp,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.errorContainer)
            .padding(horizontal = 16.dp, vertical = 8.dp),
    )
}

@Composable
private fun CenteredProgress() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 48.dp),
        contentAlignment = Alignment.Center,
    ) {
        CircularProgressIndicator()
    }
}

@Composable
private fun CenteredHint(text: String) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 48.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = text, fontSize = 13.sp, color = MaterialTheme.hapi.hint)
    }
}
