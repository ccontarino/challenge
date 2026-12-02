import { describe, it, expect } from 'vitest';
import { isOpenAt, type Hours } from '../src/domain/schedule.js';

const everyDay = (from: string, to: string): Hours =>
  Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), [[from, to]]])) as Hours;

describe('horario en la zona de la tienda', () => {
  // 2026-12-02 (miércoles) 15:00 UTC = 12:00 en Buenos Aires = 10:00 en Bogotá = 09:00 en Ciudad de México
  const now = new Date('2026-12-02T15:00:00Z');

  it('usa la hora local de cada tienda, no la del servidor', () => {
    const h = everyDay('09:30', '22:00');
    expect(isOpenAt(h, 'America/Argentina/Buenos_Aires', now)).toBe(true);
    expect(isOpenAt(h, 'America/Bogota', now)).toBe(true);
    expect(isOpenAt(h, 'America/Mexico_City', now)).toBe(false); // 09:00 < 09:30
  });

  it('el límite de cierre es exclusivo', () => {
    const h = everyDay('08:00', '12:00');
    expect(isOpenAt(h, 'America/Argentina/Buenos_Aires', now)).toBe(false);
  });

  it('un tramo que cruza medianoche cuenta del lado del día siguiente', () => {
    const h: Hours = { '2': [['20:00', '02:00']] }; // martes 20:00 a miércoles 02:00
    const wed0130 = new Date('2026-12-02T04:30:00Z'); // 01:30 miércoles en BA
    const wed0230 = new Date('2026-12-02T05:30:00Z');
    expect(isOpenAt(h, 'America/Argentina/Buenos_Aires', wed0130)).toBe(true);
    expect(isOpenAt(h, 'America/Argentina/Buenos_Aires', wed0230)).toBe(false);
  });

  it('día sin tramos = cerrado', () => {
    expect(isOpenAt({}, 'America/Bogota', now)).toBe(false);
  });
});
