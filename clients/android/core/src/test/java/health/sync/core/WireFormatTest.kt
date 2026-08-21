package health.sync.core

import health.sync.core.model.BatchIngestRequest
import health.sync.core.model.CanonicalRecord
import health.sync.core.model.MetricTypes
import health.sync.core.model.Shapes
import health.sync.core.net.inUploadBatches
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The wire format is the contract with `packages/shared` (spec §8). These
 * assertions fail loudly if a field is renamed on one side only.
 */
class WireFormatTest {

    private val json = Json { encodeDefaults = true }

    private fun glucose() = CanonicalRecord(
        metricType = MetricTypes.BLOOD_GLUCOSE,
        shape = Shapes.SCALAR_INSTANT,
        valueA = 5.4,
        unit = "mmol/L",
        startAt = 1_755_772_800_000,
        tzOffsetMin = 180,
        sourceApp = "com.sec.android.app.shealth",
        sourceRecordId = "a3f2",
    )

    @Test
    fun `record serializes with the snake_case field names the API expects`() {
        val encoded = json.encodeToString(CanonicalRecord.serializer(), glucose())

        assertTrue(encoded.contains("\"metric_type\":\"blood_glucose\""))
        assertTrue(encoded.contains("\"value_a\":5.4"))
        assertTrue(encoded.contains("\"start_at\":1755772800000"))
        assertTrue(encoded.contains("\"tz_offset_min\":180"))
        assertTrue(encoded.contains("\"source_record_id\":\"a3f2\""))
        assertTrue(encoded.contains("\"source_platform\":\"health_connect\""))
    }

    @Test
    fun `batch request carries the device id and cursors`() {
        val encoded = json.encodeToString(
            BatchIngestRequest.serializer(),
            BatchIngestRequest(
                deviceId = "dev_01J000000000000000000000",
                records = listOf(glucose()),
                cursors = mapOf(MetricTypes.BLOOD_GLUCOSE to "1755772800000"),
            ),
        )

        assertTrue(encoded.contains("\"device_id\":\"dev_01J000000000000000000000\""))
        assertTrue(encoded.contains("\"cursors\":{\"blood_glucose\":\"1755772800000\"}"))
    }

    @Test
    fun `reads are chunked to the documented batch cap`() {
        val records = List(1_100) { index -> glucose().copy(sourceRecordId = "record-$index") }

        val batches = records.inUploadBatches()

        assertEquals(3, batches.size)
        assertEquals(500, batches[0].size)
        assertEquals(500, batches[1].size)
        assertEquals(100, batches[2].size)
    }
}
