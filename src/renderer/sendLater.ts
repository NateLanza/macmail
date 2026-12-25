/**
 * When a message goes that is sent later. The time that the user chooses is a moment: a clock that
 * is set, another time zone or summer time change how it is shown, and not when it is.
 */

/** What the user has to know before they rely on it. */
export const laterNote = 'This works only while the Mac is awake and MacMail is open.';

export const passedText = 'That time has passed. Choose another one.';

export interface LaterChoice {
  label: string;
  at: number;
}

const eveningHour = 18;
const lastHourForEvening = 17;
const morningHour = 8;

/** The times that are offered by name. */
export function laterChoices(now: number): LaterChoice[] {
  const date = new Date(now);
  const at = (days: number, hour: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, hour).getTime();
  const evening = { label: 'This Evening', at: at(0, eveningHour) };
  return [
    ...(date.getHours() < lastHourForEvening ? [evening] : []),
    { label: 'Tomorrow Morning', at: at(1, morningHour) },
  ];
}

/** Such as "on Friday at 08:00", and with the date when it is further away than a week. */
export function laterWords(time: number, now: number, locale?: string): string {
  const [day, today] = [new Date(time), new Date(now)].map((one) =>
    Date.UTC(one.getFullYear(), one.getMonth(), one.getDate()),
  ) as [number, number];
  const days = (day - today) / 86_400_000;
  const date = new Date(time);
  const clock = date.toLocaleTimeString(locale, { timeStyle: 'short' });
  if (days === 0) return `today at ${clock}`;
  if (days > 0 && days < 7) {
    return `on ${date.toLocaleDateString(locale, { weekday: 'long' })} at ${clock}`;
  }
  return `on ${date.toLocaleDateString(locale, { dateStyle: 'long' })} at ${clock}`;
}

const digits = (value: number, length = 2) => String(value).padStart(length, '0');

/** What the two fields of the dialog hold for a time. */
export function toFields(time: number): { day: string; clock: string } {
  const date = new Date(time);
  const day = [
    digits(date.getFullYear(), 4),
    digits(date.getMonth() + 1),
    digits(date.getDate()),
  ].join('-');
  return { day, clock: `${digits(date.getHours())}:${digits(date.getMinutes())}` };
}

/** Undefined while a field is not filled in. An hour that summer time skips is the one after it. */
export function readFields(day: string, clock: string): number | undefined {
  const time = new Date(`${day}T${clock}`).getTime();
  return Number.isNaN(time) ? undefined : time;
}
