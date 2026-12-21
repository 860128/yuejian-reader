package com.yuejian.reader

import android.graphics.Rect
import android.os.Bundle
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {

    @Volatile
    var suppressReaderActionMode: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(YueJianNativePlugin::class.java)
        super.onCreate(savedInstanceState)
        MascotIconManager.scheduleDailyCheck(this)
    }

    override fun onWindowStartingActionMode(callback: ActionMode.Callback?): ActionMode? {
        val wrapped = wrapActionModeCallback(callback)
        return super.onWindowStartingActionMode(wrapped)
    }

    override fun onWindowStartingActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
        val wrapped = wrapActionModeCallback(callback)
        return super.onWindowStartingActionMode(wrapped, type)
    }

    override fun onActionModeStarted(mode: ActionMode?) {
        super.onActionModeStarted(mode)
        if (suppressReaderActionMode && mode != null) {
            mode.menu?.clear()
            mode.invalidate()
        }
    }

    private fun wrapActionModeCallback(delegate: ActionMode.Callback?): ActionMode.Callback? {
        if (!suppressReaderActionMode || delegate == null) {
            return delegate
        }
        return object : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
                delegate.onCreateActionMode(mode, menu)
                menu?.clear()
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?): Boolean {
                delegate.onPrepareActionMode(mode, menu)
                menu?.clear()
                return true
            }

            override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean {
                return false
            }

            override fun onDestroyActionMode(mode: ActionMode?) {
                delegate.onDestroyActionMode(mode)
            }

            override fun onGetContentRect(mode: ActionMode?, view: View?, outRect: Rect?) {
                if (delegate is ActionMode.Callback2) {
                    delegate.onGetContentRect(mode, view, outRect)
                } else {
                    super.onGetContentRect(mode, view, outRect)
                }
            }
        }
    }
}
