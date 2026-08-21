package health.sync.core.health

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BloodGlucoseRecord
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import health.sync.core.model.CanonicalRecord
import health.sync.core.model.MetricTypes
import java.time.Instant
import kotlin.reflect.KClass

/**
 * Reads Health Connect and hands back canonical records (spec §3.1).
 *
 * Reading Health Connect rather than the Samsung SDK is what makes one
 * integration cover Samsung Health, Fitbit, Garmin and the rest: they all
 * write here.
 */
class HealthConnectReader(private val context: Context) {

    sealed interface Availability {
        data object Available : Availability
        data object NeedsUpdate : Availability
        data object Unsupported : Availability
    }

    /** Canonical metric type -> the Health Connect record class behind it. */
    private val recordClasses: Map<String, KClass<out Record>> = mapOf(
        MetricTypes.BLOOD_GLUCOSE to BloodGlucoseRecord::class,
        MetricTypes.BLOOD_PRESSURE to BloodPressureRecord::class,
        MetricTypes.HEART_RATE to HeartRateRecord::class,
        MetricTypes.STEPS to StepsRecord::class,
        MetricTypes.WEIGHT to WeightRecord::class,
    )

    val requiredPermissions: Set<String> =
        recordClasses.values.map { HealthPermission.getReadPermission(it) }.toSet()

    fun availability(): Availability = when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> Availability.Available
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> Availability.NeedsUpdate
        else -> Availability.Unsupported
    }

    private fun client(): HealthConnectClient = HealthConnectClient.getOrCreate(context)

    /**
     * Permissions can be revoked at any time and Health Connect does not tell
     * the app when that happens, so this is re-checked on every sync run
     * rather than cached (spec §13).
     */
    suspend fun grantedPermissions(): Set<String> =
        client().permissionController.getGrantedPermissions()

    /**
     * Read everything recorded after [since] for one metric type.
     *
     * Health Connect has no anchor equivalent to HealthKit's, so the cursor is
     * a plain timestamp; the server deduplicates on `source_record_id`, which
     * makes an overlapping re-read harmless.
     */
    suspend fun read(metricType: String, since: Instant, until: Instant = Instant.now()): List<CanonicalRecord> {
        val recordClass = recordClasses[metricType] ?: return emptyList()
        if (!grantedPermissions().contains(HealthPermission.getReadPermission(recordClass))) {
            return emptyList()
        }

        val response = client().readRecords(
            ReadRecordsRequest(
                recordType = recordClass,
                timeRangeFilter = TimeRangeFilter.between(since, until),
            ),
        )

        return response.records.flatMap { record ->
            when (record) {
                is HeartRateRecord -> CanonicalMapper.mapHeartRate(record)
                else -> listOfNotNull(CanonicalMapper.map(record))
            }
        }
    }

    val supportedMetricTypes: Set<String> get() = recordClasses.keys
}
