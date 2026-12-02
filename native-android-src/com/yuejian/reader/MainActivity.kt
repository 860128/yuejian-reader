package com.yuejian.reader

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(YueJianNativePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
