package health.sync.app

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import health.sync.core.health.HealthConnectReader
import health.sync.core.net.IngestClient
import health.sync.core.sync.CursorStore
import health.sync.core.sync.SyncCoordinator
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class SyncViewModel(application: Application) : AndroidViewModel(application) {

    data class UiState(
        val busy: Boolean = false,
        val status: String = "Not synced yet.",
        val lastRun: String? = null,
    )

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private val reader = HealthConnectReader(application)
    private val cursors = CursorStore(application)
    private val client = IngestClient(
        baseUrl = BuildConfig.INGEST_BASE_URL,
        tokenProvider = { BuildConfig.STATIC_TOKEN },
    )

    fun onPermissionsResult(granted: Set<String>, required: Set<String>) {
        val missing = required - granted
        _state.value = _state.value.copy(
            status = if (missing.isEmpty()) {
                "All permissions granted."
            } else {
                "${missing.size} of ${required.size} permissions not granted; those metrics will be empty."
            },
        )
    }

    fun syncNow(deviceModel: String) {
        if (_state.value.busy) return
        _state.value = _state.value.copy(busy = true, status = "Reading Health Connect…")

        viewModelScope.launch {
            val coordinator = SyncCoordinator(
                reader = reader,
                client = client,
                cursors = cursors,
                appVersion = BuildConfig.VERSION_NAME,
                deviceModel = deviceModel,
            )
            val outcome = coordinator.runOnce()

            _state.value = UiState(
                busy = false,
                status = outcome.error ?: describe(outcome),
                lastRun = "read ${outcome.readCount} · accepted ${outcome.accepted} · " +
                    "duplicates ${outcome.duplicates} · rejected ${outcome.rejected}",
            )
        }
    }

    private fun describe(outcome: SyncCoordinator.Outcome): String = when {
        outcome.readCount > 0 -> "Synced."
        outcome.missingPermissions.isNotEmpty() ->
            "Nothing to sync. ${outcome.missingPermissions.size} permissions are not granted, " +
                "so this may be missing data rather than no data."
        else -> "Nothing new to sync. Either there are no recent readings, or access to them was not granted."
    }
}
