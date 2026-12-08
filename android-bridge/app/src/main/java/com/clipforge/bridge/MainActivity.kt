package com.clipforge.bridge

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private lateinit var status: TextView
    private val io = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        status = TextView(this).apply {
            text = "ClipForge AI Bridge\n\nLocal API belum dijalankan."
            textSize = 16f
            setPadding(24, 24, 24, 20)
        }

        val start = Button(this).apply {
            text = "Jalankan Local API"
            setOnClickListener {
                requestNotificationPermissionIfNeeded()
                ContextCompat.startForegroundService(
                    this@MainActivity,
                    Intent(this@MainActivity, BridgeService::class.java)
                )
                status.text = "Memulai Local API…"
                getStatus()
            }
        }
        val download = Button(this).apply {
            text = "Unduh Model Qwen (±398 MB)"
            setOnClickListener { post("/models/download", JSONObject()) }
        }
        val load = Button(this).apply {
            text = "Muat Model ke RAM"
            setOnClickListener { post("/models/load", JSONObject()) }
        }
        val refresh = Button(this).apply {
            text = "Perbarui Status"
            setOnClickListener { getStatus() }
        }
        val stop = Button(this).apply {
            text = "Hentikan Local API"
            setOnClickListener {
                stopService(Intent(this@MainActivity, BridgeService::class.java))
                status.text = "Local API dihentikan."
            }
        }
        val info = TextView(this).apply {
            text = "Model disimpan di penyimpanan internal aplikasi. Unduh sekali, lalu muat model sebelum digunakan dari ClipForge Web. Pemrosesan awal memakai CPU untuk memastikan kompatibilitas."
            textSize = 13f
            setPadding(24, 20, 24, 24)
        }

        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 28, 16, 16)
            addView(status)
            addView(start)
            addView(download)
            addView(load)
            addView(refresh)
            addView(stop)
            addView(info)
        })
    }

    private fun getStatus() = request("/models/status", null)

    private fun post(path: String, body: JSONObject) = request(path, body)

    private fun request(path: String, body: JSONObject?) {
        io.execute {
            var connection: HttpURLConnection? = null
            val result = try {
                connection = (URL("http://127.0.0.1:8765$path").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 3000
                    readTimeout = 5000
                    requestMethod = if (body == null) "GET" else "POST"
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    }
                }
                val stream = if (connection.responseCode in 200..299) connection.inputStream else connection.errorStream
                stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            } catch (error: Exception) {
                JSONObject().put("ok", false).put("error", error.message ?: "Local API belum aktif").toString()
            } finally {
                connection?.disconnect()
            }
            runOnUiThread {
                status.text = "ClipForge AI Bridge\n\n$result"
            }
        }
    }

    override fun onDestroy() {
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
}
