package health.sync.core.sync

import health.sync.core.health.HealthConnectReader
import health.sync.core.model.BatchIngestRequest
import health.sync.core.model.DeviceRegisterRequest
import health.sync.core.net.IngestClient
import health.sync.core.net.inUploadBatches
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.Instant

/**
 * One sync run: read what is new, upload it, advance the cursors (spec §3.1).
 *
 * Phase 1 is deliberately direct — read, upload, done. The Room-backed outbox
 * and the WorkManager schedule are phase 2; this is the code they will wrap,
 * not code they will replace.
 */
class SyncCoordinator(
    private val reader: HealthConnectReader,
    private val client: IngestClient,
    private val cursors: CursorStore,
    private val appVersion: String,
    private val deviceModel: String,
) {

    data class Outcome(
        val accepted: Int = 0,
        val duplicates: Int = 0,
        val rejected: Int = 0,
        val readCount: Int = 0,
        val missingPermissions: Set<String> = emptySet(),
        val error: String? = null,
    )

    /** How far back a first-ever sync reaches. */
    private val initialWindow = java.time.Duration.ofDays(30)

    suspend fun runOnce(): Outcome = withContext(Dispatchers.IO) {
        if (reader.availability() != HealthConnectReader.Availability.Available) {
            return@withContext Outcome(error = "Health Connect is not available on this device")
        }

        val granted = reader.grantedPermissions()
        val missing = reader.requiredPermissions - granted

        val deviceId = ensureDevice() ?: return@withContext Outcome(error = "Device registration failed")

        var accepted = 0
        var duplicates = 0
        var rejected = 0
        var readCount = 0

        for (metricType in reader.supportedMetricTypes) {
            val since = cursors.cursor(metricType)?.toLongOrNull()
                ?.let(Instant::ofEpochMilli)
                ?: Instant.now().minus(initialWindow)

            val records = reader.read(metricType, since)
            readCount += records.size
            if (records.isEmpty()) continue

            // The cursor is the newest record actually read, not "now": a
            // record written to Health Connect while the upload was in flight
            // must still be picked up next run.
            val newest = records.maxOf { it.startAt }

            for (batch in records.inUploadBatches()) {
                when (val result = client.uploadBatch(
                    BatchIngestRequest(
                        deviceId = deviceId,
                        records = batch,
                        cursors = mapOf(metricType to newest.toString()),
                    ),
                )) {
                    is IngestClient.Result.Success -> {
                        accepted += result.value.accepted
                        duplicates += result.value.duplicates
                        rejected += result.value.rejected
                        cursors.setCursors(result.value.cursorsAck)
                    }
                    // Anything else leaves the cursor where it is, so the next
                    // run reads the same window again. The server deduplicates.
                    is IngestClient.Result.Rejected ->
                        return@withContext Outcome(
                            accepted, duplicates, rejected, readCount, missing,
                            error = "Server rejected the batch (${result.status})",
                        )
                    is IngestClient.Result.Retryable ->
                        return@withContext Outcome(
                            accepted, duplicates, rejected, readCount, missing,
                            error = "Upload deferred (${result.status}); records stay queued",
                        )
                    is IngestClient.Result.Offline ->
                        return@withContext Outcome(
                            accepted, duplicates, rejected, readCount, missing,
                            error = "Offline; records stay queued",
                        )
                }
            }
        }

        Outcome(accepted, duplicates, rejected, readCount, missing)
    }

    private suspend fun ensureDevice(): String? {
        cursors.deviceId()?.let { return it }

        val result = client.registerDevice(
            DeviceRegisterRequest(model = deviceModel, appVersion = appVersion),
        )
        return when (result) {
            is IngestClient.Result.Success -> {
                cursors.setDeviceId(result.value.deviceId)
                cursors.setCursors(result.value.syncCursors)
                result.value.deviceId
            }
            else -> null
        }
    }
}
