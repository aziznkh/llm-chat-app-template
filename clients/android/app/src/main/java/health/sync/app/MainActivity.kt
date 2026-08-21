package health.sync.app

import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.viewmodel.compose.viewModel
import health.sync.core.health.HealthConnectReader

/**
 * Phase 1 UI: one button, one status line (spec §10).
 *
 * The status text never says a bare "no data found" — it names both
 * possibilities, missing data and missing permission. On Android the two are
 * distinguishable, but keeping the wording honest here means the iOS port,
 * where they are not, does not have to invent different copy later (spec §3.2).
 */
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    SyncScreen()
                }
            }
        }
    }
}

@Composable
private fun SyncScreen(viewModel: SyncViewModel = viewModel()) {
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current
    val reader = remember(context) { HealthConnectReader(context) }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = PermissionController.createRequestPermissionResultContract(),
    ) { granted -> viewModel.onPermissionsResult(granted, reader.requiredPermissions) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(text = "Health Sync", style = MaterialTheme.typography.headlineMedium)
        Text(text = state.status, style = MaterialTheme.typography.bodyMedium)

        Button(
            onClick = { permissionLauncher.launch(reader.requiredPermissions) },
            enabled = !state.busy,
        ) {
            Text("Grant Health Connect access")
        }

        Button(onClick = { viewModel.syncNow(Build.MODEL) }, enabled = !state.busy) {
            Text(if (state.busy) "Syncing…" else "Sync now")
        }

        state.lastRun?.let { summary ->
            Text(text = summary, style = MaterialTheme.typography.bodySmall)
        }
    }
}
