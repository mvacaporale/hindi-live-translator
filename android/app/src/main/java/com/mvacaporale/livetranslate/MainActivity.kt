package com.mvacaporale.livetranslate

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Bundle
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher

/**
 * The Live Translate web app, full screen. It loads the live site, so every deploy reaches the
 * phone without a new APK. The native side only adds what a browser tab can't: the mic granted
 * to the page, audio that plays without a tap, and a screen that stays on during class.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var pendingMic: PermissionRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        volumeControlStream = AudioManager.STREAM_MUSIC
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true) // emulator check in CI

        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true // the passcode and settings live in localStorage
        // Spoken Hindi starts when a caption finishes, not on a tap
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.webViewClient = WebViewClient() // keep links to the site inside the app
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread { onMicRequest(request) }
            }
            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingMic == request) pendingMic = null
            }
        }

        // targetSdk 35+ draws edge to edge, so keep the page clear of the status and nav bars
        // (and the keyboard). Padding a WebView itself misbehaves, so pad a container.
        val root = FrameLayout(this)
        root.setBackgroundColor(0xFFFFFFFF.toInt())
        root.addView(web)
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }
        setContentView(root)
        if (android.os.Build.VERSION.SDK_INT >= 33) { // targetSdk 36 skips onBackPressed there
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
            }
        }
        if (savedInstanceState == null) web.loadUrl(BuildConfig.WEB_URL + (intent.getStringExtra("path") ?: ""))
        else web.restoreState(savedInstanceState)
    }

    @Deprecated("Back on Android 10-12")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    /** The page asked for the mic: grant it, asking Android first if the app doesn't have it yet. */
    private fun onMicRequest(request: PermissionRequest) {
        val wantsMic = PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources
        if (!wantsMic) return request.deny()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            pendingMic?.deny()
            pendingMic = request
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC)
        }
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<String>, results: IntArray) {
        if (code != MIC) return
        val request = pendingMic ?: return
        pendingMic = null
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            request.deny() // the page shows its own "mic blocked" error
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val MIC = 1
    }
}
