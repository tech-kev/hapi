package app.hapi.companion.feature.pairing

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.foundation.text.KeyboardOptions
import app.hapi.companion.R

/**
 * Sign-in screen: hub URL, username and password of the hub's admin account.
 * The password is sent once and never stored; the app keeps only the refresh
 * token (encrypted, Android Keystore). [notice] explains why the user landed
 * here (signed out elsewhere, password changed, …).
 */
@Composable
fun PairingScreen(
    state: PairingUiState,
    notice: String?,
    initialHubUrl: String,
    initialUsername: String,
    onDismissNotice: () -> Unit,
    onSignIn: (hubUrl: String, username: String, password: String, totpCode: String?) -> Unit,
    onDismissError: () -> Unit,
    onSignInWithPasskey: (hubUrl: String, username: String) -> Unit = { _, _ -> },
    onCancelTotp: () -> Unit = {},
) {
    var hubUrl by rememberSaveable { mutableStateOf(initialHubUrl) }
    var username by rememberSaveable { mutableStateOf(initialUsername) }
    // Not saveable on purpose: the password never outlives the screen. It is
    // kept in memory for the code step, which sends the login again.
    var password by remember { mutableStateOf("") }
    var totpCode by remember { mutableStateOf("") }
    val validating = state is PairingUiState.Validating
    val totpStep = state as? PairingUiState.TotpRequired

    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            if (notice != null) {
                NoticeCard(text = notice, onDismiss = onDismissNotice)
                Spacer(modifier = Modifier.height(16.dp))
            }

            Text(
                text = stringResource(R.string.pairing_title),
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = stringResource(R.string.login_intro),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(24.dp))

            if (totpStep == null) {
            OutlinedTextField(
                value = hubUrl,
                onValueChange = { hubUrl = it },
                label = { Text(stringResource(R.string.pairing_hub_url_label)) },
                placeholder = { Text(stringResource(R.string.pairing_hub_url_placeholder)) },
                singleLine = true,
                enabled = !validating,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Uri,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(modifier = Modifier.height(12.dp))
            OutlinedTextField(
                value = username,
                onValueChange = { username = it },
                label = { Text(stringResource(R.string.login_username_label)) },
                singleLine = true,
                enabled = !validating,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Ascii,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(modifier = Modifier.height(12.dp))
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text(stringResource(R.string.login_password_label)) },
                singleLine = true,
                enabled = !validating,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Password,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            } else {
                Text(
                    text = stringResource(R.string.login_totp_prompt),
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(modifier = Modifier.height(12.dp))
                OutlinedTextField(
                    value = totpCode,
                    onValueChange = { totpCode = it },
                    label = { Text(stringResource(R.string.login_totp_label)) },
                    singleLine = true,
                    isError = totpStep.invalidCode,
                    supportingText = {
                        Text(
                            stringResource(
                                if (totpStep.invalidCode) R.string.login_totp_invalid else R.string.login_totp_recovery_hint,
                            ),
                        )
                    },
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        keyboardType = KeyboardType.Ascii,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Spacer(modifier = Modifier.height(24.dp))

            PairingStatus(state = state, onDismissError = onDismissError)

            Button(
                onClick = { onSignIn(hubUrl, username, password, totpCode.takeIf { totpStep != null }) },
                enabled = !validating && hubUrl.isNotBlank() && username.isNotBlank() && password.isNotEmpty() &&
                    (totpStep == null || totpCode.isNotBlank()),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(stringResource(R.string.login_sign_in_button))
            }
            Spacer(modifier = Modifier.height(8.dp))
            if (totpStep != null) {
                OutlinedButton(
                    onClick = {
                        totpCode = ""
                        password = ""
                        onCancelTotp()
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(stringResource(R.string.login_totp_back))
                }
            } else {
                OutlinedButton(
                    onClick = { onSignInWithPasskey(hubUrl, username) },
                    enabled = !validating && hubUrl.isNotBlank(),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(stringResource(R.string.login_passkey_button))
                }
            }
        }
    }
}

/** Shared "validating…" / error block of the sign-in screen. */
@Composable
internal fun PairingStatus(
    state: PairingUiState,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    when (state) {
        is PairingUiState.Validating -> {
            Row(
                modifier = modifier
                    .fillMaxWidth()
                    .padding(bottom = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(
                    text = stringResource(R.string.pairing_validating),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(start = 12.dp),
                )
            }
        }
        is PairingUiState.Error -> {
            Card(
                modifier = modifier
                    .fillMaxWidth()
                    .padding(bottom = 16.dp),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(text = pairingErrorText(state.error), style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = onDismissError, modifier = Modifier.align(Alignment.End)) {
                        Text(stringResource(R.string.pairing_error_dismiss))
                    }
                }
            }
        }
        else -> Unit
    }
}

@Composable
private fun NoticeCard(text: String, onDismiss: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.tertiaryContainer,
            contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
        ),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(text = text, style = MaterialTheme.typography.bodyMedium)
            TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.End)) {
                Text(stringResource(R.string.pairing_notice_dismiss))
            }
        }
    }
}

/** Localize a [PairingError] (B-M5a). */
@Composable
internal fun pairingErrorText(error: PairingError): String = when (error) {
    PairingError.InvalidUrl -> stringResource(R.string.pairing_error_invalid_url)
    PairingError.MissingCredentials -> stringResource(R.string.login_error_missing_credentials)
    PairingError.InvalidCredentials -> stringResource(R.string.login_error_invalid_credentials)
    PairingError.SetupRequired -> stringResource(R.string.login_error_setup_required)
    PairingError.RateLimited -> stringResource(R.string.login_error_rate_limited)
    PairingError.PasskeyUnavailable -> stringResource(R.string.login_passkey_unavailable)
    PairingError.NoPasskey -> stringResource(R.string.login_passkey_none)
    is PairingError.PasskeyFailed -> stringResource(R.string.login_passkey_failed)
    is PairingError.Unreachable -> stringResource(R.string.pairing_error_unreachable, error.hubUrl)
    is PairingError.NotAHub -> stringResource(R.string.pairing_error_not_a_hub, error.hubUrl)
    is PairingError.ProtocolMismatch -> stringResource(
        if (error.hubVersion > error.supportedVersion) {
            R.string.pairing_error_protocol_update_app
        } else {
            R.string.pairing_error_protocol_update_hub
        },
        error.hubVersion,
        error.supportedVersion,
    )
    is PairingError.AuthFailed -> stringResource(R.string.pairing_error_auth_failed, error.httpStatus)
}
