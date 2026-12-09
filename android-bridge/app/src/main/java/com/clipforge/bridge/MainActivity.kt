package com.clipforge.bridge

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private lateinit var apiStatus: TextView
    private lateinit var modelStatus: TextView
    private lateinit var selectedModelStatus: TextView
    private lateinit var downloadStatus: TextView
    private lateinit var downloadProgress: ProgressBar
    private lateinit var downloadPercent: TextView
    private lateinit var loadStatus: TextView
    private lateinit var backendStatus: TextView
    private lateinit var errorStatus: TextView
    private lateinit var startButton: Button
    private lateinit var downloadButton: Button
    private lateinit var loadButton: Button

    private val io = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var requestInFlight = false
    private var screenActive = false

    private val pollTask = object : Runnable {
        override fun run() {
            if (!screenActive) return
            getStatus()
            handler.postDelayed(this, 1200)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 28)
        }

        content.addView(TextView(this).apply {
            text = "ClipForge AI Bridge"
            textSize = 24f
            setTextColor(0xFF172033.toInt())
            setPadding(0, 0, 0, 18)
        })

        apiStatus = sectionText("LAYANAN API")
        modelStatus = sectionText("STATUS MODEL")
        selectedModelStatus = sectionText("Model pilihan: belum dipilih")
        downloadStatus = sectionText("Unduhan belum dimulai")
        downloadProgress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progress = 0
            isIndeterminate = false
        }
        downloadPercent = sectionText("0%")
        loadStatus = sectionText("Model belum dimuat ke RAM")
        backendStatus = sectionText("Backend: belum dipilih")
        errorStatus = sectionText("")
        errorStatus.setTextColor(0xFFB3261E.toInt())

        content.addView(apiStatus)
        content.addView(actionButton("Jalankan Local API") {
            requestNotificationPermissionIfNeeded()
            ContextCompat.startForegroundService(
                this@MainActivity,
                Intent(this@MainActivity, BridgeService::class.java)
            )
            setApiState("MENGHUBUNGKAN…", 0xFF9A6700.toInt())
            handler.postDelayed({ getStatus() }, 700)
        }.also { startButton = it })
        content.addView(modelStatus)
        content.addView(selectedModelStatus)
        content.addView(actionButton("Pilih Model GGUF dari Penyimpanan") { openModelPicker() })
        content.addView(actionButton("Gunakan Model Cadangan Aplikasi") { clearExternalModelSelection() })
        content.addView(downloadStatus)
        content.addView(downloadProgress, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(12)
        ).apply { topMargin = dp(8) })
        content.addView(downloadPercent)
        content.addView(actionButton("Unduh Qwen3 4B Instruct (±2,5 GB)") {
            post("/models/download", JSONObject())
        }.also { downloadButton = it })
        content.addView(backendStatus)
        content.addView(actionButton("Gunakan GPU Vulkan (Xclipse 920)") {
            post("/models/backend", JSONObject().put("mode", "vulkan"))
        })
        content.addView(actionButton("Gunakan CPU (mode stabil)") {
            post("/models/backend", JSONObject().put("mode", "cpu"))
        })
        content.addView(loadStatus)
        content.addView(actionButton("Muat / Muat Ulang Model ke RAM") {
            post("/models/load", JSONObject())
        }.also { loadButton = it })
        content.addView(actionButton("Perbarui Status") { getStatus() })
        content.addView(actionButton("Hentikan Local API") {
            stopService(Intent(this@MainActivity, BridgeService::class.java))
            setApiState("BERHENTI", 0xFFB3261E.toInt())
            modelStatus.text = "Status model: layanan tidak aktif"
        })
        content.addView(errorStatus)
        content.addView(TextView(this).apply {
            text = "Model bawaan sekarang Qwen3 4B Instruct (±2,5 GB). Siapkan ruang kosong minimal 5 GB agar unduhan dan pemuatan aman. Untuk S23 FE: coba GPU Vulkan terlebih dahulu. Jika gagal dimuat, aplikasi mencoba CPU. Model Qwen 2.5 0.5B lama tidak dihapus. File GGUF eksternal asli tidak dipindahkan atau dihapus."
            textSize = 13f
            setTextColor(0xFF596579.toInt())
            setPadding(0, dp(18), 0, 0)
        })

        setContentView(ScrollView(this).apply { addView(content) })
    }

    override fun onResume() {
        super.onResume()
        screenActive = true
        handler.removeCallbacks(pollTask)
        handler.post(pollTask)
    }

    override fun onPause() {
        screenActive = false
        handler.removeCallbacks(pollTask)
        super.onPause()
    }



    private fun clearExternalModelSelection() {
        getSharedPreferences("model_selection", MODE_PRIVATE).edit()
            .remove("selected_model_uri")
            .remove("selected_model_name")
            .apply()
        selectedModelStatus.text = "Model pilihan: model cadangan aplikasi"
        errorStatus.text = "Pilihan eksternal dihapus. File model cadangan tidak dihapus."
        getStatus()
    }

    private fun openModelPicker() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/octet-stream", "application/x-gguf", "*/*"))
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(intent, PICK_MODEL_REQUEST)
    }

    @Deprecated("Deprecated in Android API, retained for compatibility with this simple Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_MODEL_REQUEST || resultCode != RESULT_OK) return
        val uri: Uri = data?.data ?: return
        try {
            val flags = data.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION
            contentResolver.takePersistableUriPermission(uri, flags)
            val displayName = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME)) else null
                } ?: "Model GGUF"
            getSharedPreferences("model_selection", MODE_PRIVATE).edit()
                .putString("selected_model_uri", uri.toString())
                .putString("selected_model_name", displayName)
                .apply()
            selectedModelStatus.text = "Model pilihan: $displayName"
            errorStatus.text = "Model dipilih. Tekan Muat Model ke RAM untuk memuatnya."
            getStatus()
        } catch (error: Exception) {
            errorStatus.text = "Gagal menyimpan akses model: ${error.message ?: "izin ditolak"}"
        }
    }

    private fun sectionText(initial: String) = TextView(this).apply {
        text = initial
        textSize = 15f
        setTextColor(0xFF263247.toInt())
        setPadding(0, dp(12), 0, dp(8))
    }

    private fun actionButton(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setOnClickListener { action() }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun setApiState(label: String, color: Int) {
        apiStatus.text = "Layanan API: $label"
        apiStatus.setTextColor(color)
    }

    private fun getStatus() = request("/health", null)

    private fun post(path: String, body: JSONObject) = request(path, body)

    private fun request(path: String, body: JSONObject?) {
        if (requestInFlight) return
        requestInFlight = true
        io.execute {
            var connection: HttpURLConnection? = null
            var parsed: JSONObject? = null
            var failure: String? = null
            try {
                connection = (URL("http://127.0.0.1:8765$path").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 1800
                    readTimeout = 3500
                    requestMethod = if (body == null) "GET" else "POST"
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    }
                }
                val code = connection.responseCode
                val stream = if (code in 200..299) connection.inputStream else connection.errorStream
                val raw = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
                parsed = JSONObject(raw)
                if (code !in 200..299) failure = parsed?.optString("error", "HTTP $code")
            } catch (error: Exception) {
                failure = error.message ?: "Local API tidak merespons"
            } finally {
                connection?.disconnect()
                requestInFlight = false
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (failure != null) {
                    setApiState("BERHENTI / TIDAK TERJANGKAU", 0xFFB3261E.toInt())
                    if (path != "/health") errorStatus.text = "Gagal: $failure"
                    return@runOnUiThread
                }
                if (path == "/health" && parsed?.optBoolean("ok") == true) {
                    setApiState("BERJALAN • 127.0.0.1:8765", 0xFF137333.toInt())
                    renderModelStatus(parsed!!)
                } else if (parsed != null) {
                    if (parsed!!.optBoolean("ok", true)) errorStatus.text = ""
                    renderModelStatus(parsed!!)
                }
            }
        }
    }

    private fun renderModelStatus(data: JSONObject) {
        val exists = data.optBoolean("modelFileExists", false)
        val state = data.optString("downloadState", "not_downloaded")
        val bytes = data.optLong("downloadBytes", 0L)
        val total = data.optLong("downloadTotalBytes", 0L)
        val fraction = data.optDouble("downloadProgress", 0.0).coerceIn(0.0, 1.0)
        val percent = (fraction * 100).toInt()

        modelStatus.text = if (exists) "Model cadangan aplikasi: FILE TERSIMPAN" else "Model cadangan aplikasi: BELUM ADA"
        val externalSelected = data.optBoolean("externalModelSelected", false)
        val selectedName = data.optString("selectedModel", "").takeUnless { it.isBlank() || it == "null" }
        selectedModelStatus.text = if (externalSelected && selectedName != null) "Model pilihan: $selectedName" else "Model pilihan: belum dipilih (akan memakai model cadangan jika tersedia)"
        downloadStatus.text = when (state) {
            "downloading" -> "Mengunduh model…  ${formatBytes(bytes)} / ${formatBytes(total)}"
            "downloaded" -> "Unduhan selesai • ${formatBytes(bytes)}"
            "failed" -> "Unduhan gagal"
            else -> "Belum diunduh • ukuran sekitar 398 MB"
        }
        downloadProgress.isIndeterminate = state == "downloading" && total <= 0L
        downloadProgress.progress = if (total > 0L) percent * 10 else 0
        downloadPercent.text = if (state == "downloading" && total > 0L) "$percent%" else when (state) {
            "downloaded" -> "100%"
            "failed" -> "GAGAL"
            else -> "0%"
        }

        val selectedBackend = data.optString("computeBackend", "vulkan").uppercase(Locale.US)
        val activeBackend = data.optString("activeBackend", "belum aktif")
        backendStatus.text = "Backend pilihan: $selectedBackend  •  Backend aktif: $activeBackend"
        val perf = data.optJSONObject("lastPerf")
        if (perf != null) {
            val speed = perf.optDouble("generationTokensPerSecond", 0.0)
            backendStatus.text = "${backendStatus.text}\nKecepatan terakhir: ${String.format(Locale.US, "%.2f", speed)} token/detik"
        }
        val loading = data.optString("loadState", "not_loaded")
        loadStatus.text = when (loading) {
            "loading" -> "Model: SEDANG DIMUAT KE RAM…"
            "ready" -> "Model: SIAP DIGUNAKAN"
            "failed" -> "Model: GAGAL DIMUAT"
            else -> "Model: BELUM DIMUAT KE RAM"
        }
        loadButton.isEnabled = externalSelected || state == "downloaded" || exists
        downloadButton.isEnabled = state != "downloading" && state != "downloaded" && !exists

        val error = data.optString("lastError", "")
        errorStatus.text = if (error.isNotBlank() && error != "null") "Pesan: $error" else ""
    }

    private fun formatBytes(value: Long): String {
        if (value <= 0L) return "0 MB"
        return String.format(Locale.US, "%.1f MB", value / 1048576.0)
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        super.onDestroy()
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 100)
        }
    }

    companion object {
        private const val PICK_MODEL_REQUEST = 1001
    }
}
