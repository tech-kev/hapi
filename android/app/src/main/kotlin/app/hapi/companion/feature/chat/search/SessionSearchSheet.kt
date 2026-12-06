package app.hapi.companion.feature.chat.search

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.sessions.localizedRelativeAge
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.SessionContentMatch
import kotlinx.coroutines.delay

private const val FOCUS_DELAY_MS = 150L

/**
 * Suche in dieser Session (SOF-68, Web `SessionSearchPanel`): Treffer nach
 * Relevanz, mit Rolle, Alter und Ausschnitt; Tippen springt zur Nachricht.
 * Eingabe und Treffer hält der [controller], sie überleben das Schließen.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionSearchSheet(
    controller: SessionSearchController,
    onSelect: (SessionContentMatch) -> Unit,
    onDismiss: () -> Unit,
) {
    val state by controller.state.collectAsState()
    val focus = remember { FocusRequester() }
    val maxListHeight = LocalConfiguration.current.screenHeightDp.dp * 0.6f
    LaunchedEffect(Unit) {
        // Der Verlauf kann sich seit der letzten Suche geändert haben.
        controller.refresh()
        // Das Sheet hängt erst nach dem ersten Frame im Fenster.
        delay(FOCUS_DELAY_MS)
        runCatching { focus.requestFocus() }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("session-search")) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.session_search_open),
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = onDismiss) {
                    Icon(painterResource(R.drawable.ic_sym_close), contentDescription = stringResource(R.string.session_search_close))
                }
            }
            OutlinedTextField(
                value = state.text,
                onValueChange = controller::onTextChange,
                modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("session-search-input"),
                singleLine = true,
                placeholder = { Text(stringResource(R.string.session_search_placeholder)) },
                leadingIcon = { Icon(painterResource(R.drawable.ic_sym_search), contentDescription = null) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = {
                    // Wie Enter im Web: den besten Treffer öffnen, aber keinen veralteten.
                    if (state.phase == SessionSearchState.Phase.Loaded &&
                        normalizeSessionSearchQuery(state.text) == state.query
                    ) {
                        state.matches.firstOrNull()?.let(onSelect)
                    }
                }),
            )
            searchStatus(state)?.let { status ->
                Text(
                    text = status,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.hapi.hint,
                    modifier = Modifier.padding(top = 6.dp, bottom = 2.dp).testTag("session-search-status"),
                )
            }
            LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = maxListHeight)) {
                itemsIndexed(state.matches, key = { index, match -> "${match.messageId}#$index" }) { _, match ->
                    SearchMatchRow(match, state.query, onClick = { onSelect(match) })
                }
            }
        }
    }
}

@Composable
private fun searchStatus(state: SessionSearchState): String? = when (state.phase) {
    SessionSearchState.Phase.Idle -> null
    SessionSearchState.Phase.TooShort -> stringResource(R.string.session_search_min_query)
    SessionSearchState.Phase.Loading -> stringResource(R.string.session_search_loading)
    SessionSearchState.Phase.Failed -> stringResource(R.string.session_search_error)
    SessionSearchState.Phase.Loaded -> when {
        state.matches.isEmpty() -> stringResource(
            if (state.incomplete) R.string.session_search_no_results_incomplete else R.string.session_search_no_results,
        )
        else -> {
            val count = if (state.capped) {
                stringResource(R.string.session_search_results_capped, state.matches.size, state.total)
            } else {
                stringResource(R.string.session_search_results, state.total)
            }
            if (state.incomplete) count + " " + stringResource(R.string.session_search_incomplete) else count
        }
    }
}

@Composable
private fun SearchMatchRow(match: SessionContentMatch, query: String, onClick: () -> Unit) {
    val isUser = match.role == "user"
    val highlight = MaterialTheme.colorScheme.tertiaryContainer
    val onHighlight = MaterialTheme.colorScheme.onTertiaryContainer
    val snippet = remember(match.snippet, query, highlight, onHighlight) {
        highlightedSnippet(match.snippet, query, SpanStyle(background = highlight, color = onHighlight))
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 8.dp)
            .testTag("session-search-result"),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = stringResource(if (isUser) R.string.session_search_role_user else R.string.session_search_role_assistant),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Medium,
                color = if (isUser) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
            )
            if (match.createdAt > 0) {
                Text(
                    text = localizedRelativeAge(match.createdAt),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.hapi.hint,
                )
            }
        }
        Text(
            text = snippet,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 2.dp),
        )
    }
}

private fun highlightedSnippet(snippet: String, query: String, style: SpanStyle): AnnotatedString =
    buildAnnotatedString {
        for (part in splitSnippetHighlights(snippet, query)) {
            if (part.match) withStyle(style) { append(part.text) } else append(part.text)
        }
    }
