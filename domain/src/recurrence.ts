import { comparePositions } from './positions.ts';

// A repeating task repeats monthly, on a fixed schedule or a month after it is completed. Completing it creates
// its next occurrence. Defer and due dates are instants (ADR 0005), but "a month later" is a date on the calendar,
// so a rule keeps the time zone it was set in, and every client works out the same dates wherever it runs (ADR 0006).

export const RepeatMode = {
  /** On a schedule: the next occurrence falls on the anchor's day of the month, however late this one is completed. */
  fixed: 'fixed',
  /** A month after the day this occurrence is completed. */
  afterCompletion: 'after_completion',
} as const;

export type RepeatMode = (typeof RepeatMode)[keyof typeof RepeatMode];

export const repeatModes: readonly RepeatMode[] = Object.values(RepeatMode);

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export interface RepeatingDates {
  deferUntil: string | null;
  dueAt: string | null;
  repeatMode: RepeatMode;
  repeatTimeZone: string;
  /** The day of the month a fixed schedule falls on, which a shorter month moves earlier (31 Jan, 28 Feb, 31 Mar). */
  repeatDay: number | null;
}

export interface NextOccurrence {
  deferUntil: string | null;
  dueAt: string | null;
  repeatDay: number | null;
  /** How many days later the next occurrence's dates fall on the calendar, which the tasks beneath it move by too. */
  days: number;
}

/**
 * The dates of the occurrence after one completed at `completedAt`. The anchor is the due date when there is one,
 * otherwise the defer date; the other date moves with it, keeping its spacing and its time of day.
 *
 * - Fixed: the anchor's day in the first month whose occurrence is after the completion. Missed months are
 *   skipped rather than owed. A day the month does not have is its last day, and later months go back to it.
 * - After completion: a month after the day it was completed (its last day, if that month is shorter), at the
 *   anchor's time.
 *
 * With neither date, the next occurrence is deferred until a month after the day it was completed.
 */
export function nextOccurrence(task: RepeatingDates, completedAt: string): NextOccurrence {
  const zone = task.repeatTimeZone;
  const done = localTime(Date.parse(completedAt), zone);
  const anchorValue = task.dueAt ?? task.deferUntil;
  if (anchorValue === null) {
    const next = { ...monthsLater(done, 1, done.day), hour: 0, minute: 0, second: 0, millisecond: 0 };
    return { deferUntil: instantIn(next, zone), dueAt: null, repeatDay: null, days: daysBetween(done, next) };
  }

  const anchor = localTime(Date.parse(anchorValue), zone);
  let next: LocalTime;
  let repeatDay: number | null = null;
  if (task.repeatMode === RepeatMode.fixed) {
    repeatDay = scheduledDay(anchor, task.repeatDay);
    // Earlier months fall before the completion, so start from its month (or the next one, if completed early).
    let months = Math.max(1, (done.year - anchor.year) * 12 + done.month - anchor.month);
    next = { ...anchor, ...monthsLater(anchor, months, repeatDay) };
    while (Date.parse(instantIn(next, zone)) <= Date.parse(completedAt)) next = { ...anchor, ...monthsLater(anchor, ++months, repeatDay) };
  } else {
    next = { ...anchor, ...monthsLater(done, 1, done.day) };
  }

  const days = daysBetween(anchor, next);
  const anchored = instantIn(next, zone);
  return task.dueAt !== null
    ? { dueAt: anchored, deferUntil: shiftDays(task.deferUntil, days, zone), repeatDay, days }
    : { dueAt: null, deferUntil: anchored, repeatDay, days };
}

/**
 * The dates of the next `count` occurrences, if this one is completed at `completedAt` and each after it on its
 * own date, so the user can see where a schedule goes. Only a fixed schedule can look further than the next one.
 */
export function upcomingOccurrences(task: RepeatingDates, completedAt: string, count: number): NextOccurrence[] {
  const upcoming = [nextOccurrence(task, completedAt)];
  while (task.repeatMode === RepeatMode.fixed && upcoming.length < count) {
    const last = upcoming.at(-1)!;
    upcoming.push(nextOccurrence({ ...task, ...last }, (last.dueAt ?? last.deferUntil)!));
  }
  return upcoming;
}

/** The day a fixed schedule falls on: the one it remembers, unless the anchor has been moved off it since. */
function scheduledDay(anchor: LocalTime, remembered: number | null): number {
  if (remembered !== null && anchor.day === Math.min(remembered, daysInMonth(anchor.year, anchor.month))) return remembered;
  return anchor.day;
}

/** A date moved by a number of days on the calendar, keeping its time of day in the zone. */
export function shiftDays(value: string | null, days: number, zone: string): string | null {
  if (value === null) return null;
  const local = localTime(Date.parse(value), zone);
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
  return instantIn({ ...local, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }, zone);
}

interface LocalDate {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
}

interface LocalTime extends LocalDate {
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

const dayLength = 86_400_000;

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const daysBetween = (from: LocalDate, to: LocalDate) =>
  (Date.UTC(to.year, to.month - 1, to.day) - Date.UTC(from.year, from.month - 1, from.day)) / dayLength;

/** The date `count` months on, on `day` or the month's last day if it has fewer. */
function monthsLater(from: LocalDate, count: number, day: number): LocalDate {
  const total = from.year * 12 + from.month - 1 + count;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return { year, month, day: Math.min(day, daysInMonth(year, month)) };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, format);
  }
  return format;
}

function localTime(instant: number, zone: string): LocalTime {
  const parts = Object.fromEntries(formatter(zone).formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)]));
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
    millisecond: ((instant % 1000) + 1000) % 1000,
  };
}

/** How far ahead of UTC the zone's clocks are at an instant. */
function offsetAt(instant: number, zone: string): number {
  const local = localTime(instant, zone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second, local.millisecond) - instant;
}

/**
 * The instant a local time names in the zone. A time skipped when the clocks go forward is read with the offset from
 * before the change, and one that comes twice when they go back is the first.
 */
function instantIn(local: LocalTime, zone: string): string {
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second, local.millisecond);
  // The offsets a day either side are those before and after any change near the time.
  const [before, after] = [offsetAt(asUtc - dayLength, zone), offsetAt(asUtc + dayLength, zone)];
  const offset = [before, after].find((offset) => offsetAt(asUtc - offset, zone) === offset) ?? before;
  return new Date(asUtc - offset).toISOString();
}

// Ids of the rows a completion creates are worked out from the completed task, not chosen at random, so every
// device that completes the same occurrence names its successor alike, and the server can tell it already exists.

const occurrenceNamespace = '6f1d3c2a-8b4e-4f0a-9c7d-2e5b8a1f4c3d';

/** A name-based UUID (version 5, RFC 9562). */
export async function nameBasedId(name: string): Promise<string> {
  const namespace = Uint8Array.from(occurrenceNamespace.replaceAll('-', '').match(/../g)!, (byte) => parseInt(byte, 16));
  const data = new Uint8Array([...namespace, ...new TextEncoder().encode(name)]);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-1', data)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The id the next occurrence of a repeating task has. */
export const successorId = (taskId: string) => nameBasedId(`successor:${taskId}`);

/** A task as an occurrence is copied from: its own fields and tags. */
export interface OccurrenceTask {
  id: string;
  title: string;
  note: string | null;
  projectId: string | null;
  parentId: string | null;
  position: string | null;
  deferUntil: string | null;
  dueAt: string | null;
  repeatMode: RepeatMode | null;
  repeatTimeZone: string | null;
  repeatDay: number | null;
  tagIds: readonly string[];
}

/** A task beneath one that repeats. One left behind (dropped or deleted) is not copied, nor is anything beneath it. */
export type BeneathTask = OccurrenceTask & { leftBehind?: boolean };

/** A row a completion creates, with the ids of its links to its tags. */
export interface PlannedTask extends Omit<OccurrenceTask, 'tagIds'> {
  createdAt: string;
  tags: { id: string; tagId: string }[];
}

/**
 * What completing a repeating task creates: its next occurrence, just after it (at `position`) beneath the same
 * parent, with its title, note, project, tags and rule but not its flag, then an unfinished copy of each task
 * beneath it, to any depth, moved on by as many days as the occurrence. Parents come before their children.
 * A repeating task beneath it is copied once, as its latest occurrence: the earlier ones have been done. If that
 * one was dropped or deleted, the repeat has ended and nothing is copied.
 */
export async function planSuccessor(
  task: OccurrenceTask & { repeatMode: RepeatMode; repeatTimeZone: string },
  beneath: readonly BeneathTask[],
  completedAt: string,
  position: string | null,
): Promise<PlannedTask[]> {
  const next = nextOccurrence(task, completedAt);
  const zone = task.repeatTimeZone;
  const planned: PlannedTask[] = [];
  const tagsOf = async (id: string, from: OccurrenceTask) =>
    Promise.all([...new Set(from.tagIds)].sort().map(async (tagId) => ({ id: await nameBasedId(`tag:${id}:${tagId}`), tagId })));

  const id = await successorId(task.id);
  const { tagIds: _tags, ...fields } = task;
  planned.push({
    ...fields,
    id,
    position,
    createdAt: completedAt,
    deferUntil: next.deferUntil,
    dueAt: next.dueAt,
    repeatDay: next.repeatDay,
    tags: await tagsOf(id, task),
  });

  const ids = new Set(beneath.map((t) => t.id));
  const succeeded = new Set<string>();
  for (const t of beneath) if (ids.has(await successorId(t.id))) succeeded.add(t.id);

  const queue = [{ from: task.id, to: id }];
  for (let parent = queue.shift(); parent; parent = queue.shift()) {
    const children = beneath.filter((t) => t.parentId === parent.from && !succeeded.has(t.id) && !t.leftBehind).sort(comparePositions);
    for (const child of children) {
      const copyId = await nameBasedId(`copy:${parent.to}:${child.id}`);
      const { tagIds: _tags, leftBehind: _left, ...fields } = child;
      planned.push({
        ...fields,
        id: copyId,
        parentId: parent.to,
        projectId: task.projectId,
        createdAt: completedAt,
        deferUntil: shiftDays(child.deferUntil, next.days, zone),
        dueAt: shiftDays(child.dueAt, next.days, zone),
        tags: await tagsOf(copyId, child),
      });
      queue.push({ from: child.id, to: copyId });
    }
  }
  return planned;
}

/** A task as it is now, to compare with what a completion created. */
export interface CurrentTask extends OccurrenceTask {
  completedAt: string | null;
  droppedAt: string | null;
  deletedAt: string | null;
  /** True or 1 when flagged, as Postgres and SQLite store it. */
  flagged: boolean | number | null;
}

const sameInstant = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));
const sameSet = (a: readonly string[], b: readonly string[]) => new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));

/**
 * Whether the next occurrence and the tasks beneath it are still just as completing their predecessor made them,
 * so reopening the predecessor can take them away without losing anything. `current` holds the occurrence and every
 * task now beneath it. Moving the occurrence among its siblings does not count as a change.
 */
export function successorUntouched(plan: readonly PlannedTask[], current: readonly CurrentTask[]): boolean {
  if (plan.length !== current.length) return false;
  return plan.every((planned, index) => {
    const task = current.find((t) => t.id === planned.id);
    return (
      task !== undefined &&
      task.completedAt === null &&
      task.droppedAt === null &&
      task.deletedAt === null &&
      !task.flagged &&
      task.title === planned.title &&
      (task.note ?? '') === (planned.note ?? '') &&
      task.projectId === planned.projectId &&
      task.parentId === planned.parentId &&
      (index === 0 || task.position === planned.position) &&
      sameInstant(task.deferUntil, planned.deferUntil) &&
      sameInstant(task.dueAt, planned.dueAt) &&
      task.repeatMode === planned.repeatMode &&
      task.repeatTimeZone === planned.repeatTimeZone &&
      task.repeatDay === planned.repeatDay &&
      sameSet(task.tagIds, planned.tags.map((t) => t.tagId))
    );
  });
}
