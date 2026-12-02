import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { ProfileZoneDateAdapter, dayFromIso, isoFromDay } from './profile-date-adapter';

function adapter(timeZone: string): ProfileZoneDateAdapter {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [{ provide: MAT_DIALOG_DATA, useValue: { timeZone } }] });
  return TestBed.runInInjectionContext(() => new ProfileZoneDateAdapter());
}

describe('ProfileZoneDateAdapter', () => {
  afterEach(() => vi.useRealTimers());

  it('UC-WEB-19: "today" is the day it is in the profile timezone, west of UTC near midnight', () => {
    // 03:30 UTC on the 28th is still the evening of the 27th in Mexico City.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T03:30:00Z'));
    expect(isoFromDay(adapter('America/Mexico_City').today())).toBe('2026-11-27');
  });

  it('UC-WEB-19: "today" is the day it is in the profile timezone, east of UTC near midnight', () => {
    // 22:30 UTC on the 27th is already the morning of the 28th in Madrid... and the 28th in Auckland.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T22:30:00Z'));
    expect(isoFromDay(adapter('Pacific/Auckland').today())).toBe('2026-11-28');
    expect(isoFromDay(adapter('America/Mexico_City').today())).toBe('2026-11-27');
  });

  it('UC-WEB-19: typed text is read as a plain YYYY-MM-DD day, and anything else is invalid', () => {
    const a = adapter('Europe/Madrid');
    expect(isoFromDay(a.parse('2026-02-28')!)).toBe('2026-02-28');
    expect(a.parse('')).toBeNull();
    expect(a.isValid(a.parse('2026-02-30')!)).toBe(false);
    expect(a.isValid(a.parse('28/02/2026')!)).toBe(false);
  });

  it('UC-WEB-19: the input shows the day as YYYY-MM-DD and the calendar labels keep their own format', () => {
    const a = adapter('Europe/Madrid');
    const day = dayFromIso('2026-11-28')!;
    expect(a.format(day, 'iso-date' as unknown as object)).toBe('2026-11-28');
    expect(a.format(day, { year: 'numeric', month: 'long', day: 'numeric' })).toContain('2026');
    expect(a.format(day, { year: 'numeric', month: 'long', day: 'numeric' })).not.toBe('2026-11-28');
  });

  it('UC-WEB-19: text with anything around the date, or a short year, is invalid; surrounding spaces are allowed', () => {
    const a = adapter('Europe/Madrid');
    for (const text of ['x2026-11-28', '2026-11-28abc', '26-11-28']) expect(a.isValid(a.parse(text)!)).toBe(false);
    expect(isoFromDay(a.parse(' 2026-11-28 ')!)).toBe('2026-11-28');
  });

  it('UC-WEB-19: a year with fewer or more than four digits is invalid', () => {
    const a = adapter('Europe/Madrid');
    for (const text of ['126-11-28', '02026-11-28']) expect(a.isValid(a.parse(text)!)).toBe(false);
  });
});
