import { TextFieldModule } from '@angular/cdk/text-field';
import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { DateAdapter, MAT_DATE_FORMATS } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { CreateTaskBodySchema, TASK_STATUSES, type CreateTaskBody, type Task } from '@todo/shared';
import { dateInZone, instantInZone, timeInZone } from '../../shared/due';
import { ISO_DATE_FORMATS, ProfileZoneDateAdapter, dayFromIso, isoFromDay } from './profile-date-adapter';

/** Added to the dialog's panel so the global styles can size it: wide on desktop, full screen on a phone. */
export const TASK_DIALOG_CLASS = 'todo-task-dialog';

export interface TaskFormData {
  timeZone: string;
  task?: Task;
}

export const STATUS_LABELS: Record<(typeof TASK_STATUSES)[number], string> = {
  new: 'New',
  queued: 'Queued',
  in_progress: 'In progress',
  paused: 'Paused',
  completed: 'Completed',
};

/** A title has no line breaks: each run of them, with the spaces around it, becomes one space. */
const oneLine = (text: string): string => text.replace(/ *(?:[\r\n\u2028\u2029] *)+/g, ' ');

/** Create or edit a task. Due dates are typed in the profile timezone. */
@Component({
  selector: 'app-task-form',
  imports: [TextFieldModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatCheckboxModule, MatDatepickerModule, FormsModule],
  providers: [
    { provide: DateAdapter, useClass: ProfileZoneDateAdapter },
    { provide: MAT_DATE_FORMATS, useValue: ISO_DATE_FORMATS },
  ],
  templateUrl: './task-form.dialog.html',
  styleUrl: './task-form.dialog.scss',
})
export class TaskFormDialog {
  protected readonly data = inject<TaskFormData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<TaskFormDialog, CreateTaskBody>>(MatDialogRef);
  protected readonly statuses = TASK_STATUSES;
  protected readonly labels = STATUS_LABELS;

  protected readonly title = signal(oneLine(this.data.task?.title ?? ''));
  protected readonly notes = signal(this.data.task?.notes ?? '');
  protected readonly status = signal(this.data.task?.status ?? 'new');
  protected readonly dueDate = signal(this.data.task?.dueAt ? dateInZone(this.data.task.dueAt, this.data.timeZone) : '');
  /** The chosen day as the picker sees it; the form itself keeps the plain YYYY-MM-DD text. */
  protected readonly dueDay = computed(() => dayFromIso(this.dueDate()));
  protected readonly allDay = signal(this.data.task?.dueAllDay ?? false);
  protected readonly dueTime = signal(this.data.task?.dueAt && !this.data.task.dueAllDay ? timeInZone(this.data.task.dueAt, this.data.timeZone) : '09:00');
  protected readonly error = signal('');
  protected readonly dueError = signal('');
  private readonly dueInput = viewChild.required<ElementRef<HTMLInputElement>>('dueInput');

  /** The title wraps on screen but stays one line of text, so pasted line breaks are replaced in place. */
  protected setTitle(event: Event): void {
    const field = event.target as HTMLTextAreaElement;
    const clean = oneLine(field.value);
    if (clean !== field.value) {
      // The caret keeps its place in the text, which may now be shorter before it.
      const caret = oneLine(field.value.slice(0, field.selectionStart)).length;
      field.value = clean;
      field.setSelectionRange(caret, caret);
    }
    this.title.set(clean);
  }

  protected setDueDay(day: Date | null): void {
    this.dueDate.set(day ? isoFromDay(day) : '');
    this.dueError.set('');
  }

  protected save(): void {
    // Text that is not a real date must not be dropped silently: keep the form open and say so.
    const typed = this.dueInput().nativeElement.value.trim();
    if (typed && !dayFromIso(typed)) {
      this.dueError.set('Due date: enter a real date as YYYY-MM-DD, or clear the field.');
      return;
    }
    const date = this.dueDate();
    const body: Record<string, unknown> = {
      title: this.title(),
      notes: this.notes() || undefined,
      status: this.status(),
    };
    if (date) {
      // The API takes the date as written for all-day tasks, so midnight UTC of that date carries it.
      body['dueAt'] = this.allDay() ? `${date}T00:00:00Z` : instantInZone(date, this.dueTime() || '00:00', this.data.timeZone);
      body['dueAllDay'] = this.allDay();
    }
    const parsed = CreateTaskBodySchema.safeParse(body);
    if (!parsed.success) {
      this.error.set(parsed.error.issues.map((i) => `${i.path.join('.') || 'task'}: ${i.message}`).join('; '));
      return;
    }
    this.ref.close(parsed.data);
  }
}
