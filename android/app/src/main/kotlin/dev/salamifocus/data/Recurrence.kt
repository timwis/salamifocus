package dev.salamifocus.data

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID

// Completing a task that repeats monthly creates its next occurrence. The phone writes it at once, even offline, so it
// must arrive at the same ids and dates as the server (ADR 0006). This repeats domain/src/recurrence.ts, and
// fixtures/recurrence.json holds the two to the same results.

/** How a task repeats: on a fixed schedule, or else a month after it is completed. */
data class RepeatRule(
    val fixed: Boolean,
    /** The time zone its dates are counted in. */
    val zone: ZoneId,
    /** The day of the month a fixed schedule falls on, which a shorter month moves earlier (31 Jan, 28 Feb, 31 Mar). */
    val day: Int?,
)

data class NextOccurrence(
    val deferUntil: Instant?,
    val dueAt: Instant?,
    val repeatDay: Int?,
    /** How many days later its dates fall on the calendar, which the tasks beneath it move by too. */
    val days: Long,
)

/**
 * The dates of the occurrence after one completed at [completedAt]. The anchor is the due date when there is one,
 * otherwise the defer date; the other date moves with it, keeping its spacing and its time of day.
 *
 * - Fixed: the anchor's day in the first month whose occurrence is after the completion.
 * - After completion: a month after the day it was completed, at the anchor's time.
 *
 * With neither date, the next occurrence is deferred until a month after the day it was completed.
 */
fun nextOccurrence(deferUntil: Instant?, dueAt: Instant?, rule: RepeatRule, completedAt: Instant): NextOccurrence {
    val zone = rule.zone
    val done = completedAt.atZone(zone).toLocalDate()
    val anchorAt = dueAt ?: deferUntil
    if (anchorAt == null) {
        val next = monthsLater(done, 1, done.dayOfMonth)
        return NextOccurrence(instantAt(next, LocalTime.MIDNIGHT, zone), null, null, ChronoUnit.DAYS.between(done, next))
    }

    val anchor = anchorAt.atZone(zone).toLocalDate()
    val time = anchorAt.atZone(zone).toLocalTime()
    val day = if (rule.fixed) scheduledDay(anchor, rule.day) else null
    val next = if (day != null) {
        // Earlier months fall before the completion, so start from its month (or the next one, if completed early).
        val first = maxOf(1, ChronoUnit.MONTHS.between(YearMonth.from(anchor), YearMonth.from(done)))
        generateSequence(first) { it + 1 }.map { monthsLater(anchor, it, day) }.first { instantAt(it, time, zone) > completedAt }
    } else {
        monthsLater(done, 1, done.dayOfMonth)
    }
    val days = ChronoUnit.DAYS.between(anchor, next)
    return NextOccurrence(deferUntil?.let { shiftDays(it, days, zone) }, dueAt?.let { shiftDays(it, days, zone) }, day, days)
}

/** The day a fixed schedule falls on: the one it remembers, unless the anchor has been moved off it since. */
private fun scheduledDay(anchor: LocalDate, remembered: Int?): Int =
    if (remembered != null && anchor.dayOfMonth == minOf(remembered, anchor.lengthOfMonth())) remembered else anchor.dayOfMonth

/** The date [count] months on, on [day] or the month's last day if it has fewer. */
private fun monthsLater(from: LocalDate, count: Long, day: Int): LocalDate =
    YearMonth.from(from).plusMonths(count).let { it.atDay(minOf(day, it.lengthOfMonth())) }

/** A date moved by a number of days on the calendar, keeping its time of day in the zone. */
private fun shiftDays(value: Instant, days: Long, zone: ZoneId): Instant =
    value.atZone(zone).let { instantAt(it.toLocalDate().plusDays(days), it.toLocalTime(), zone) }

/** Java reads a time lost or repeated in a clock change as ADR 0006 does: with the offset from before the change. */
private fun instantAt(date: LocalDate, time: LocalTime, zone: ZoneId): Instant = date.atTime(time).atZone(zone).toInstant()

private val occurrenceNamespace = UUID.fromString("6f1d3c2a-8b4e-4f0a-9c7d-2e5b8a1f4c3d")

/** A name-based UUID (version 5, RFC 9562). */
fun nameBasedId(name: String): String {
    val namespace = ByteBuffer.allocate(16).putLong(occurrenceNamespace.mostSignificantBits).putLong(occurrenceNamespace.leastSignificantBits).array()
    val hash = ByteBuffer.wrap(MessageDigest.getInstance("SHA-1").digest(namespace + name.toByteArray()))
    val high = (hash.long and 0xf000L.inv()) or 0x5000L
    val low = (hash.long and (3L shl 62).inv()) or (1L shl 63)
    return UUID(high, low).toString()
}

/** The id the next occurrence of a repeating task has. */
fun successorId(taskId: String): String = nameBasedId("successor:$taskId")

/** The id of an occurrence's link to a tag. */
fun occurrenceTagId(taskId: String, tagId: String): String = nameBasedId("tag:$taskId:$tagId")

/** A task as an occurrence is copied from, or as the copy. */
data class Occurrence(
    val id: String,
    val title: String,
    val note: String,
    val projectId: String?,
    val parentId: String?,
    /**
     * Its place among the tasks beside it. The next occurrence has none until the server places it, as no list on the
     * phone is in that order.
     */
    val position: String?,
    val deferUntil: Instant?,
    val dueAt: Instant?,
    val repeatMode: String?,
    val repeatTimeZone: String?,
    val repeatDay: Int?,
    val tagIds: Set<String>,
)

/** A task beneath one that repeats. One [leftBehind] (dropped or deleted) is not copied, nor is anything beneath it. */
data class Beneath(val task: Occurrence, val leftBehind: Boolean)

/**
 * What completing a repeating task creates: its next occurrence, then an unfinished copy of each task beneath it, to
 * any depth, moved on by as many days as the occurrence. Parents come before their children. A repeating task beneath
 * it is copied once, as its latest occurrence: the earlier ones have been done. If that one was dropped or deleted,
 * the repeat has ended and nothing is copied.
 */
fun planSuccessor(task: Occurrence, rule: RepeatRule, beneath: List<Beneath>, completedAt: Instant): List<Occurrence> {
    val next = nextOccurrence(task.deferUntil, task.dueAt, rule, completedAt)
    val occurrence = task.copy(id = successorId(task.id), position = null, deferUntil = next.deferUntil, dueAt = next.dueAt, repeatDay = next.repeatDay)
    val ids = beneath.mapTo(HashSet()) { it.task.id }
    val copied = beneath.filter { !it.leftBehind && successorId(it.task.id) !in ids }.map { it.task }.groupBy { it.parentId }

    fun copies(from: String, to: String): List<Occurrence> = copied[from].orEmpty().flatMap { child ->
        val copy = child.copy(
            id = nameBasedId("copy:$to:${child.id}"),
            parentId = to,
            projectId = task.projectId,
            deferUntil = child.deferUntil?.let { shiftDays(it, next.days, rule.zone) },
            dueAt = child.dueAt?.let { shiftDays(it, next.days, rule.zone) },
        )
        listOf(copy) + copies(child.id, copy.id)
    }
    return listOf(occurrence) + copies(task.id, occurrence.id)
}
