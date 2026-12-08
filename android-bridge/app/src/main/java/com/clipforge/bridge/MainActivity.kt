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

class MainActivity : Activity() {
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        status = TextView(this).apply {
            text = "ClipForge AI Bridge\n\nRuntime lokal belum dijalankan."
            textSize = 17f
            setPadding(32, 32, 32, 24)
        }
        val start = Button(this).apply {
            text = "Jalankan Local API"
            setOnClickListener {
                requestNotificationPermissionIfNeeded()
                val intent = Intent(this@MainActivity, BridgeService::class.java)
                ContextCompat.startForegroundService(this@MainActivity, intent)
                status.text = "Memulai Local API di 127.0.0.1:8765…"
            }
        }
        val stop = Button(this).apply {
            text = "Hentikan Local API"
            setOnClickListener {
                stopService(Intent(this@MainActivity, BridgeService::class.java))
                status.text = "Local API dihentikan."
            }
        }
        val info = TextView(this).apply {
            text = "Tahap awal: menguji koneksi Chrome ke APK.\nAI model dan inferensi native akan ditambahkan setelah koneksi lokal tervalidasi."
            textSize = 14f
            setPadding(32, 24, 32, 32)
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 40, 20, 20)
            addView(status)
            addView(start)
            addView(stop)
            addView(info)
        })
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 100)
        }
    }
}
