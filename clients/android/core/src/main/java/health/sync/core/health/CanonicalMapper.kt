package health.sync.core.health

import androidx.health.connect.client.records.BloodGlucoseRecord
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import health.sync.core.model.CanonicalRecord
import health.sync.core.model.MetricTypes
import health.sync.core.model.Shapes
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.ZoneOffset

/**
 * Health Connect record -> canonical record (spec §4.3).
 *
 * The client owns this mapping; the server never sees a platform-native type
 * name. Conversion to the canonical unit happens here too, with the original
 * unit preserved in metadata so nothing is lost.
 *
 * Records this build does not understand return null rather than a guess — a
 * silently mis-mapped clinical value is worse than a missing one.
 */
object CanonicalMapper {

    fun map(record: Record): CanonicalRecord? = when (record) {
        is BloodGlucoseRecord -> record.toCanonical()
        is BloodPressureRecord -> record.toCanonical()
        is HeartRateRecord -> null // Sampled: expand via samples(), see below.
        is StepsRecord -> record.toCanonical()
        is WeightRecord -> record.toCanonical()
        is BodyFatRecord -> record.toCanonical()
        is OxygenSaturationRecord -> record.toCanonical()
        is BodyTemperatureRecord -> record.toCanonical()
        else -> null
    }

    /**
     * A HeartRateRecord holds many samples; each becomes its own canonical
     * record so the server never has to unpack a platform-shaped payload.
     */
    fun mapHeartRate(record: HeartRateRecord): List<CanonicalRecord> =
        record.samples.map { sample ->
            CanonicalRecord(
                metricType = MetricTypes.HEART_RATE,
                shape = Shapes.SCALAR_INSTANT,
                valueA = sample.beatsPerMinute.toDouble(),
                unit = "bpm",
                startAt = sample.time.toEpochMilli(),
                tzOffsetMin = record.startZoneOffset.offsetMinutes(),
                sourceApp = record.metadata.dataOrigin.packageName,
                // Samples share the record id, so qualify with the sample time
                // to keep the dedup key unique per stored row.
                sourceRecordId = "${record.metadata.id}:${sample.time.toEpochMilli()}",
            )
        }

    private fun BloodGlucoseRecord.toCanonical(): CanonicalRecord {
        // Health Connect exposes millimolesPerLiter directly; the mg/dL form is
        // recorded so a clinician can see what the meter actually showed.
        val mmolPerL = level.inMillimolesPerLiter
        return CanonicalRecord(
            metricType = MetricTypes.BLOOD_GLUCOSE,
            shape = Shapes.SCALAR_INSTANT,
            valueA = mmolPerL,
            unit = "mmol/L",
            startAt = time.toEpochMilli(),
            tzOffsetMin = zoneOffset.offsetMinutes(),
            sourceApp = metadata.dataOrigin.packageName,
            sourceRecordId = metadata.id,
            metadata = JsonObject(
                buildMap {
                    put("mg_per_dl", JsonPrimitive(level.inMilligramsPerDeciliter))
                    if (relationToMeal != 0) put("meal_relation", JsonPrimitive(mealRelationName(relationToMeal)))
                    if (specimenSource != 0) put("specimen_source", JsonPrimitive(specimenSource))
                },
            ),
        )
    }

    private fun BloodPressureRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.BLOOD_PRESSURE,
        shape = Shapes.COMPOUND_INSTANT,
        valueA = systolic.inMillimetersOfMercury,
        valueB = diastolic.inMillimetersOfMercury,
        unit = "mmHg",
        startAt = time.toEpochMilli(),
        tzOffsetMin = zoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun StepsRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.STEPS,
        shape = Shapes.SCALAR_INTERVAL,
        valueA = count.toDouble(),
        unit = "count",
        startAt = startTime.toEpochMilli(),
        endAt = endTime.toEpochMilli(),
        tzOffsetMin = startZoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun WeightRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.WEIGHT,
        shape = Shapes.SCALAR_INSTANT,
        valueA = weight.inKilograms,
        unit = "kg",
        startAt = time.toEpochMilli(),
        tzOffsetMin = zoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun BodyFatRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.BODY_FAT,
        shape = Shapes.SCALAR_INSTANT,
        valueA = percentage.value,
        unit = "%",
        startAt = time.toEpochMilli(),
        tzOffsetMin = zoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun OxygenSaturationRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.SPO2,
        shape = Shapes.SCALAR_INSTANT,
        valueA = percentage.value,
        unit = "%",
        startAt = time.toEpochMilli(),
        tzOffsetMin = zoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun BodyTemperatureRecord.toCanonical() = CanonicalRecord(
        metricType = MetricTypes.BODY_TEMPERATURE,
        shape = Shapes.SCALAR_INSTANT,
        valueA = temperature.inCelsius,
        unit = "degC",
        startAt = time.toEpochMilli(),
        tzOffsetMin = zoneOffset.offsetMinutes(),
        sourceApp = metadata.dataOrigin.packageName,
        sourceRecordId = metadata.id,
    )

    private fun mealRelationName(relation: Int): String = when (relation) {
        BloodGlucoseRecord.RELATION_TO_MEAL_GENERAL -> "general"
        BloodGlucoseRecord.RELATION_TO_MEAL_FASTING -> "fasting"
        BloodGlucoseRecord.RELATION_TO_MEAL_BEFORE_MEAL -> "before_meal"
        BloodGlucoseRecord.RELATION_TO_MEAL_AFTER_MEAL -> "after_meal"
        else -> "unknown"
    }
}

/** Health Connect offsets are optional; a missing one means "device local". */
internal fun ZoneOffset?.offsetMinutes(): Int? = this?.totalSeconds?.div(60)
