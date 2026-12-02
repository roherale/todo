import { Injectable, inject } from '@angular/core';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MAT_NATIVE_DATE_FORMATS, NativeDateAdapter, type MatDateFormats } from '@angular/material/core';
import { dateInZone } from '../../shared/due';

/** The marker the date input uses, so only that field is written as YYYY-MM-DD. */
export const ISO_INPUT = 'iso-date';

export const ISO_DATE_FORMATS: MatDateFormats = {
  parse: { dateInput: ISO_INPUT },
  display: { ...MAT_NATIVE_DATE_FORMATS.display, dateInput: ISO_INPUT },
};

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Turns "2026-11-28" into that calendar day, or null when it is not a real date. */
export function dayFromIso(text: string): Date | null {
  const match = ISO.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export function isoFromDay(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * A calendar of plain days: the date picker shows and returns calendar days, and "today" is the day it
 * is in the profile timezone, which is not always the day it is in the browser's.
 */
@Injectable()
export class ProfileZoneDateAdapter extends NativeDateAdapter {
  private readonly timeZone = inject<{ timeZone: string }>(MAT_DIALOG_DATA).timeZone;

  override today(): Date {
    return dayFromIso(dateInZone(new Date().toISOString(), this.timeZone)) ?? super.today();
  }

  override parse(value: unknown): Date | null {
    if (typeof value !== 'string' || value.trim() === '') return null;
    return dayFromIso(value.trim()) ?? this.invalid();
  }

  override format(date: Date, displayFormat: object): string {
    return (displayFormat as unknown) === ISO_INPUT ? isoFromDay(date) : super.format(date, displayFormat);
  }
}
