package com.yuejian.reader

import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.Executors

@RequiresApi(Build.VERSION_CODES.N)
class LanHostTileService : TileService() {

    companion object {
        private const val TAG = "YueJianLanTile"

        fun requestTileUpdate(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    requestListeningState(
                        context.applicationContext,
                        ComponentName(context.applicationContext, LanHostTileService::class.java)
                    )
                } catch (e: Exception) {
                    Log.w(TAG, "Unable to request tile update: ${e.message}")
                }
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val tileExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "YueJian-TileToggle").apply { isDaemon = true }
    }

    override fun onStartListening() {
        super.onStartListening()
        syncTileUi()
    }

    override fun onClick() {
        super.onClick()
        val appContext = applicationContext
        tileExecutor.execute {
            try {
                LanServerController.toggle(appContext)
            } catch (e: Exception) {
                Log.e(TAG, "Tile toggle failed", e)
            }
            mainHandler.post { syncTileUi() }
        }
    }

    private fun syncTileUi() {
        val tile = qsTile ?: return
        val status = LanServerController.getStatus(applicationContext)
        tile.label = "阅见电脑端"
        tile.state = if (status.running) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle = if (status.running) "${status.ip}:${status.port}" else "点此开启"
        }
        try {
            tile.updateTile()
        } catch (e: Exception) {
            Log.w(TAG, "updateTile failed: ${e.message}")
        }
    }

    override fun onDestroy() {
        tileExecutor.shutdownNow()
        super.onDestroy()
    }
}
