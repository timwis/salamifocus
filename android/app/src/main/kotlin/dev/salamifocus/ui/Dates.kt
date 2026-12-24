package dev.salamifocus.ui

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val day = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)
private val dayWithYear = DateTimeFormatter.ofPattern("EEE d MMM yyyy", Locale.ENGLISH)
private val time = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)

/** The times a date typed on the desktop without one stands for, which go without saying. */
private val startOfDay = LocalTime.MIDNIGHT
private val endOfWork = LocalTime.of(17, 0)

fun describeDeferral(until: Instant, now: Instant = Instant.now()): String = describeDate(until, startOfDay, now)

fun describeDue(due: Instant, now: Instant = Instant.now()): String = describeDate(due, endOfWork, now)

/** A date in this phone's time zone as the desktop words it, such as "Mon 23 Nov": see describeDate in domain/src/dates.ts. */
private fun describeDate(value: Instant, usual: LocalTime, now: Instant): String {
    val local = value.atZone(ZoneId.systemDefault())
    val date = local.format(if (local.year == now.atZone(ZoneId.systemDefault()).year) day else dayWithYear)
    return if (local.toLocalTime() == usual) date else "$date ${local.format(time)}"
}
