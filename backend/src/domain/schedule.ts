// ¿Está abierta la tienda ahora, según su horario y en SU zona horaria?
// Fogón opera en 3 países con zonas distintas: nunca comparamos contra la hora
// del servidor.

export type Hours = Record<string, [string, string][]>; // "1".."7" → tramos HH:MM

const DAY_INDEX: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function localClock(now: Date, timeZone: string): { isoDay: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { isoDay: DAY_INDEX[get('weekday')], minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export function isOpenAt(hours: Hours, timeZone: string, now: Date): boolean {
  const { isoDay, minutes } = localClock(now, timeZone);
  const prevDay = isoDay === 1 ? 7 : isoDay - 1;

  for (const [from, to] of hours[String(isoDay)] ?? []) {
    const a = toMin(from), b = toMin(to);
    if (a <= b ? minutes >= a && minutes < b : minutes >= a) return true; // tramo normal, o primera mitad del que cruza medianoche
  }
  // Segunda mitad de un tramo de ayer que cruzó la medianoche (ej. 20:00–02:00).
  for (const [from, to] of hours[String(prevDay)] ?? []) {
    const a = toMin(from), b = toMin(to);
    if (a > b && minutes < b) return true;
  }
  return false;
}
