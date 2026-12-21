package com.yuejian.reader

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import java.util.Calendar
import java.util.TimeZone

object MascotIconManager {
    private const val TAG = "MascotIconManager"
    private const val PREFS_NAME = "yuejian_mascot_prefs"
    private const val KEY_MODE = "mode"
    private const val KEY_MANUAL_MOOD = "manual_mood"
    private const val KEY_ACTIVE_MOOD = "active_mood"
    private const val KEY_LAST_READ_DATE = "last_read_date_key"
    private const val KEY_STREAK_DAYS = "streak_days"
    private const val ALARM_REQUEST_CODE = 40221
    private const val DEFAULT_MOOD = "happy"

    val MOOD_TO_ALIAS: LinkedHashMap<String, String> = linkedMapOf(
        "fire" to "com.yuejian.reader.LauncherFire",
        "happy" to "com.yuejian.reader.LauncherHappy",
        "wait" to "com.yuejian.reader.LauncherWait",
        "sad" to "com.yuejian.reader.LauncherSad",
        "melted" to "com.yuejian.reader.LauncherMelted"
    )

    data class MascotState(
        val mode: String,
        val manualMood: String,
        val activeMood: String,
        val lastReadDateKey: String,
        val streakDays: Int
    )

    private fun isAliasEnabled(context: Context, mood: String, aliasClass: String): Boolean {
        val state = context.packageManager.getComponentEnabledSetting(
            ComponentName(context.packageName, aliasClass)
        )
        return when (state) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED_USER,
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED_UNTIL_USED -> false
            else -> mood == DEFAULT_MOOD
        }
    }

    private fun detectCurrentlyEnabledMood(context: Context): String {
        for ((mood, aliasClass) in MOOD_TO_ALIAS) {
            if (isAliasEnabled(context, mood, aliasClass)) {
                return mood
            }
        }
        return DEFAULT_MOOD
    }

    fun getState(context: Context): MascotState {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val rawMode = prefs.getString(KEY_MODE, "auto") ?: "auto"
        val mode = if (rawMode == "manual") "manual" else "auto"
        val rawManual = prefs.getString(KEY_MANUAL_MOOD, DEFAULT_MOOD) ?: DEFAULT_MOOD
        val manualMood = if (MOOD_TO_ALIAS.containsKey(rawManual)) rawManual else DEFAULT_MOOD
        val savedActive = prefs.getString(KEY_ACTIVE_MOOD, null)
        val activeMood = if (savedActive != null && MOOD_TO_ALIAS.containsKey(savedActive)) {
            savedActive
        } else {
            detectCurrentlyEnabledMood(context)
        }
        val lastReadDateKey = prefs.getString(KEY_LAST_READ_DATE, "") ?: ""
        val streakDays = prefs.getInt(KEY_STREAK_DAYS, 0).coerceAtLeast(0)
        return MascotState(
            mode = mode,
            manualMood = manualMood,
            activeMood = activeMood,
            lastReadDateKey = lastReadDateKey,
            streakDays = streakDays
        )
    }

    fun applyMood(
        context: Context,
        mood: String,
        mode: String,
        lastReadDateKey: String? = null,
        streakDays: Int? = null
    ): Boolean {
        val safeMood = if (MOOD_TO_ALIAS.containsKey(mood)) mood else DEFAULT_MOOD
        val safeMode = if (mode == "manual") "manual" else "auto"
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

        val editor = prefs.edit()
            .putString(KEY_MODE, safeMode)
            .putString(KEY_ACTIVE_MOOD, safeMood)
        if (safeMode == "manual") {
            editor.putString(KEY_MANUAL_MOOD, safeMood)
        }
        if (lastReadDateKey != null) {
            editor.putString(KEY_LAST_READ_DATE, lastReadDateKey.trim())
        }
        if (streakDays != null) {
            editor.putInt(KEY_STREAK_DAYS, streakDays.coerceAtLeast(0))
        }
        editor.apply()

        val pm = context.packageManager
        val targetAlias = MOOD_TO_ALIAS[safeMood] ?: return false

        var alreadyExact = true
        for ((m, aliasClass) in MOOD_TO_ALIAS) {
            val enabled = isAliasEnabled(context, m, aliasClass)
            if (m == safeMood && !enabled) {
                alreadyExact = false
                break
            }
            if (m != safeMood && enabled) {
                alreadyExact = false
                break
            }
        }
        if (alreadyExact) {
            return false
        }

        // Enable target FIRST, then disable all others, always with DONT_KILL_APP.
        pm.setComponentEnabledSetting(
            ComponentName(context.packageName, targetAlias),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
            PackageManager.DONT_KILL_APP
        )
        for ((m, aliasClass) in MOOD_TO_ALIAS) {
            if (m == safeMood) continue
            pm.setComponentEnabledSetting(
                ComponentName(context.packageName, aliasClass),
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            )
        }
        Log.i(TAG, "Switched launcher icon to '$safeMood' (mode=$safeMode)")
        return true
    }

    private fun parseDateKeyToUtcMidnightMillis(dateKey: String): Long? {
        val parts = dateKey.trim().split("-")
        if (parts.size != 3) return null
        val year = parts[0].toIntOrNull() ?: return null
        val month = parts[1].toIntOrNull() ?: return null
        val day = parts[2].toIntOrNull() ?: return null
        if (month !in 1..12 || day !in 1..31) return null
        val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(year, month - 1, day, 0, 0, 0)
        }
        return cal.timeInMillis
    }

    private fun getTodayUtcMidnightMillis(): Long {
        val local = Calendar.getInstance()
        val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(
                local.get(Calendar.YEAR),
                local.get(Calendar.MONTH),
                local.get(Calendar.DAY_OF_MONTH),
                0,
                0,
                0
            )
        }
        return cal.timeInMillis
    }

    fun evaluateAndApplyBackground(context: Context) {
        val state = getState(context)
        if (state.mode != "auto" || state.lastReadDateKey.isBlank()) {
            return
        }
        val lastMillis = parseDateKeyToUtcMidnightMillis(state.lastReadDateKey) ?: return
        val todayMillis = getTodayUtcMidnightMillis()
        val idleDays = ((todayMillis - lastMillis) / 86_400_000L).toInt().coerceAtLeast(0)
        val computedMood = when {
            idleDays >= 7 -> "melted"
            idleDays >= 3 -> "sad"
            idleDays >= 1 -> "wait"
            idleDays == 0 && state.streakDays >= 7 -> "fire"
            else -> DEFAULT_MOOD
        }
        applyMood(context, computedMood, "auto")
    }

    fun scheduleDailyCheck(context: Context) {
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context, MascotMoodReceiver::class.java)
            val pending = PendingIntent.getBroadcast(
                context,
                ALARM_REQUEST_CODE,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val triggerAtMillis = System.currentTimeMillis() + AlarmManager.INTERVAL_HALF_DAY
            alarmManager.setInexactRepeating(
                AlarmManager.RTC,
                triggerAtMillis,
                AlarmManager.INTERVAL_HALF_DAY,
                pending
            )
        } catch (e: Exception) {
            Log.w(TAG, "Failed to schedule mascot mood check: ${e.message}")
        }
    }
}
