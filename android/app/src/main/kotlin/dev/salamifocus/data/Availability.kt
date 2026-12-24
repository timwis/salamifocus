package dev.salamifocus.data

import java.time.Instant

// Whether a task can be worked on now is worked out here from current state and the clock, never stored, so it is
// right offline and a deferred task comes back by itself. This repeats domain/src/availability.ts, and fixtures/
// holds the two to the same behaviour.

/** Why an unfinished task cannot be worked on now. */
enum class Unavailable {
    /** Waiting on an unfinished task beneath it. */
    BLOCKED,

    /** Deferred, by its own defer date, an unfinished task it is beneath or its project, until a time still to come. */
    DEFERRED,

    /** In a paused project. */
    PAUSED,
}

/** Why an unfinished task cannot be worked on at [now], in the order they are shown; empty when it is available. */
fun unavailability(unfinishedChildren: Long, deferredUntil: Instant?, projectStatus: String?, now: Instant): List<Unavailable> =
    listOfNotNull(
        Unavailable.BLOCKED.takeIf { unfinishedChildren > 0 },
        Unavailable.DEFERRED.takeIf { deferredUntil != null && deferredUntil > now },
        Unavailable.PAUSED.takeIf { projectStatus == "paused" },
    )

/**
 * SQL for the latest ("max") or earliest ("min") of a date column among a task (aliased t), the unfinished tasks it
 * is beneath and its project. UNION stops at a cycle.
 */
private fun inheritedDate(column: String, pick: String) =
    "(WITH RECURSIVE up(id, parent_id, value) AS (SELECT t.id, t.parent_id, t.$column " +
        "UNION SELECT p.id, p.parent_id, CASE WHEN p.completed_at IS NULL THEN p.$column END FROM tasks p JOIN up ON p.id = up.parent_id) " +
        "SELECT $pick(value) FROM (SELECT value FROM up UNION ALL SELECT pr.$column FROM projects pr WHERE pr.id = t.project_id) AS inherited)"

/** The latest defer date among a task (aliased t) and what it is in, all of which defer it. */
val DEFERRED_UNTIL = inheritedDate("defer_until", "max")

/** The earliest due date among a task (aliased t) and what it is in, since it must be done before them. */
val DUE_BY = inheritedDate("due_at", "min")

/** How many of the tasks beneath a task (aliased t) are still to do. */
const val UNFINISHED_CHILDREN =
    "(SELECT count(*) FROM tasks c WHERE c.parent_id = t.id AND c.completed_at IS NULL AND c.dropped_at IS NULL AND c.deleted_at IS NULL)"

/** The drop date in effect for a task (aliased t): its own, that of a task it is beneath or its project's. */
private const val DROPPED_AT =
    "(WITH RECURSIVE up(id, parent_id, value) AS (SELECT t.id, t.parent_id, t.dropped_at " +
        "UNION SELECT p.id, p.parent_id, p.dropped_at FROM tasks p JOIN up ON p.id = up.parent_id) SELECT min(value) FROM " +
        "(SELECT value FROM up UNION ALL SELECT pr.dropped_at FROM projects pr WHERE pr.id = t.project_id) AS inherited)"

/** Holds for a task (aliased t) that is not deleted, completed or dropped: work still to do. */
const val OPEN = "t.deleted_at IS NULL AND t.completed_at IS NULL AND $DROPPED_AT IS NULL"
