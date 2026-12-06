package app.hapi.companion.feature.chat.quotes

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.hapi

/** Zitat als einzeilige Vorschau (Web: Leerraum zusammengezogen). */
internal fun quoteChipLabel(text: String): String = text.replace(Regex("\\s+"), " ").trim()

/**
 * Zitate als nummerierte Chips über dem Eingabefeld (SOF-66, Web
 * `QuoteChips`). Tippen springt zur Quelle, × entfernt das Zitat.
 */
@Composable
fun QuoteChipsBar(
    quotes: List<ChatQuote>,
    onJump: (ChatQuote) -> Unit,
    onRemove: (ChatQuote) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (quotes.isEmpty()) return
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .testTag("quote-chips"),
    ) {
        quotes.forEachIndexed { index, quote -> QuoteChip(index + 1, quote, onJump, onRemove) }
    }
}

@Composable
private fun QuoteChip(
    number: Int,
    quote: ChatQuote,
    onJump: (ChatQuote) -> Unit,
    onRemove: (ChatQuote) -> Unit,
) {
    val accent = MaterialTheme.colorScheme.primary
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .height(32.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .testTag("quote-chip"),
    ) {
        Box(Modifier.width(2.dp).height(32.dp).background(accent))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .clickable(role = Role.Button, onClickLabel = stringResource(R.string.quote_jump_to_source)) { onJump(quote) }
                .padding(start = 8.dp, end = 2.dp, top = 6.dp, bottom = 6.dp)
                .testTag("quote-chip-jump"),
        ) {
            Text(
                text = number.toString(),
                style = MaterialTheme.typography.labelSmall,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Bold,
                color = accent,
            )
            Text(
                text = quoteChipLabel(quote.text),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 180.dp),
            )
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(32.dp)
                .clickable(role = Role.Button) { onRemove(quote) }
                .testTag("quote-chip-remove"),
        ) {
            Icon(
                painterResource(R.drawable.ic_sym_close),
                contentDescription = stringResource(R.string.quote_remove),
                tint = MaterialTheme.hapi.hint,
                modifier = Modifier.size(14.dp),
            )
        }
    }
}
