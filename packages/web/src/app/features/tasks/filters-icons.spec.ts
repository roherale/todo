import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Task } from '@todo/shared';
import { harness, http, pressKey, settle, task } from '../../testing';
import { TasksPage } from './tasks.page';
import { TrashPage } from './trash.page';

async function setup(items: Task[] = []) {
  const view = await render(TasksPage, { providers: harness().providers });
  http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items, nextCursor: null });
  await view.fixture.whenStable();
  return { view, user: userEvent.setup() };
}

async function setupTrash(items: Task[]) {
  const view = await render(TrashPage, { providers: harness().providers });
  http().expectOne((r) => r.url === '/api/v1/trash').flush({ items, nextCursor: null });
  await view.fixture.whenStable();
  return { view, user: userEvent.setup() };
}

const filters = () => screen.getByRole('button', { name: /^Filters(, on)?$/, hidden: true });
const listRequest = () => http().expectOne((r) => r.url === '/api/v1/tasks');
const checkbox = (dialog: HTMLElement, name: string) => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement;
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(filters());
  return screen.findByRole('dialog', { name: 'Filters' });
}

/** Answers the list request a filter change makes, and returns the statuses it asked for. */
async function answer(items: Task[] = []) {
  const request = listRequest();
  request.flush({ items, nextCursor: null });
  await settle();
  return request.request.params.getAll('status') ?? [];
}

describe('filter panel', () => {
  it('UC-WEB-32: the Filters button opens a panel with the five status checkboxes, Hide completed, Show all statuses and the page size', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    const names = within(panel).getAllByRole('checkbox').map((c) => c.closest('mat-checkbox')!.textContent!.trim());
    expect(names).toEqual(['New', 'Queued', 'In progress', 'Paused', 'Completed']);
    expect(within(panel).getByRole('button', { name: 'Hide completed' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Show all statuses' })).toBeTruthy();
    expect(within(panel).getByRole('combobox', { name: 'Page size' })).toBeTruthy();
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));
  });

  it('UC-WEB-05: several statuses can be ticked, each change applies at once, and with none ticked all show', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'Paused'));
    expect(await answer([task()])).toEqual(['paused']);
    await user.click(checkbox(panel, 'New'));
    expect(await answer([task()])).toEqual(['new', 'paused']);
    await user.click(checkbox(panel, 'New'));
    expect(await answer([task()])).toEqual(['paused']);
    await user.click(checkbox(panel, 'Paused'));
    expect(await answer([task()])).toEqual([]);
  });

  it('UC-WEB-05: pressing Hide completed again returns to showing all statuses', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    const hide = within(panel).getByRole('button', { name: 'Hide completed' });
    await user.click(hide);
    expect(await answer([task()])).toEqual(['new', 'queued', 'in_progress', 'paused']);
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    expect(checkbox(panel, 'Completed').checked).toBe(false);
    await user.click(hide);
    expect(await answer([task()])).toEqual([]);
    expect(hide.getAttribute('aria-pressed')).toBe('false');
  });

  it('UC-WEB-32: Show all statuses unticks every status', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'Queued'));
    await answer([task()]);
    await user.click(within(panel).getByRole('button', { name: 'Show all statuses' }));
    expect(await answer([task()])).toEqual([]);
    expect(within(panel).getAllByRole('checkbox').every((c) => !(c as HTMLInputElement).checked)).toBe(true);
  });

  it('UC-WEB-11: the page-size selector is in the filter panel', async () => {
    const { user } = await setup([task()]);
    expect(screen.queryByRole('combobox', { name: 'Page size' })).toBeNull();
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole('combobox', { name: 'Page size' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent!.trim())).toEqual(['10', '25', '50', '100']);
  });

  for (const [way, close] of [
    ['Escape', async () => pressKey(screen.getByRole('dialog'), 'Escape')],
    ['Close filters', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Close filters' }))],
    ['a click outside', async (user: ReturnType<typeof userEvent.setup>) => user.click(document.querySelector('.cdk-overlay-backdrop')!)],
  ] as const) {
    it(`UC-WEB-32: ${way} closes the panel and focus returns to Filters`, async () => {
      const { user } = await setup([task()]);
      await openPanel(user);
      await close(user);
      await gone();
      await waitFor(() => expect(document.activeElement).toBe(filters()));
    });
  }

  it('UC-WEB-32: the button is named "Filters, on" and filled only while a status filter is active, with no count text', async () => {
    const { user } = await setup([task()]);
    expect(filters().getAttribute('aria-label')).toBe('Filters');
    expect(filters().classList.contains('active')).toBe(false);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'New'));
    await answer([task()]);
    await user.click(within(panel).getByRole('button', { name: 'Close filters' }));
    await gone();
    expect(filters().getAttribute('aria-label')).toBe('Filters, on');
    expect(filters().classList.contains('active')).toBe(true);
    expect(filters().parentElement!.textContent!.trim()).toBe('Select all on this page');
  });

  it('UC-WEB-32: a filter that matches nothing says so and keeps the button, so it can be undone', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'Paused'));
    await answer([]);
    expect(screen.getByText('No tasks match the filter.')).toBeTruthy();
    expect(filters()).toBeTruthy();
    await user.click(checkbox(panel, 'Paused'));
    await answer([]);
    expect(screen.getByText('No tasks yet.')).toBeTruthy();
  });

  it('UC-WEB-32: the trash has no Filters button', async () => {
    await setupTrash([task()]);
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });

  it('UC-WEB-20: when every selected row leaves and no row remains, focus moves to the Filters button', async () => {
    const row = task({ status: 'new' });
    const { user, view } = await setup([row]);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'New'));
    await answer([row]);
    await user.click(within(panel).getByRole('button', { name: 'Close filters' }));
    await gone();
    await user.click(screen.getByRole('checkbox', { name: `Select ${row.title}` }));
    await user.click(screen.getByRole('combobox', { name: 'Set status for the selected tasks' }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    http().expectOne((r) => r.url === '/api/v1/tasks/bulk/status').flush({ updated: 1 });
    await view.fixture.whenStable();
    await waitFor(() => expect(document.activeElement).toBe(filters()));
  });
});

/** The text of the tooltip that is showing for a button. */
const tooltip = () => document.querySelector('.mat-mdc-tooltip')?.textContent?.trim();

async function expectIconButton(button: HTMLElement, name: string) {
  expect(button.getAttribute('aria-label')).toBe(name);
  expect(button.textContent!.trim()).toBe('');
  expect(button.querySelector('svg path')!.getAttribute('d')).toBeTruthy();
}

describe('icon buttons', () => {
  it('UC-WEB-31: row and page actions in the task list are drawn icons named by their action', async () => {
    const { user } = await setup([task({ title: 'One' })]);
    const row = screen.getByRole('listitem');
    for (const name of ['Edit', 'Move to trash']) await expectIconButton(within(row).getByRole('button', { name }), name);
    await expectIconButton(screen.getByRole('button', { name: 'New task' }), 'New task');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    for (const name of ['Move to trash', 'Clear selection']) await expectIconButton(within(bar).getByRole('button', { name }), name);
    expect(within(bar).getByRole('combobox', { name: 'Set status for the selected tasks' }).textContent).toContain('Set status');
  });

  it('UC-WEB-31: trash actions are drawn icons, Empty trash stays text, and Delete permanently still asks first', async () => {
    const { user } = await setupTrash([task({ title: 'Gone' })]);
    const row = screen.getByRole('listitem');
    for (const name of ['Restore', 'Delete permanently']) await expectIconButton(within(row).getByRole('button', { name }), name);
    expect(screen.getByRole('button', { name: 'Empty trash' }).textContent!.trim()).toBe('Empty trash');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    for (const name of ['Restore', 'Delete permanently', 'Clear selection']) await expectIconButton(within(bar).getByRole('button', { name }), name);
    await user.click(within(row).getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Delete permanently' }).textContent!.trim()).toBe('Delete permanently');
    http().expectNone(() => true);
  });

  it('UC-WEB-31: the tooltip repeats the name on mouse hover', async () => {
    const { user } = await setup([task()]);
    await user.hover(screen.getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(tooltip()).toBe('Edit'));
  });

  it('UC-WEB-31: the tooltip repeats the name on keyboard focus', async () => {
    const { user } = await setup([task()]);
    const edit = screen.getByRole('button', { name: 'Edit' });
    screen.getByRole('combobox', { name: /^Status of/ }).focus();
    await user.tab();
    expect(document.activeElement).toBe(edit);
    await waitFor(() => expect(tooltip()).toBe('Edit'));
  });
});

describe('filter panel focus', () => {
  for (const [way, close] of [
    ['Escape', async () => pressKey(screen.getByRole('dialog'), 'Escape')],
    ['Close filters', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Close filters' }))],
    ['a click outside', async (user: ReturnType<typeof userEvent.setup>) => user.click(document.querySelector('.cdk-overlay-backdrop')!)],
  ] as const) {
    it(`UC-WEB-32: ${way} focuses Filters even when the click that opened the panel never focused it`, async () => {
      const { user } = await setup([task()]);
      // As in browsers that do not focus a clicked button: the click arrives while the body has focus.
      (document.activeElement as HTMLElement | null)?.blur();
      filters().click();
      await screen.findByRole('dialog', { name: 'Filters' });
      await close(user);
      await gone();
      await waitFor(() => expect(document.activeElement).toBe(filters()));
    });
  }

  it('UC-WEB-32: opening puts focus on the first status checkbox, with no tooltip popping up', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    await waitFor(() => expect(document.activeElement).toBe(checkbox(panel, 'New')));
    expect([...document.querySelectorAll('.mat-mdc-tooltip')].map((t) => t.textContent!.trim())).not.toContain('Close filters');
  });

  it('UC-WEB-32: Show all statuses keeps focus inside the panel after it has nothing left to do', async () => {
    const { user } = await setup([task()]);
    const panel = await openPanel(user);
    await user.click(checkbox(panel, 'New'));
    await answer([task()]);
    const all = within(panel).getByRole('button', { name: 'Show all statuses' });
    all.focus();
    await user.keyboard('{Enter}');
    expect(await answer([task()])).toEqual([]);
    expect(all.getAttribute('aria-disabled')).toBe('true');
    expect(all.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(all);
    await user.keyboard('{Enter}');
    http().expectNone((r) => r.url === '/api/v1/tasks');
  });
});
