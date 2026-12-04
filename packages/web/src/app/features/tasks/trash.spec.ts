import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Task } from '@todo/shared';
import { harness, http, pressKey, task } from '../../testing';
import { TrashPage } from './trash.page';

async function setup(items: Task[], nextCursor: string | null = null) {
  const h = harness();
  const view = await render(TrashPage, { providers: h.providers });
  const first = http().expectOne((r) => r.url === '/api/v1/trash');
  first.flush({ items, nextCursor });
  await view.fixture.whenStable();
  return { view, user: userEvent.setup(), first };
}

const none = () => http().expectNone(() => true);

describe('TrashPage', () => {
  it('UC-WEB-07: lists the tasks in the trash', async () => {
    const { first } = await setup([task({ title: 'Old thing' }), task({ title: 'Other thing' })]);
    expect(first.request.params.get('limit')).toBe('25');
    expect(screen.getByText('Old thing')).toBeTruthy();
    expect(screen.getByText('Other thing')).toBeTruthy();
  });

  it('UC-WEB-07: says so when the trash is empty, and disables Empty trash', async () => {
    await setup([]);
    expect(screen.getByText('The trash is empty.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Empty trash' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('UC-WEB-07: Restore sends a restore request and takes the task out of the list', async () => {
    const t = task({ title: 'Bring me back' });
    const { user, view } = await setup([t]);
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    const req = http().expectOne((r) => r.method === 'POST' && r.url === `/api/v1/tasks/${t.id}/restore`);
    req.flush(t);
    await view.fixture.whenStable();
    expect(screen.queryByText('Bring me back')).toBeNull();
  });

  it('UC-WEB-07: Delete permanently opens a confirmation, and cancelling sends no request', async () => {
    const t = task({ title: 'Doomed' });
    const { user } = await setup([t]);
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    none();
    expect(screen.getByText('Doomed')).toBeTruthy();
  });

  it('UC-WEB-07: confirming Delete permanently sends the permanent delete and removes the row', async () => {
    const t = task({ title: 'Doomed' });
    const { user, view } = await setup([t]);
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'DELETE' && r.url === `/api/v1/tasks/${t.id}`));
    expect(req.request.params.get('permanent')).toBe('true');
    expect(req.request.headers.get('X-Requested-With')).toBe('todo-web');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await view.fixture.whenStable();
    expect(screen.queryByText('Doomed')).toBeNull();
  });

  it('UC-WEB-07: Empty trash opens a confirmation, and cancelling sends no request', async () => {
    const { user } = await setup([task({ title: 'A' }), task({ title: 'B' })]);
    await user.click(screen.getByRole('button', { name: 'Empty trash' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    none();
    expect(screen.getByText('A')).toBeTruthy();
  });

  it('UC-WEB-07: confirming Empty trash sends the request and clears the list', async () => {
    const { user, view } = await setup([task({ title: 'A' }), task({ title: 'B' })]);
    await user.click(screen.getByRole('button', { name: 'Empty trash' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Empty trash' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'DELETE' && r.url === '/api/v1/trash'));
    req.flush({ deleted: 2 });
    await view.fixture.whenStable();
    expect(screen.queryByText('A')).toBeNull();
    expect(screen.getByText('The trash is empty.')).toBeTruthy();
  });

  it('UC-WEB-07: Escape on a confirmation also counts as cancelling', async () => {
    const { user } = await setup([task({ title: 'A' })]);
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    await pressKey(await screen.findByRole('dialog'), 'Escape');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    none();
  });

  it('UC-WEB-07: "Load more" pages through the trash', async () => {
    const { user, view } = await setup([task({ title: 'First' })], 'c1');
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    http().expectOne((r) => r.url === '/api/v1/trash' && r.params.get('cursor') === 'c1').flush({ items: [task({ title: 'Second' })], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.getByText('Second')).toBeTruthy();
  });
  const pick = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

  it('UC-WEB-15: rows have labelled checkboxes and Restore sends one bulk restore request', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select all voided tasks on this page'));
    expect(pick(`Select Alpha`).checked).toBe(true);
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Restore' }));
    const req = http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/restore');
    expect(req.request.body).toEqual({ refs: [a.id, b.id] });
    req.flush({ restored: 2 });
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/trash').flush({ items: [], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.queryByText('Alpha')).toBeNull();
  });

  it('UC-WEB-16: bulk Delete permanently shows the count, and cancelling sends no request', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick('Select all voided tasks on this page'));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('2 tasks will be gone for good');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    none();
  });

  it('UC-WEB-16: confirming bulk Delete permanently sends one purge request', async () => {
    const a = task({ title: 'Alpha' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('1 task will be gone for good');
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/purge'));
    expect(req.request.body).toEqual({ refs: [a.id] });
    req.flush({ deleted: 1 });
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/trash').flush({ items: [], nextCursor: null });
    await view.fixture.whenStable();
  });

  it('UC-WEB-17: a failed bulk restore shows an error, keeps the selection and does not reload', async () => {
    const a = task({ title: 'Alpha' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Restore' }));
    http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/restore').flush({}, { status: 409, statusText: 'Conflict' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was changed');
    expect(pick(`Select Alpha`).checked).toBe(true);
    http().expectNone((r) => r.method === 'GET');
  });

  it('UC-WEB-13: with every row on the page selected, select-all is checked and not indeterminate', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Beta`));
    const all = pick('Select all voided tasks on this page');
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(all.getAttribute('aria-checked')).not.toBe('mixed');
  });

  it('UC-WEB-13: unticking select-all clears the selection of the page', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick('Select all voided tasks on this page'));
    await user.click(pick('Select all voided tasks on this page'));
    expect(pick(`Select Alpha`).checked).toBe(false);
    expect(pick(`Select Beta`).checked).toBe(false);
    expect(screen.queryByRole('region', { name: 'Actions for the selected tasks' })).toBeNull();
  });

  it('UC-WEB-14: Clear empties the selection and hides the bar', async () => {
    const a = task({ title: 'Alpha' });
    const { user } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(pick(`Select Alpha`).checked).toBe(false);
    expect(screen.queryByRole('region', { name: 'Actions for the selected tasks' })).toBeNull();
  });

  it('UC-WEB-17: loading the next page clears the selection and select-all covers only that page', async () => {
    const a = task({ title: 'Page one' });
    const b = task({ title: 'Page two' });
    const { user, view } = await setup([a], 'next');
    await user.click(pick(`Select Page one`));
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    http().expectOne((r) => r.url === '/api/v1/trash' && r.params.get('cursor') === 'next').flush({ items: [b], nextCursor: null });
    await view.fixture.whenStable();
    expect(pick(`Select Page one`).checked).toBe(false);
    await user.click(pick('Select all voided tasks on this page'));
    expect(pick(`Select Page two`).checked).toBe(true);
    expect(pick(`Select Page one`).checked).toBe(false);
  });

  it('UC-WEB-17: restoring a single selected task also takes it out of the selection', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select all voided tasks on this page'));
    await user.click(within(screen.getByTestId(`task-${a.number}`)).getByRole('button', { name: 'Restore' }));
    http().expectOne((r) => r.method === 'POST' && r.url === `/api/v1/tasks/${a.id}/restore`).flush(a);
    await view.fixture.whenStable();
    expect(screen.getByRole('status').textContent).toContain('1 selected');
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Restore' }));
    expect(http().expectOne((r) => r.url === '/api/v1/tasks/bulk/restore').request.body).toEqual({ refs: [b.id] });
  });

  it('UC-WEB-17: deleting a single selected task permanently also takes it out of the selection', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select all voided tasks on this page'));
    await user.click(within(screen.getByTestId(`task-${a.number}`)).getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'DELETE' && r.url === `/api/v1/tasks/${a.id}`));
    req.flush(null, { status: 204, statusText: 'No Content' });
    await view.fixture.whenStable();
    expect(screen.getByRole('status').textContent).toContain('1 selected');
  });

  it('UC-WEB-17: Empty trash also empties the selection', async () => {
    const a = task({ title: 'Alpha' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('button', { name: 'Empty trash' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Empty trash' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'DELETE' && r.url === '/api/v1/trash'));
    req.flush({ deleted: 1 });
    await view.fixture.whenStable();
    expect(screen.queryByRole('region', { name: 'Actions for the selected tasks' })).toBeNull();
  });

  it('UC-WEB-13: with only some rows selected, select-all is indeterminate and not checked', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick(`Select Alpha`));
    const all = pick('Select all voided tasks on this page');
    expect(all.indeterminate).toBe(true);
    expect(all.checked).toBe(false);
  });

  it('UC-WEB-20: the trash page has no Set status select, even with rows selected', async () => {
    const a = task({ title: 'Alpha' });
    const { user } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    expect(screen.getByRole('region', { name: 'Actions for the selected tasks' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Set status for the selected tasks' })).toBeNull();
  });

  it('UC-WEB-22: a confirmation dialog stays the small one, without the task dialog class', async () => {
    const { user } = await setup([task({ title: 'Doomed' })]);
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    await screen.findByRole('dialog');
    const pane = document.querySelector('.cdk-overlay-pane') as HTMLElement;
    expect(pane.classList.contains('todo-task-dialog')).toBe(false);
    expect(pane.style.width).not.toBe('640px');
  });

  it('UC-WEB-27: a long trashed title stays whole in the row, the checkbox name and the confirmation', async () => {
    const long = 'Responder al casero sobre el contrato de arrendamiento del departamento nuevo';
    const { user } = await setup([task({ number: 9, title: long })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText(long).classList.contains('title')).toBe(true);
    expect(within(row).getByRole('checkbox', { name: `Select ${long}` })).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: 'Delete permanently' }));
    expect(within(await screen.findByRole('dialog')).getByText((text) => text.includes(long))).toBeTruthy();
  });
});

/** Everything a person can read or have announced: page text, field values and naming attributes. */
const shown = () =>
  [
    document.body.textContent,
    ...[...document.querySelectorAll('[aria-label], [title], [placeholder], [aria-description]')].flatMap((el) =>
      ['aria-label', 'title', 'placeholder', 'aria-description'].map((a) => el.getAttribute(a)),
    ),
    ...[...document.querySelectorAll<HTMLInputElement>('input, textarea')].map((el) => el.value),
  ].join(' ');

describe('TrashPage without task numbers', () => {
  it('UC-WEB-28: no task number is shown or announced in the trash or its confirmation', async () => {
    const { user } = await setup([task({ number: 4713, title: 'Old receipt' })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByRole('checkbox', { name: 'Select Old receipt' })).toBeTruthy();
    expect(shown()).not.toContain('4713');
    await user.click(within(row).getByRole('button', { name: 'Delete permanently' }));
    await screen.findByRole('dialog');
    expect(shown()).not.toContain('4713');
  });
});

describe('TrashPage on a phone held sideways', () => {
  it('UC-WEB-29: a row keeps the full title in its name, its date, the Void tag and labelled buttons', async () => {
    const title = 'Responder al casero sobre el contrato de arrendamiento del departamento nuevo antes de fin de mes';
    await setup([task({ title, dueAt: '2999-01-01T18:00:00.000Z' })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByRole('checkbox', { name: `Select ${title}` })).toBeTruthy();
    expect(row.textContent).toContain('2999-01-01 12:00');
    expect(within(row).getByText('Void')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Restore' }).getAttribute('aria-label')).toBe('Restore');
    expect(within(row).getByRole('button', { name: 'Delete permanently' }).getAttribute('aria-label')).toBe('Delete permanently');
  });
});
