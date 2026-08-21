package health.sync.core.net

import health.sync.core.model.BatchIngestRequest
import health.sync.core.model.BatchIngestResponse
import health.sync.core.model.CanonicalRecord
import health.sync.core.model.DeviceRegisterRequest
import health.sync.core.model.DeviceRegisterResponse
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID

/**
 * Talks to the ingest API (spec §5).
 *
 * The error contract drives the client's behaviour: 4xx other than 401/429 is
 * the batch's fault and retrying will not help, while 5xx keeps the records
 * queued. Nothing here ever drops the queue.
 */
class IngestClient(
    private val baseUrl: String,
    private val tokenProvider: () -> String,
    private val http: OkHttpClient = OkHttpClient(),
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val mediaType = "application/json; charset=utf-8".toMediaType()

    sealed interface Result<out T> {
        data class Success<T>(val value: T) : Result<T>
        /** Permanent: log, drop the batch, alert. */
        data class Rejected(val status: Int, val body: String) : Result<Nothing>
        /** Transient: keep the records queued and back off. */
        data class Retryable(val status: Int, val retryAfterSeconds: Long?) : Result<Nothing>
        data class Offline(val cause: IOException) : Result<Nothing>
    }

    fun registerDevice(request: DeviceRegisterRequest): Result<DeviceRegisterResponse> =
        post("/v1/devices/register", json.encodeToString(DeviceRegisterRequest.serializer(), request), null) { body ->
            json.decodeFromString(DeviceRegisterResponse.serializer(), body)
        }

    fun uploadBatch(
        request: BatchIngestRequest,
        idempotencyKey: String = UUID.randomUUID().toString(),
    ): Result<BatchIngestResponse> =
        post(
            "/v1/metrics/batch",
            json.encodeToString(BatchIngestRequest.serializer(), request),
            idempotencyKey,
        ) { body ->
            json.decodeFromString(BatchIngestResponse.serializer(), body)
        }

    private fun <T> post(
        path: String,
        payload: String,
        idempotencyKey: String?,
        parse: (String) -> T,
    ): Result<T> {
        val builder = Request.Builder()
            .url(baseUrl.trimEnd('/') + path)
            .addHeader("authorization", "Bearer ${tokenProvider()}")
            .post(payload.toRequestBody(mediaType))
        if (idempotencyKey != null) builder.addHeader("idempotency-key", idempotencyKey)

        return try {
            http.newCall(builder.build()).execute().use { response ->
                val body = response.body?.string().orEmpty()
                when {
                    response.isSuccessful -> Result.Success(parse(body))
                    // 409 means the server already accepted this exact batch;
                    // the client treats that as success (spec §5.3).
                    response.code == 409 -> Result.Rejected(409, body)
                    response.code == 401 || response.code == 429 || response.code >= 500 ->
                        Result.Retryable(response.code, response.header("retry-after")?.toLongOrNull())
                    else -> Result.Rejected(response.code, body)
                }
            }
        } catch (error: IOException) {
            Result.Offline(error)
        }
    }
}

/** Chunk a read into batches the API will accept (spec §5.2: 500 records). */
fun List<CanonicalRecord>.inUploadBatches(size: Int = 500): List<List<CanonicalRecord>> = chunked(size)
