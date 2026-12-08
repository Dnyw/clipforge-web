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

class BridgeService : Service() {
    private var server: LocalApiServer? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        try {
            server = LocalApiServer().also { it.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false) }
        } catch (error: Exception) {
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        server?.stop()
        server = null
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
            .setContentText("Local API berjalan pada perangkat ini")
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setOngoing(true)
            .build()

    companion object {
        private const val CHANNEL_ID = "clipforge_bridge"
        private const val NOTIFICATION_ID = 8765
    }
}

private class LocalApiServer : NanoHTTPD("127.0.0.1", 8765) {
    override fun serve(session: IHTTPSession): Response {
        val origin = session.headers["origin"].orEmpty()
        val allowedOrigin = if (
            origin == "https://dnyw.github.io" ||
            origin.startsWith("http://localhost") ||
            origin.startsWith("http://127.0.0.1")
        ) origin else "null"

        val response = when (session.method) {
            Method.OPTIONS -> newFixedLengthResponse(Response.Status.NO_CONTENT, MIME_PLAINTEXT, "")
            Method.GET -> when (session.uri) {
                "/health" -> newFixedLengthResponse(
                    Response.Status.OK,
                    "application/json",
                    JSONObject()
                        .put("ok", true)
                        .put("service", "clipforge-ai-bridge")
                        .put("version", "0.1.0")
                        .put("runtime", "bridge-only")
                        .put("modelsReady", false)
                        .toString()
                )
                else -> newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"not_found\"}")
            }
            else -> newFixedLengthResponse(Response.Status.METHOD_NOT_ALLOWED, "application/json", "{\"error\":\"method_not_allowed\"}")
        }

        response.addHeader("Access-Control-Allow-Origin", allowedOrigin)
        response.addHeader("Vary", "Origin")
        response.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        response.addHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
        response.addHeader("Access-Control-Allow-Private-Network", "true")
        response.addHeader("Cache-Control", "no-store")
        return response
    }
}
