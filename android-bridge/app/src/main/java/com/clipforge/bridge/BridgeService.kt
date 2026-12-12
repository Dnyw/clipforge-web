package com.clipforge.bridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject
import com.tensai.llamakt.ChatMessage

class BridgeService : Service() {
    private var server: LocalApiServer? = null
    private var runtime: LocalAiRuntime? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        try {
            runtime = LocalAiRuntime(this)
            server = LocalApiServer(runtime!!).also { it.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false) }
        } catch (error: Exception) {
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        server?.stop()
        server = null
        runtime?.close()
        runtime = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "ClipForge AI Bridge", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("ClipForge AI Bridge aktif")
            .setContentText("AI lokal siap diunduh dan dijalankan")
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setOngoing(true)
            .build()

    companion object {
        private const val CHANNEL_ID = "clipforge_bridge"
        private const val NOTIFICATION_ID = 8765
    }
}

private class LocalApiServer(private val runtime: LocalAiRuntime) : NanoHTTPD("127.0.0.1", 8765) {
    override fun serve(session: IHTTPSession): Response {
        val origin = session.headers["origin"].orEmpty()
        val allowedOrigin = if (
            origin == "https://dnyw.github.io" ||
            origin.startsWith("http://localhost") ||
            origin.startsWith("http://127.0.0.1")
        ) origin else "null"

        val response = try {
            when (session.method) {
                Method.OPTIONS -> newFixedLengthResponse(Response.Status.NO_CONTENT, MIME_PLAINTEXT, "")
                Method.GET -> when (session.uri) {
                    "/health" -> json(
                        Response.Status.OK,
                        runtime.status()
                            .put("ok", true)
                            .put("service", "clipforge-ai-bridge")
                            .put("version", "0.2.0")
                    )
                    "/models/status" -> json(Response.Status.OK, runtime.status().put("ok", true))
                    "/infer/status" -> json(Response.Status.OK, runtime.inferenceStatus())
                    else -> json(Response.Status.NOT_FOUND, JSONObject().put("error", "not_found"))
                }
                Method.POST -> {
                    val body = readJsonBody(session)
                    when (session.uri) {
                        "/models/download" -> json(Response.Status.ACCEPTED, runtime.startDownload().put("ok", true))
                        "/models/load" -> json(Response.Status.ACCEPTED, runtime.startLoad().put("ok", true))
                        "/models/backend" -> json(Response.Status.OK, runtime.setBackend(body.optString("mode", "vulkan")))
                        "/infer/start" -> {
                            val messagesJson = body.optJSONArray("messages")
                            val result = if (messagesJson != null) {
                                val messages = (0 until messagesJson.length()).map { index ->
                                    val item = messagesJson.getJSONObject(index)
                                    ChatMessage(item.optString("role", "user"), item.optString("content", ""))
                                }
                                runtime.startInference(messages)
                            } else {
                                // Backward-compatible single-prompt API for existing clients.
                                runtime.startInference(body.optString("prompt", ""))
                            }
                            json(if (result.optBoolean("ok")) Response.Status.ACCEPTED else Response.Status.CONFLICT, result)
                        }
                        "/infer/cancel" -> json(Response.Status.OK, runtime.cancelInference())
                        "/infer" -> {
                            val result = runtime.infer(body.optString("prompt", ""))
                            json(
                                if (result.optBoolean("ok")) Response.Status.OK else Response.Status.SERVICE_UNAVAILABLE,
                                result
                            )
                        }
                        else -> json(Response.Status.NOT_FOUND, JSONObject().put("error", "not_found"))
                    }
                }
                else -> json(Response.Status.METHOD_NOT_ALLOWED, JSONObject().put("error", "method_not_allowed"))
            }
        } catch (error: Exception) {
            json(Response.Status.BAD_REQUEST, JSONObject().put("ok", false).put("error", error.message ?: "bad_request"))
        }

        response.addHeader("Access-Control-Allow-Origin", allowedOrigin)
        response.addHeader("Vary", "Origin")
        response.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        response.addHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
        response.addHeader("Access-Control-Allow-Private-Network", "true")
        response.addHeader("Cache-Control", "no-store")
        return response
    }

    private fun readJsonBody(session: IHTTPSession): JSONObject {
        val files = HashMap<String, String>()
        session.parseBody(files)
        return JSONObject(files["postData"].orEmpty().ifBlank { "{}" })
    }

    private fun json(status: Response.IStatus, value: JSONObject): Response =
        newFixedLengthResponse(status, "application/json; charset=utf-8", value.toString())
}
