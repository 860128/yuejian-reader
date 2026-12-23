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
    private const val ALARM_REQUEST_CODE = 40222
    private const val DEFAULT_MOOD = "default"
    private const val CHECK_INTERVAL_MS = 6L * 60L * 60L * 1000L // 6 hours

    // 日常随机轮换池（里程碑专属皮肤 fire/crown/cyber 仅在真正连读达成时触发）
    val POSITIVE_POOL: List<String> = listOf(
        "classic",
        "coffee",
        "glasses",
        "cool",
        "detective",
        "nightowl",
        "sleepy"
    )

    val MOOD_TO_ALIAS: LinkedHashMap<String, String> = linkedMapOf(
        "default" to "com.yuejian.reader.MascotDefault",
        "classic" to "com.yuejian.reader.MascotClassic",
        "coffee" to "com.yuejian.reader.MascotCoffee",
        "glasses" to "com.yuejian.reader.MascotGlasses",
        "cool" to "com.yuejian.reader.MascotCool",
        "detective" to "com.yuejian.reader.MascotDetective",
        "nightowl" to "com.yuejian.reader.MascotNightowl",
        "sleepy" to "com.yuejian.reader.MascotSleepy",
        "fire" to "com.yuejian.reader.MascotFire",
        "crown" to "com.yuejian.reader.MascotCrown",
        "cyber" to "com.yuejian.reader.MascotCyber",
        "sideeye" to "com.yuejian.reader.MascotSideeye",
        "rain" to "com.yuejian.reader.MascotRain",
        "melted" to "com.yuejian.reader.MascotMelted",
        "slime" to "com.yuejian.reader.MascotSlime"
    )

    data class MascotState(
        val mode: String,
        val manualMood: String,
        val activeMood: String,
        val lastReadDateKey: String,
        val streakDays: Int
    )

    fun normalizeMood(raw: String?): String {
        val migrated = when (raw?.trim()) {
            "happy" -> "classic"
            "wait" -> "sideeye"
            "sad" -> "rain"
            else -> raw?.trim() ?: DEFAULT_MOOD
        }
        return if (MOOD_TO_ALIAS.containsKey(migrated)) migrated else DEFAULT_MOOD
    }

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
        val rawMode = prefs.getString(KEY_MODE, "clean") ?: "clean"
        val mode = when (rawMode) {
            "manual" -> "manual"
            "auto" -> "auto"
            else -> "clean"
        }
        val manualMood = normalizeMood(prefs.getString(KEY_MANUAL_MOOD, DEFAULT_MOOD))
        val savedActive = prefs.getString(KEY_ACTIVE_MOOD, null)
        val activeMood = if (savedActive != null) {
            normalizeMood(savedActive)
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
        val safeMode = when (mode) {
            "manual" -> "manual"
            "auto" -> "auto"
            else -> "clean"
        }
        val safeMood = if (safeMode == "clean") DEFAULT_MOOD else normalizeMood(mood)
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
        val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        val dayIndex = todayMillis / 86_400_000L
        val idx = (((dayIndex % POSITIVE_POOL.size) + POSITIVE_POOL.size) % POSITIVE_POOL.size).toInt()
        val dailyPositive = POSITIVE_POOL[idx]

        val computedMood = when {
            idleDays >= 7 -> "slime"
            idleDays >= 4 -> "melted"
            idleDays >= 2 -> "rain"
            idleDays == 1 && hour >= 18 -> "sideeye"
            idleDays == 0 && state.streakDays > 0 && state.streakDays % 30 == 0 -> "cyber"
            idleDays == 0 && state.streakDays > 0 && state.streakDays % 14 == 0 -> "crown"
            idleDays == 0 && state.streakDays == 7 -> "fire"
            else -> dailyPositive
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
            val triggerAtMillis = System.currentTimeMillis() + CHECK_INTERVAL_MS
            alarmManager.setInexactRepeating(
                AlarmManager.RTC,
                triggerAtMillis,
                CHECK_INTERVAL_MS,
                pending
            )
        } catch (e: Exception) {
            Log.w(TAG, "Failed to schedule mascot mood check: ${e.message}")
        }
    }
}
