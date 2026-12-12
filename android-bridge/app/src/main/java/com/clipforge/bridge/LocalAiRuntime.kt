package com.clipforge.bridge

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import com.tensai.llamakt.ChatMessage
import com.tensai.llamakt.LlamaEngine
import com.tensai.llamakt.SamplingParams
import com.tensai.llamakt.TokenCallback
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * On-device Qwen runtime. Model weights live in app-private internal storage.
 * Download/load run off the HTTP request thread; inference is serialized.
 */
class LocalAiRuntime(context: Context) {
    private val appContext = context.applicationContext
    private val worker = Executors.newSingleThreadExecutor()
    private val lock = Any()
    private val modelDir = File(appContext.filesDir, "models").apply { mkdirs() }
    private val modelFile = File(modelDir, MODEL_FILENAME)
    private val modelPreferences = appContext.getSharedPreferences("model_selection", Context.MODE_PRIVATE)

    @Volatile private var downloadState = if (modelFile.length() > MIN_MODEL_BYTES) "downloaded" else "not_downloaded"
    @Volatile private var downloadBytes = modelFile.length()
    @Volatile private var downloadTotal = modelFile.length()
    @Volatile private var loadState = "not_loaded"
    @Volatile private var lastError: String? = null
    @Volatile private var engine: LlamaEngine? = null
    @Volatile private var loadedModelUri: String? = null
    @Volatile private var loadedBackendMode: String? = null
    private val backendPreferences = appContext.getSharedPreferences("runtime_preferences", Context.MODE_PRIVATE)

    @Volatile private var inferenceState = "idle"
    @Volatile private var inferenceTokenCount = 0
    @Volatile private var inferenceDurationMs = 0L
    @Volatile private var inferencePromptChars = 0
    @Volatile private var lastInferenceError: String? = null
    @Volatile private var inferenceStartedAtMs = 0L
    @Volatile private var inferenceRequestId: String? = null
    @Volatile private var inferenceResult: JSONObject? = null
    @Volatile private var lastPerfReport: JSONObject? = null
    private val inferenceExecutor = Executors.newSingleThreadExecutor()
    private val inferenceJobLock = Any()

    fun startDownload(): JSONObject {
        synchronized(lock) {
            if (downloadState == "downloading") return status()
            if (modelFile.length() > MIN_MODEL_BYTES) {
                downloadState = "downloaded"
                downloadBytes = modelFile.length()
                downloadTotal = modelFile.length()
                return status()
            }
            downloadState = "downloading"
            downloadBytes = 0L
            downloadTotal = 0L
            lastError = null
            worker.execute {
                val partial = File(modelDir, "$MODEL_FILENAME.part")
                var connection: HttpURLConnection? = null
                try {
                    connection = (URL(MODEL_URL).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 20000
                        readTimeout = 60000
                        instanceFollowRedirects = true
                        setRequestProperty("User-Agent", "ClipForge-AI-Bridge/0.2")
                    }
                    connection.connect()
                    if (connection.responseCode !in 200..299) {
                        error("Model server returned HTTP ${connection.responseCode}")
                    }
                    downloadTotal = connection.contentLengthLong
                    connection.inputStream.use { input ->
                        FileOutputStream(partial).use { output ->
                            val buffer = ByteArray(128 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                                downloadBytes += count
                            }
                            output.fd.sync()
                        }
                    }
                    if (partial.length() < MIN_MODEL_BYTES ||
                        (downloadTotal > 0 && partial.length() != downloadTotal)
                    ) {
                        error("Unduhan model tidak lengkap")
                    }
                    if (modelFile.exists()) modelFile.delete()
                    check(partial.renameTo(modelFile)) { "Gagal menyimpan model ke penyimpanan internal" }
                    downloadBytes = modelFile.length()
                    downloadTotal = modelFile.length()
                    downloadState = "downloaded"
                } catch (error: Exception) {
                    partial.delete()
                    lastError = error.message ?: "Download model gagal"
                    downloadState = "failed"
                } finally {
                    connection?.disconnect()
                }
            }
            return status()
        }
    }

    fun startLoad(): JSONObject {
        synchronized(lock) {
            if (loadState == "loading") return status()
            val selectedUriString = modelPreferences.getString("selected_model_uri", null)
            val backendMode = backendPreferences.getString("compute_backend", "vulkan") ?: "vulkan"
            if (engine != null && loadState == "ready" && loadedModelUri == selectedUriString && loadedBackendMode == backendMode) return status()
            val selectedUri = selectedUriString?.let(Uri::parse)
            if (selectedUri == null && (!modelFile.exists() || modelFile.length() < MIN_MODEL_BYTES)) {
                lastError = "Pilih file GGUF atau unduh model terlebih dahulu"
                loadState = "failed"
                return status()
            }
            loadState = "loading"
            lastError = null
            worker.execute {
                var candidate: LlamaEngine? = null
                try {
                    // SAF grants durable read access to the user's original GGUF. llama.cpp
                    // accepts a filesystem path, so stage a temporary copy in cacheDir.
                    // The original file is never moved, renamed, or deleted.
                    val loadFile = if (selectedUri != null) {
                        val staged = File(appContext.cacheDir, "selected-model.gguf")
                        staged.parentFile?.mkdirs()
                        appContext.contentResolver.openInputStream(selectedUri)?.use { input ->
                            staged.outputStream().buffered().use { output -> input.copyTo(output) }
                        } ?: error("Tidak bisa membaca file model yang dipilih")
                        check(staged.length() >= MIN_MODEL_BYTES) { "File terlalu kecil atau bukan model GGUF yang valid" }
                        staged
                    } else {
                        modelFile
                    }
                    candidate = LlamaEngine()
                    // S23 FE/Xclipse 920: try Vulkan offload first; CPU remains selectable.
                    // llama.cpp's common_params keeps mmap enabled by default, so GGUF
                    // weights are file-backed rather than eagerly copied into a full RAM buffer.
                    // Quantize both KV-cache sides to Q8_0 and cap batch sizes to reduce
                    // working memory; flash attention is required for quantized V cache.
                    // Vulkan is not guaranteed to be faster on every mobile GPU.
                    val bigCores = LlamaEngine.detectBigCoreCount()
                    Log.i(TAG, "Loading model; backendMode=$backendMode bigCores=$bigCores; system=${LlamaEngine.systemInfo()}")
                    try {
                        candidate.load(
                            path = loadFile.absolutePath,
                            nGpuLayers = if (backendMode == "vulkan") 99 else 0,
                            nCtx = 2048,
                            nThreads = 0,
                            kvCacheType = "q8_0",
                            flashAttn = "on",
                            nBatch = 256,
                            nUbatch = 128
                        )
                    } catch (gpuError: Exception) {
                        if (backendMode != "vulkan") throw gpuError
                        Log.w(TAG, "Vulkan load failed; retrying on CPU", gpuError)
                        candidate.runCatching { free() }
                        candidate = LlamaEngine()
                        candidate.load(
                            path = loadFile.absolutePath,
                            nGpuLayers = 0,
                            nCtx = 2048,
                            nThreads = 0,
                            kvCacheType = "q8_0",
                            flashAttn = "on",
                            nBatch = 256,
                            nUbatch = 128
                        )
                        backendPreferences.edit().putString("compute_backend", "cpu").apply()
                    }
                    Log.i(TAG, "Model loaded; activeBackend=${candidate.activeBackend()}; backends=${candidate.availableBackends()}")
                    engine?.free()
                    engine = candidate
                    loadedModelUri = selectedUriString
                    loadedBackendMode = backendPreferences.getString("compute_backend", "vulkan")
                    loadState = "ready"
                } catch (error: Exception) {
                    candidate?.runCatching { free() }
                    lastError = error.message ?: "Gagal memuat model"
                    loadState = if (engine != null) "ready" else "failed"
                }
            }
            return status()
        }
    }

    @Synchronized
    fun infer(prompt: String): JSONObject = infer(listOf(ChatMessage("user", prompt)))

    @Synchronized
    fun infer(messages: List<ChatMessage>): JSONObject {
        val startedAt = SystemClock.elapsedRealtime()
        inferenceState = "running"
        inferenceStartedAtMs = System.currentTimeMillis()
        inferenceTokenCount = 0
        inferenceDurationMs = 0L
        inferencePromptChars = messages.sumOf { it.content.length }
        lastInferenceError = null
        Log.i(TAG, "Inference started; messageCount=${messages.size}; promptChars=${inferencePromptChars}")

        return try {
            require(messages.isNotEmpty()) { "Pesan kosong" }
            require(messages.all { it.content.isNotBlank() }) { "Ada pesan kosong" }
            require(inferencePromptChars <= 12000) { "Prompt terlalu panjang (maksimal 12.000 karakter)" }
            val active = engine ?: error("Model belum siap; jalankan Load model terlebih dahulu")
            val formatted = active.formatChat(
                messages,
                enableThinking = false
            )
            val output = StringBuilder()
            active.resetInterrupt()
            Log.i(TAG, "Calling llama.cpp completion; contextChars=${formatted.length}")
            val sampledTokens = active.completion(
                formatted,
                SamplingParams(
                    nPredict = 512,
                    temperature = 0.5f,
                    topK = 40,
                    topP = 0.85f
                ),
                TokenCallback { token ->
                    output.append(token)
                    inferenceTokenCount += 1
                }
            )
            // llama.kt returns a negative value when native llama_decode fails. Do not
            // silently report streamed partial text as a successful completion.
            check(sampledTokens >= 0) { "Native llama.cpp decode failed (code $sampledTokens)" }
            val answer = output.toString().trim()
            if (answer.isBlank()) error("Model menyelesaikan inferensi tanpa menghasilkan teks")
            inferenceState = "completed"
            inferenceTokenCount = sampledTokens
            inferenceDurationMs = SystemClock.elapsedRealtime() - startedAt
            val perf = active.lastPerf()
            lastPerfReport = perf?.let {
                JSONObject()
                    .put("promptTokens", it.promptTokens)
                    .put("promptMs", it.promptMs)
                    .put("promptTokensPerSecond", it.promptTokPerSec ?: JSONObject.NULL)
                    .put("generationTokens", it.evalTokens)
                    .put("generationMs", it.evalMs)
                    .put("generationTokensPerSecond", it.evalTokPerSec ?: JSONObject.NULL)
            }
            Log.i(TAG, "Inference completed; sampledTokens=$sampledTokens durationMs=$inferenceDurationMs perf=$lastPerfReport")
            JSONObject()
                .put("ok", true)
                .put("engine", "qwen3-4b-instruct-2507-q4_k_m")
                .put("text", answer)
                .put("tokens", sampledTokens)
                .put("durationMs", inferenceDurationMs)
                .put("perf", lastPerfReport ?: JSONObject.NULL)
        } catch (error: Exception) {
            inferenceState = "failed"
            lastInferenceError = error.message ?: error.javaClass.simpleName
            inferenceDurationMs = SystemClock.elapsedRealtime() - startedAt
            Log.e(TAG, "Inference failed after ${inferenceDurationMs}ms", error)
            JSONObject()
                .put("ok", false)
                .put("error", lastInferenceError)
                .put("durationMs", inferenceDurationMs)
        }
    }


    /** Start inference without holding the HTTP connection open. Poll /infer/status for the result. */
    fun startInference(prompt: String): JSONObject =
        startInference(listOf(ChatMessage("user", prompt)))

    fun startInference(messages: List<ChatMessage>): JSONObject {
        require(messages.isNotEmpty()) { "Pesan kosong" }
        require(messages.all { it.content.isNotBlank() }) { "Ada pesan kosong" }
        require(messages.sumOf { it.content.length } <= 12000) { "Prompt terlalu panjang (maksimal 12.000 karakter)" }
        synchronized(inferenceJobLock) {
            if (inferenceState == "running" || inferenceState == "queued") {
                return JSONObject()
                    .put("ok", false)
                    .put("error", "Inferensi sebelumnya masih berjalan")
                    .put("requestId", inferenceRequestId ?: JSONObject.NULL)
            }
            val requestId = java.util.UUID.randomUUID().toString()
            inferenceRequestId = requestId
            inferenceResult = null
            inferenceState = "queued"
            inferencePromptChars = messages.sumOf { it.content.length }
            inferenceTokenCount = 0
            inferenceDurationMs = 0L
            lastInferenceError = null
            inferenceExecutor.execute {
                val result = infer(messages)
                inferenceResult = result
            }
            return JSONObject()
                .put("ok", true)
                .put("accepted", true)
                .put("requestId", requestId)
                .put("state", "queued")
        }
    }

    fun inferenceStatus(): JSONObject =
        status().put("requestId", inferenceRequestId ?: JSONObject.NULL)
            .put("result", inferenceResult ?: JSONObject.NULL)

    fun cancelInference(): JSONObject {
        val canCancel = inferenceState == "running" || inferenceState == "queued"
        if (canCancel) {
            engine?.interrupt()
        }
        return JSONObject()
            .put("ok", canCancel)
            .put("state", inferenceState)
            .put("message", if (canCancel) "Permintaan berhenti dikirim" else "Tidak ada inferensi aktif")
    }

    fun setBackend(mode: String): JSONObject {
        require(mode == "cpu" || mode == "vulkan") { "Backend harus cpu atau vulkan" }
        synchronized(lock) {
            backendPreferences.edit().putString("compute_backend", mode).apply()
            if (loadedBackendMode != mode && engine != null) {
                engine?.runCatching { free() }
                engine = null
                loadedModelUri = null
                loadedBackendMode = null
                loadState = "not_loaded"
            }
        }
        return JSONObject().put("ok", true).put("computeBackend", mode).put("loadState", loadState)
    }

    fun status(): JSONObject {        val ready = loadState == "ready" && engine != null
        val inferenceElapsedMs = if (inferenceState == "running" && inferenceStartedAtMs > 0L) {
            (System.currentTimeMillis() - inferenceStartedAtMs).coerceAtLeast(0L)
        } else {
            inferenceDurationMs
        }
        return JSONObject()
            .put("runtime", "llama.cpp")
            .put("model", MODEL_DISPLAY_NAME)
            .put("modelFile", MODEL_FILENAME)
            .put("modelFileExists", modelFile.exists())
            .put("selectedModel", modelPreferences.getString("selected_model_name", JSONObject.NULL.toString()))
            .put("externalModelSelected", !modelPreferences.getString("selected_model_uri", null).isNullOrBlank())
            .put("modelSource", if (!modelPreferences.getString("selected_model_uri", null).isNullOrBlank()) "external" else if (modelFile.exists()) "app_internal" else "none")
            .put("modelBytes", modelFile.length())
            .put("downloadState", downloadState)
            .put("downloadBytes", downloadBytes)
            .put("downloadTotalBytes", downloadTotal)
            .put("downloadProgress", if (downloadTotal > 0) downloadBytes.toDouble() / downloadTotal else 0.0)
            .put("loadState", loadState)
            .put("computeBackend", backendPreferences.getString("compute_backend", "vulkan"))
            .put("loadedBackendMode", loadedBackendMode ?: JSONObject.NULL)
            .put("modelsReady", ready)
            .put("inferenceState", inferenceState)
            .put("inferenceTokenCount", inferenceTokenCount)
            .put("inferenceDurationMs", inferenceElapsedMs)
            .put("inferencePromptChars", inferencePromptChars)
            .put("detectedBigCores", runCatching { LlamaEngine.detectBigCoreCount() }.getOrDefault(0))
            .put("cpuSystemInfo", runCatching { LlamaEngine.systemInfo() }.getOrDefault(""))
            .put("activeBackend", if (ready) runCatching { engine?.activeBackend() ?: "unknown" }.getOrDefault("unknown") else JSONObject.NULL)
            .put("availableBackends", JSONArray(runCatching { engine?.availableBackends()?.map { it.description + ":" + it.deviceDescription } ?: emptyList() }.getOrDefault(emptyList())))
            .put("lastPerf", lastPerfReport ?: JSONObject.NULL)
            .put("lastInferenceError", lastInferenceError ?: JSONObject.NULL)
            .put("lastError", lastError ?: JSONObject.NULL)
    }

    fun close() {
        worker.shutdownNow()
        inferenceExecutor.shutdownNow()
        synchronized(lock) {
            engine?.runCatching { free() }
            engine = null
            loadedModelUri = null
            loadState = "not_loaded"
        }
    }

    companion object {
        private const val TAG = "ClipForgeInference"
        private const val MODEL_FILENAME = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
        private const val MODEL_DISPLAY_NAME = "Qwen3 4B Instruct 2507 (Q4_K_M)"
        private const val MODEL_URL =
            "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
        private const val MIN_MODEL_BYTES = 100L * 1024L * 1024L
    }
}
