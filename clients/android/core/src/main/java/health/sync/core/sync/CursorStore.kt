package health.sync.core.sync

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first

private val Context.syncDataStore by preferencesDataStore(name = "health_sync")

/**
 * Persisted sync cursors and device id (spec §3.1).
 *
 * A cursor is only advanced after the server acknowledges the batch that
 * covers it; advancing on send would silently lose records whenever an upload
 * failed after leaving the device.
 */
class CursorStore(private val context: Context) {

    suspend fun deviceId(): String? =
        context.syncDataStore.data.first()[DEVICE_ID_KEY]

    suspend fun setDeviceId(deviceId: String) {
        context.syncDataStore.edit { it[DEVICE_ID_KEY] = deviceId }
    }

    suspend fun cursor(metricType: String): String? =
        context.syncDataStore.data.first()[cursorKey(metricType)]

    suspend fun setCursor(metricType: String, cursor: String) {
        context.syncDataStore.edit { it[cursorKey(metricType)] = cursor }
    }

    suspend fun setCursors(cursors: Map<String, String?>) {
        context.syncDataStore.edit { preferences ->
            cursors.forEach { (metricType, cursor) ->
                if (cursor != null) preferences[cursorKey(metricType)] = cursor
            }
        }
    }

    private fun cursorKey(metricType: String) = stringPreferencesKey("cursor_$metricType")

    private companion object {
        val DEVICE_ID_KEY = stringPreferencesKey("device_id")
    }
}
