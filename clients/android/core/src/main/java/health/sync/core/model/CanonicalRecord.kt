package health.sync.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * The wire contract, mirroring `packages/shared/src/types.ts`.
 *
 * Kept deliberately dumb: the client normalizes, it never interprets. If a
 * field changes on the TypeScript side, it changes here in the same commit.
 */
@Serializable
data class CanonicalRecord(
    @SerialName("metric_type") val metricType: String,
    val shape: String,
    @SerialName("value_a") val valueA: Double? = null,
    @SerialName("value_b") val valueB: Double? = null,
    val unit: String,
    @SerialName("start_at") val startAt: Long,
    @SerialName("end_at") val endAt: Long? = null,
    @SerialName("tz_offset_min") val tzOffsetMin: Int? = null,
    @SerialName("source_platform") val sourcePlatform: String = "health_connect",
    @SerialName("source_app") val sourceApp: String? = null,
    @SerialName("source_record_id") val sourceRecordId: String,
    val metadata: JsonObject? = null,
)

@Serializable
data class BatchIngestRequest(
    @SerialName("device_id") val deviceId: String,
    val records: List<CanonicalRecord>,
    val cursors: Map<String, String?> = emptyMap(),
)

@Serializable
data class BatchIngestResponse(
    val accepted: Int,
    val duplicates: Int,
    val rejected: Int,
    val rejects: List<RejectedRecord> = emptyList(),
    @SerialName("cursors_ack") val cursorsAck: Map<String, String?> = emptyMap(),
)

@Serializable
data class RejectedRecord(
    val index: Int,
    @SerialName("source_record_id") val sourceRecordId: String? = null,
    val reason: String,
)

@Serializable
data class DeviceRegisterRequest(
    val platform: String = "android",
    val model: String? = null,
    @SerialName("app_version") val appVersion: String? = null,
    @SerialName("device_id") val deviceId: String? = null,
)

@Serializable
data class DeviceRegisterResponse(
    @SerialName("device_id") val deviceId: String,
    @SerialName("sync_cursors") val syncCursors: Map<String, String?> = emptyMap(),
)

/** Canonical metric identifiers. Mirrors METRIC_TYPES in the shared package. */
object MetricTypes {
    const val BLOOD_GLUCOSE = "blood_glucose"
    const val BLOOD_PRESSURE = "blood_pressure"
    const val HEART_RATE = "heart_rate"
    const val BODY_FAT = "body_fat"
    const val BMR = "bmr"
    const val BODY_TEMPERATURE = "body_temperature"
    const val BASAL_BODY_TEMP = "basal_body_temp"
    const val ACTIVE_CALORIES = "active_calories"
    const val STEPS = "steps"
    const val SPO2 = "spo2"
    const val SLEEP = "sleep"
    const val WEIGHT = "weight"
}

object Shapes {
    const val SCALAR_INSTANT = "scalar_instant"
    const val SCALAR_INTERVAL = "scalar_interval"
    const val COMPOUND_INSTANT = "compound_instant"
    const val SESSION = "session"
}
