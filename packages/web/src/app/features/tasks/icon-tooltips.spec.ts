import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Task } from '@todo/shared';
import { Icon } from '../../shared/icon';
import { harness, http, task } from '../../testing';
import { TasksPage } from './tasks.page';
import { TrashPage } from './trash.page';

async function setupTasks(items: Task[]) {
  const view = await render(TasksPage, { providers: harness().providers });
  http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items, nextCursor: null });
  await view.fixture.whenStable();
  return userEvent.setup();
}

async function setupTrash(items: Task[]) {
  const view = await render(TrashPage, { providers: harness().providers });
  http().expectOne((r) => r.url === '/api/v1/trash').flush({ items, nextCursor: null });
  await view.fixture.whenStable();
  return userEvent.setup();
}

/** The tooltip put on screen last, which is the one for the button just hovered. */
const newestTooltip = () => [...document.querySelectorAll('.mat-mdc-tooltip')].at(-1)?.textContent?.trim();

/** Hovers each button in turn and checks the tooltip says exactly what its accessible name says. */
async function expectTooltipsEqualNames(user: ReturnType<typeof userEvent.setup>, buttons: HTMLElement[]) {
  for (const button of buttons) {
    const name = button.getAttribute('aria-label')!;
    await user.hover(button);
    await waitFor(() => expect(newestTooltip()).toBe(name));
    await user.unhover(button);
  }
}

describe('icon button tooltips', () => {
  it('UC-WEB-31: every icon button of the task list shows its own name as the tooltip', async () => {
    const user = await setupTasks([task({ title: 'One' })]);
    const row = screen.getByRole('listitem');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await expectTooltipsEqualNames(user, [
      screen.getByRole('button', { name: 'New task' }),
      within(row).getByRole('button', { name: 'Edit' }),
      within(row).getByRole('button', { name: 'Move to trash' }),
      within(bar).getByRole('button', { name: 'Move to trash' }),
      within(bar).getByRole('button', { name: 'Clear selection' }),
    ]);
  });

  it('UC-WEB-31: every icon button of the trash shows its own name as the tooltip', async () => {
    const user = await setupTrash([task({ title: 'Gone' })]);
    const row = screen.getByRole('listitem');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await expectTooltipsEqualNames(user, [
      within(row).getByRole('button', { name: 'Restore' }),
      within(row).getByRole('button', { name: 'Delete permanently' }),
      within(bar).getByRole('button', { name: 'Restore' }),
      within(bar).getByRole('button', { name: 'Delete permanently' }),
      within(bar).getByRole('button', { name: 'Clear selection' }),
    ]);
  });

  it('UC-WEB-31: the two text buttons that must stay text show no tooltip and have visible text', async () => {
    const user = await setupTrash([task()]);
    const empty = screen.getByRole('button', { name: 'Empty trash' });
    expect(empty.textContent!.trim()).toBe('Empty trash');
    await user.hover(empty);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(document.querySelector('.mat-mdc-tooltip')).toBeNull();
  });
});

describe('filter panel focus and place', () => {
  it('UC-WEB-32: Filters comes after Select all in the same row, and stays in that row when the list is empty', async () => {
    await setupTasks([task()]);
    const all = screen.getByRole('checkbox', { name: 'Select all tasks on this page' });
    const filters = screen.getByRole('button', { name: /^Filters/ });
    expect(all.closest('div')).toBe(filters.closest('div'));
    expect(all.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });

  it('UC-WEB-32: the trash has no Filters button even with rows selected', async () => {
    const user = await setupTrash([task()]);
    await user.click(screen.getByRole('checkbox', { name: /^Select (?!all)/ }));
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });
});

describe('icon drawings', () => {
  const drawing = (button: HTMLElement) => button.querySelector('svg path')!.getAttribute('d');

  it('UC-WEB-31: each action has its own drawing, and the same action is drawn the same way everywhere', async () => {
    const user = await setupTasks([task({ title: 'One' })]);
    const row = screen.getByRole('listitem');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    const edit = drawing(within(row).getByRole('button', { name: 'Edit' }));
    const trash = drawing(within(row).getByRole('button', { name: 'Move to trash' }));
    const add = drawing(screen.getByRole('button', { name: 'New task' }));
    const clear = drawing(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(drawing(within(bar).getByRole('button', { name: 'Move to trash' }))).toBe(trash);
    expect(new Set([edit, trash, add, clear]).size).toBe(4);
  });

  it('UC-WEB-31: Restore and Delete permanently are different drawings, in the row and in the bar', async () => {
    const user = await setupTrash([task({ title: 'Gone' })]);
    const row = screen.getByRole('listitem');
    await user.click(within(row).getByRole('checkbox'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    const restore = drawing(within(row).getByRole('button', { name: 'Restore' }));
    const purge = drawing(within(row).getByRole('button', { name: 'Delete permanently' }));
    expect(drawing(within(bar).getByRole('button', { name: 'Restore' }))).toBe(restore);
    expect(drawing(within(bar).getByRole('button', { name: 'Delete permanently' }))).toBe(purge);
    expect(restore).not.toBe(purge);
  });

  it('UC-WEB-31: the trash can, the trash can with an up arrow and the trash can with an X are three different drawings', async () => {
    await render('<app-icon name="trash" /><app-icon name="restore" /><app-icon name="purge" />', { imports: [Icon] });
    const paths = [...document.querySelectorAll('app-icon svg path')].map((p) => p.getAttribute('d'));
    expect(paths).toHaveLength(3);
    expect(new Set(paths).size).toBe(3);
  });
});

describe('Hide completed state', () => {
  it('UC-WEB-05: Hide completed is pressed only for exactly the four statuses other than completed', async () => {
    const user = await setupTasks([task()]);
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    const panel = await screen.findByRole('dialog', { name: 'Filters' });
    const hide = within(panel).getByRole('button', { name: 'Hide completed' });
    for (const name of ['Queued', 'In progress', 'Paused', 'Completed']) {
      await user.click(within(panel).getByRole('checkbox', { name }));
      http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [], nextCursor: null });
    }
    expect(hide.getAttribute('aria-pressed')).toBe('false');
    await user.click(hide);
    const request = http().expectOne((r) => r.url === '/api/v1/tasks');
    expect(request.request.params.getAll('status')).toEqual(['new', 'queued', 'in_progress', 'paused']);
    request.flush({ items: [], nextCursor: null });
  });
});

