-- How a task repeats, or null when it does not. Completing it creates its next
-- occurrence: 'fixed' on its schedule, 'after_completion' a month after the
-- day it was completed (see domain/src/recurrence.ts).
ALTER TABLE tasks ADD COLUMN repeat_mode text CHECK (repeat_mode IN ('fixed', 'after_completion'));
-- The IANA time zone the rule was set in. A month later is a date on the
-- calendar, so every client works the next dates out in this zone.
ALTER TABLE tasks ADD COLUMN repeat_time_zone text;
-- The day of the month a fixed schedule falls on, kept when a shorter month
-- moves an occurrence to its last day (31 Jan, 28 Feb, 31 Mar).
ALTER TABLE tasks ADD COLUMN repeat_day smallint CHECK (repeat_day BETWEEN 1 AND 31);
ALTER TABLE tasks ADD CONSTRAINT tasks_repeat_has_zone CHECK (repeat_mode IS NULL OR repeat_time_zone IS NOT NULL);
