import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Task } from '@todo/shared';
import { harness, http, profile, task, typeInto } from '../../testing';
import { pressKey } from '../../testing';
import { TasksPage } from './tasks.page';

async function setup(items: Task[] = [], profile = {}, nextCursor: string | null = null) {
  const h = harness({ profile });
  const view = await render(TasksPage, { providers: h.providers });
  const first = http().expectOne((r) => r.url === '/api/v1/tasks');
  first.flush({ items, nextCursor });
  await view.fixture.whenStable();
  return { h, view, user: userEvent.setup(), first };
}

/** The request is made once a dialog has closed, which takes a moment. */
const pending = (method: string, url: string) => waitFor(() => http().expectOne((r) => r.method === method && r.url === url));


/** The filters and the page size live in the panel (UC-WEB-32). */
async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Filters/ }));
  await screen.findByRole('dialog', { name: 'Filters' });
}
async function closePanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Close filters' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
async function pressHideCompleted(user: ReturnType<typeof userEvent.setup>) {
  await openPanel(user);
  await user.click(screen.getByRole('button', { name: 'Hide completed' }));
  await closePanel(user);
}

describe('TasksPage', () => {
  it('UC-WEB-05: lists tasks with title, status and due date, newest first as the API returns them', async () => {
    const newer = task({ number: 12, title: 'Newer', status: 'in_progress', dueAt: '2999-01-01T18:00:00.000Z' });
    const older = task({ number: 3, title: 'Older' });
    await setup([newer, older]);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).queryByText('#12')).toBeNull();
    expect(within(rows[0]!).getByText('Newer')).toBeTruthy();
    expect(within(rows[0]!).getByText('In progress')).toBeTruthy();
    expect(rows[0]!.textContent).toContain('2999-01-01 12:00');
    expect(within(rows[1]!).getByText('Older')).toBeTruthy();
  });

  it('UC-WEB-05: only asks for tasks outside the trash, so trashed ones never show', async () => {
    const { first } = await setup([task()]);
    expect(first.request.url).toBe('/api/v1/tasks');
  });

  it('UC-WEB-05: shows a message when there are no tasks', async () => {
    await setup([]);
    expect(screen.getByText('No tasks yet.')).toBeTruthy();
  });

  it('UC-WEB-05: filtering by status asks the API for that status', async () => {
    const { user, view } = await setup([task()]);
    await openPanel(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Queued' }));
    const req = http().expectOne((r) => r.url === '/api/v1/tasks' && r.params.get('status') === 'queued');
    req.flush({ items: [task({ title: 'Queued one', status: 'queued' })], nextCursor: null });
    await view.fixture.whenStable();
    expect(await screen.findByText('Queued one')).toBeTruthy();
  });

  it('UC-WEB-05: creating a task sends it to the API and reloads the list', async () => {
    const { user, view } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Write report');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body).toMatchObject({ title: 'Write report', status: 'new' });
    expect(create.request.headers.get('X-Requested-With')).toBe('todo-web');
    create.flush(task({ title: 'Write report' }), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/tasks').flush({ items: [task({ title: 'Write report' })], nextCursor: null });
    await view.fixture.whenStable();
    expect(await screen.findByText('Write report')).toBeTruthy();
  });

  it('UC-WEB-05: a task without a title is not sent', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('title');
    http().expectNone((r) => r.method === 'POST');
  });

  it('UC-WEB-05: a due date typed in the profile timezone is sent as that instant; all-day keeps the written date', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Timed');
    await typeInto(screen.getByLabelText(/Due date/) as HTMLInputElement, '2026-11-28');
    await typeInto(screen.getByLabelText('Due time') as HTMLInputElement, '15:30');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const timed = await pending('POST', '/api/v1/tasks');
    expect(timed.request.body).toMatchObject({ dueAt: '2026-11-28T21:30:00.000Z', dueAllDay: false });
    timed.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });

    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'All day');
    await typeInto(screen.getByLabelText(/Due date/) as HTMLInputElement, '2026-11-28');
    await user.click(screen.getByRole('checkbox', { name: 'All day' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const allDay = await pending('POST', '/api/v1/tasks');
    expect(allDay.request.body).toMatchObject({ dueAt: '2026-11-28T00:00:00Z', dueAllDay: true });
    allDay.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-05: editing a task sends the changes and reloads', async () => {
    const original = task({ title: 'Old title', notes: 'n', dueAt: '2026-11-28T21:30:00.000Z' });
    const { user } = await setup([original], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const title = await screen.findByLabelText('Title');
    expect((title as HTMLInputElement).value).toBe('Old title');
    expect((screen.getByLabelText(/Due date/) as HTMLInputElement).value).toBe('2026-11-28');
    expect((screen.getByLabelText('Due time') as HTMLInputElement).value).toBe('15:30');
    await typeInto(title as HTMLInputElement, 'New title');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const patch = await pending('PATCH', `/api/v1/tasks/${original.id}`);
    expect(patch.request.body).toMatchObject({ title: 'New title', notes: 'n', dueAt: '2026-11-28T21:30:00.000Z', dueAllDay: false });
    patch.flush({ ...original, title: 'New title' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [{ ...original, title: 'New title' }], nextCursor: null });
  });

  it('UC-WEB-05: clearing the due date of an edited task sends null', async () => {
    const original = task({ title: 'Has due', dueAt: '2026-11-28T21:30:00.000Z' });
    const { user } = await setup([original], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await typeInto((await screen.findByLabelText(/Due date/)) as HTMLInputElement, '');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const patch = await pending('PATCH', `/api/v1/tasks/${original.id}`);
    expect(patch.request.body.dueAt).toBeNull();
    patch.flush(original);
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-05: cancelling the form sends nothing', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    http().expectNone((r) => r.method === 'POST');
  });

  it('UC-WEB-05: moving a task to the trash removes it from the list', async () => {
    const a = task({ title: 'Keep' });
    const b = task({ title: 'Trash me' });
    const { user, view } = await setup([a, b]);
    const row = screen.getByText('Trash me').closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Move to trash' }));
    (await pending('DELETE', `/api/v1/tasks/${b.id}`)).flush(null, { status: 204, statusText: 'No Content' });
    await view.fixture.whenStable();
    expect(screen.queryByText('Trash me')).toBeNull();
    expect(screen.getByText('Keep')).toBeTruthy();
  });

  it('UC-WEB-05: "Load more" follows nextCursor and appends the next page', async () => {
    const { user, view } = await setup([task({ title: 'Page one' })], {}, 'cursor-1');
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    const req = http().expectOne((r) => r.url === '/api/v1/tasks' && r.params.get('cursor') === 'cursor-1');
    req.flush({ items: [task({ title: 'Page two' })], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.getByText('Page one')).toBeTruthy();
    expect(screen.getByText('Page two')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('UC-WEB-06: due dates are shown in the profile timezone, all-day tasks show only the date', async () => {
    const timed = task({ title: 'Timed', dueAt: '2999-06-01T03:30:00.000Z' });
    const allDay = task({ title: 'All day', dueAt: '2999-06-02T05:59:59.000Z', dueAllDay: true });
    await setup([timed, allDay], { timezone: 'America/Mexico_City' });
    expect(screen.getByText('Timed').closest('li')!.textContent).toContain('2999-05-31 21:30');
    const allDayRow = screen.getByText('All day').closest('li')!.textContent ?? '';
    expect(allDayRow).toContain('2999-06-01');
    expect(allDayRow).not.toMatch(/\d\d:\d\d/);
  });

  it('UC-WEB-06: overdue tasks are visibly marked, completed and future ones are not', async () => {
    const overdue = task({ title: 'Late', dueAt: '2020-01-01T00:00:00.000Z' });
    const done = task({ title: 'Done late', dueAt: '2020-01-01T00:00:00.000Z', status: 'completed' });
    const future = task({ title: 'Later', dueAt: '2999-01-01T00:00:00.000Z' });
    await setup([overdue, done, future]);
    const flagFor = (title: string) => within(screen.getByText(title).closest('li')!).queryByRole('img', { name: 'Overdue' });
    expect(flagFor('Late')).toBeTruthy();
    expect(screen.getByText('Late').closest('li')!.classList.contains('overdue')).toBe(true);
    expect(flagFor('Done late')).toBeNull();
    expect(flagFor('Later')).toBeNull();
  });

  it('UC-WEB-11: the page-size selector offers 10, 25, 50 and 100 and starts at the profile\'s pageSize', async () => {
    const { user, first } = await setup([task()], { pageSize: 50 });
    expect(first.request.params.get('limit')).toBe('50');
    await openPanel(user);
    const select = screen.getByRole('combobox', { name: 'Page size' });
    expect(select.textContent).toContain('50');
    await user.click(select);
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent?.trim());
    expect(options).toEqual(expect.arrayContaining(['10', '25', '50', '100']));
  });

  it('UC-WEB-11: changing the page size saves it to the profile, then reloads with the new size', async () => {
    const { user, view } = await setup([task()], { pageSize: 25 });
    await openPanel(user);
    await user.click(screen.getByRole('combobox', { name: 'Page size' }));
    await user.click(await screen.findByRole('option', { name: '100' }));
    const save = await pending('PATCH', '/api/v1/profile');
    expect(save.request.body).toEqual({ pageSize: 100 });
    save.flush({ ...profile, pageSize: 100 });
    const reload = http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/tasks');
    expect(reload.request.params.get('limit')).toBe('100');
    reload.flush({ items: [], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.getByRole('combobox', { name: 'Page size' }).textContent).toContain('100');
  });
  it('UC-WEB-05: several statuses can be selected and are sent as repeated status values', async () => {
    const { user, view } = await setup([task()]);
    await openPanel(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Queued' }));
    http().expectOne((r) => r.url === '/api/v1/tasks' && r.params.getAll('status')?.join() === 'queued').flush({ items: [], nextCursor: null });
    await user.click(await screen.findByRole('checkbox', { name: 'Paused' }));
    const req = http().expectOne((r) => r.url === '/api/v1/tasks' && r.params.getAll('status')?.join() === 'queued,paused');
    req.flush({ items: [task({ title: 'Either', status: 'paused' })], nextCursor: null });
    await view.fixture.whenStable();
    expect(await screen.findByText('Either')).toBeTruthy();
  });

  it('UC-WEB-05: Hide completed selects every status except completed', async () => {
    const { user } = await setup([task()]);
    await openPanel(user);
    await user.click(screen.getByRole('button', { name: 'Hide completed' }));
    const req = http().expectOne((r) => r.url === '/api/v1/tasks');
    expect(req.request.params.getAll('status')).toEqual(['new', 'queued', 'in_progress', 'paused']);
    req.flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-18: each row has a status dropdown labelled with the task number that sends only the status', async () => {
    const row = task({ number: 7, title: 'Pay rent', status: 'new' });
    const { user, view } = await setup([row]);
    await user.click(screen.getByRole('combobox', { name: 'Status of Pay rent' }));
    await user.click(await screen.findByRole('option', { name: 'In progress' }));
    const patch = await pending('PATCH', `/api/v1/tasks/${row.id}`);
    expect(patch.request.body).toEqual({ status: 'in_progress' });
    patch.flush({ ...row, status: 'in_progress' });
    await view.fixture.whenStable();
    expect(screen.getByText('Pay rent').closest('li')!.getAttribute('data-status')).toBe('in_progress');
  });

  it('UC-WEB-18: choosing the current status sends nothing', async () => {
    const row = task({ number: 8, title: 'Same', status: 'queued' });
    const { user } = await setup([row]);
    await user.click(screen.getByRole('combobox', { name: 'Status of Same' }));
    await user.click(await screen.findByRole('option', { name: 'Queued' }));
    http().expectNone((r) => r.method === 'PATCH');
  });

  it('UC-WEB-18: a row that no longer matches the status filter leaves the list and nothing refills it', async () => {
    const stay = task({ number: 21, title: 'Stays', status: 'new' });
    const leave = task({ number: 22, title: 'Leaves', status: 'new' });
    const { user, view } = await setup([stay, leave]);
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [stay, leave], nextCursor: 'more' });
    await view.fixture.whenStable();
    await user.click(screen.getByRole('combobox', { name: 'Status of Leaves' }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    (await pending('PATCH', `/api/v1/tasks/${leave.id}`)).flush({ ...leave, status: 'completed' });
    await view.fixture.whenStable();
    expect(screen.queryByText('Leaves')).toBeNull();
    expect(screen.getByText('Stays')).toBeTruthy();
    http().expectNone((r) => r.method === 'GET');
  });

  it('UC-WEB-18: after a successful change the dropdown follows the list again, not the earlier pick', async () => {
    const row = task({ number: 31, title: 'Follows', status: 'new' });
    const { user, view } = await setup([row]);
    await user.click(screen.getByRole('combobox', { name: 'Status of Follows' }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    (await pending('PATCH', `/api/v1/tasks/${row.id}`)).flush({ ...row, status: 'paused' });
    await view.fixture.whenStable();
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [{ ...row, status: 'new' }], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.getByRole('combobox', { name: 'Status of Follows' }).textContent).toContain('New');
  });

  it('UC-WEB-05: Load more keeps the same selected statuses and adds the cursor', async () => {
    const { user, view } = await setup([task()]);
    await openPanel(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Queued' }));
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [], nextCursor: null });
    await user.click(await screen.findByRole('checkbox', { name: 'Paused' }));
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [task({ title: 'First page', status: 'paused' })], nextCursor: 'c2' });
    await view.fixture.whenStable();
    await closePanel(user);
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    const req = http().expectOne((r) => r.url === '/api/v1/tasks');
    expect(req.request.params.get('cursor')).toBe('c2');
    expect(req.request.params.getAll('status')).toEqual(['queued', 'paused']);
    req.flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-18: a failed status change shows an error and the dropdown goes back to the old status', async () => {
    const row = task({ number: 9, title: 'Fails', status: 'new' });
    const { user, view } = await setup([row]);
    await user.click(screen.getByRole('combobox', { name: 'Status of Fails' }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    (await pending('PATCH', `/api/v1/tasks/${row.id}`)).flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Fails');
    expect(screen.getByRole('combobox', { name: 'Status of Fails' }).textContent).toContain('New');
  });
  const pick = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

  it('UC-WEB-13: each row has a labelled checkbox and select-all ticks exactly the rows on the page', async () => {
    const a = task({ number: 31, title: 'Alpha' });
    const b = task({ number: 32, title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick('Select Alpha'));
    expect(pick('Select Alpha').checked).toBe(true);
    expect(pick('Select Beta').checked).toBe(false);
    expect(pick('Select all tasks on this page').indeterminate).toBe(true);
    await user.click(pick('Select all tasks on this page'));
    expect(pick('Select Alpha').checked).toBe(true);
    expect(pick('Select Beta').checked).toBe(true);
    expect(pick('Select all tasks on this page').indeterminate).toBe(false);
  });

  it('UC-WEB-14: the bulk bar shows how many are selected and Move to trash sends one request with no confirmation', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Beta`));
    expect(screen.getByRole('status').textContent).toContain('2 selected');
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    const req = http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/trash');
    expect(req.request.body).toEqual({ refs: [a.id, b.id] });
    expect(screen.queryByRole('dialog')).toBeNull();
    req.flush({ trashed: 2 });
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/tasks').flush({ items: [], nextCursor: null });
    await view.fixture.whenStable();
    expect(screen.queryByRole('region', { name: 'Actions for the selected tasks' })).toBeNull();
  });

  it('UC-WEB-17: a failed bulk action shows an error, keeps the selection and does not reload', async () => {
    const a = task({ title: 'Alpha' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/trash').flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was changed');
    expect(pick(`Select Alpha`).checked).toBe(true);
    http().expectNone((r) => r.method === 'GET');
  });

  it('UC-WEB-17: the selection is cleared when the status filter or the page size changes', async () => {
    const a = task({ title: 'Alpha' });
    const { user } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [a], nextCursor: null });
    await waitFor(() => expect(pick(`Select Alpha`).checked).toBe(false));
    await user.click(pick(`Select Alpha`));
    await openPanel(user);
    await user.click(screen.getByRole('combobox', { name: 'Page size' }));
    await user.click(await screen.findByRole('option', { name: '50' }));
    http().expectOne((r) => r.method === 'PATCH' && r.url === '/api/v1/profile').flush({ ...profile, pageSize: 50 });
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [a], nextCursor: null });
    await closePanel(user);
    await waitFor(() => expect(pick(`Select Alpha`).checked).toBe(false));
  });

  it('UC-WEB-17: loading the next page clears the selection and select-all covers only that page', async () => {
    const a = task({ title: 'Page one' });
    const b = task({ title: 'Page two' });
    const { user, view } = await setup([a], {}, 'next');
    await user.click(pick(`Select Page one`));
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    http().expectOne((r) => r.url === '/api/v1/tasks' && r.params.get('cursor') === 'next').flush({ items: [b], nextCursor: null });
    await view.fixture.whenStable();
    expect(pick(`Select Page one`).checked).toBe(false);
    await user.click(pick('Select all tasks on this page'));
    expect(pick(`Select Page two`).checked).toBe(true);
    expect(pick(`Select Page one`).checked).toBe(false);
  });

  it('UC-WEB-18: a row that leaves the list after a status change is dropped from the selection', async () => {
    const stay = task({ number: 41, title: 'Stays', status: 'new' });
    const leave = task({ number: 42, title: 'Leaves', status: 'new' });
    const { user, view } = await setup([stay, leave]);
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [stay, leave], nextCursor: null });
    await view.fixture.whenStable();
    await user.click(pick('Select Stays'));
    await user.click(pick('Select Leaves'));
    await user.click(screen.getByRole('combobox', { name: 'Status of Leaves' }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    (await pending('PATCH', `/api/v1/tasks/${leave.id}`)).flush({ ...leave, status: 'completed' });
    await view.fixture.whenStable();
    expect(screen.getByRole('status').textContent).toContain('1 selected');
  });
  it('UC-WEB-19: the due date has a calendar; choosing a day fills the field and the request carries that date', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Pick a day');
    await user.click(screen.getByRole('checkbox', { name: 'All day' }));
    await user.click(screen.getByRole('button', { name: 'Open calendar' }));
    const cells = await screen.findAllByRole('gridcell');
    const cell = cells.find((c) => c.textContent?.trim() === '15')!;
    const label = within(cell).getByRole('button').getAttribute('aria-label')!; // e.g. "December 15, 2026"
    await user.click(within(cell).getByRole('button'));
    const field = document.querySelector('input[name="dueDate"]') as HTMLInputElement;
    const expected = new Date(label);
    const iso = `${expected.getFullYear()}-${String(expected.getMonth() + 1).padStart(2, '0')}-15`;
    await waitFor(() => expect(field.value).toBe(iso));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body).toMatchObject({ dueAt: `${iso}T00:00:00Z`, dueAllDay: true });
    create.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/tasks').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-19: the calendar can be opened and closed with the keyboard alone', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await screen.findByLabelText('Title');
    const toggle = screen.getByRole('button', { name: 'Open calendar' });
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('grid')).toBeTruthy();
    await pressKey(document.activeElement!, 'Escape');
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    expect(screen.getByLabelText('Title')).toBeTruthy();
  });

  it('UC-WEB-13: with every row on the page selected, select-all is checked and not indeterminate', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Beta`));
    const all = pick('Select all tasks on this page');
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(all.getAttribute('aria-checked')).not.toBe('mixed');
  });

  it('UC-WEB-13: unticking select-all clears the selection of the page', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick('Select all tasks on this page'));
    await user.click(pick('Select all tasks on this page'));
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

  it('UC-WEB-18: a row whose new status still matches the filter stays selected', async () => {
    const a = task({ number: 51, title: 'Alpha', status: 'new' });
    const b = task({ number: 52, title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select Alpha'));
    await user.click(pick('Select Beta'));
    await user.click(screen.getByRole('combobox', { name: 'Status of Alpha' }));
    await user.click(await screen.findByRole('option', { name: 'Queued' }));
    (await pending('PATCH', `/api/v1/tasks/${a.id}`)).flush({ ...a, status: 'queued' });
    await view.fixture.whenStable();
    expect(screen.getByRole('status').textContent).toContain('2 selected');
    expect(pick('Select Alpha').checked).toBe(true);
  });

  it('UC-WEB-17: after a reload the selection keeps only the rows that are still listed', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user } = await setup([a, b]);
    await user.click(pick('Select all tasks on this page'));
    await user.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    (await pending('PATCH', `/api/v1/tasks/${a.id}`)).flush(a);
    http().expectOne((r) => r.method === 'GET' && r.url === '/api/v1/tasks').flush({ items: [b], nextCursor: null });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('1 selected'));
    expect(pick(`Select Beta`).checked).toBe(true);
  });

  it('UC-WEB-17: trashing a single selected row also takes it out of the selection', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Beta`));
    await user.click(within(screen.getByTestId(`task-${a.number}`)).getByRole('button', { name: 'Move to trash' }));
    http().expectOne((r) => r.method === 'DELETE' && r.url === `/api/v1/tasks/${a.id}`).flush(null, { status: 204, statusText: 'No Content' });
    await view.fixture.whenStable();
    expect(screen.getByRole('status').textContent).toContain('1 selected');
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    await user.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    expect(http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/trash').request.body).toEqual({ refs: [b.id] });
  });

  it('UC-WEB-19: text that is not a real date blocks Save, keeps the form open and says so next to the field', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Bad date');
    const field = screen.getByLabelText(/Due date/) as HTMLInputElement;
    for (const text of ['banana', '2026-02-30']) {
      await typeInto(field, text);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Due date');
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(alert.id);
      expect(screen.getByRole('dialog')).toBeTruthy();
      http().expectNone((r) => r.method === 'POST');
    }
    await typeInto(field, '2026-11-28');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('UC-WEB-19: clearing the due date is still allowed and sends no date', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'No date');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body).not.toHaveProperty('dueAt');
    create.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-19: editing a task opens on its due date in the profile timezone, west of UTC', async () => {
    const row = task({ title: 'West', dueAt: '2026-11-28T03:30:00.000Z' });
    const { user } = await setup([row], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(((await screen.findByLabelText(/Due date/)) as HTMLInputElement).value).toBe('2026-11-27');
  });

  it('UC-WEB-19: editing a task opens on its due date in the profile timezone, east of UTC', async () => {
    const row = task({ title: 'East', dueAt: '2026-11-27T22:30:00.000Z' });
    const { user } = await setup([row], { timezone: 'Pacific/Auckland' });
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(((await screen.findByLabelText(/Due date/)) as HTMLInputElement).value).toBe('2026-11-28');
  });

  it('UC-WEB-19: with the keyboard, arrows move between days, Enter chooses one and focus returns to the toggle', async () => {
    const { user, view } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Keys');
    const field = screen.getByLabelText(/Due date/) as HTMLInputElement;
    await typeInto(field, '2026-11-28');
    await user.click(screen.getByRole('checkbox', { name: 'All day' }));
    const toggle = screen.getByRole('button', { name: 'Open calendar' });
    toggle.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('grid');
    // The calendar reads the legacy key codes: right arrow 39, down arrow 40, Enter 13.
    const press = async (key: string, keyCode: number) => {
      const grid = document.querySelector('.mat-calendar-body-active') ?? screen.getByRole('grid');
      grid.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true, cancelable: true }));
      await view.fixture.whenStable();
    };
    await press('ArrowRight', 39);
    await press('ArrowRight', 39);
    await press('ArrowDown', 40);
    const chosen = document.querySelector('.mat-calendar-body-active')!.getAttribute('aria-label')!; // e.g. "December 6, 2026"
    await press('Enter', 13);
    // Choosing happens when the key is let go.
    (document.querySelector('.mat-calendar-body-active') ?? screen.getByRole('grid')).dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    await view.fixture.whenStable();
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    const day = new Date(chosen);
    const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    expect(iso).not.toBe('2026-11-28');
    expect(field.value).toBe(iso);
    expect(document.activeElement === toggle || document.activeElement === field).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body).toMatchObject({ dueAt: `${iso}T00:00:00Z`, dueAllDay: true });
    create.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-19: a typed date is carried by the request, all day and with a time', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Typed');
    await typeInto(screen.getByLabelText(/Due date/) as HTMLInputElement, ' 2026-11-28 ');
    await typeInto(screen.getByLabelText('Due time') as HTMLInputElement, '08:00');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const timed = await pending('POST', '/api/v1/tasks');
    expect(timed.request.body).toMatchObject({ dueAt: '2026-11-28T14:00:00.000Z', dueAllDay: false });
    timed.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-19: after a bad date and Save, no request goes out even after waiting, and the form and its title stay', async () => {
    const { user, view } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Keep me');
    await typeInto(screen.getByLabelText(/Due date/) as HTMLInputElement, 'banana');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await view.fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await view.fixture.whenStable();
    http().expectNone((r) => r.method === 'POST');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Keep me');
    expect((await screen.findByRole('alert')).textContent).toContain('Due date');
  });

  it('UC-WEB-19: a due date typed with spaces around it is accepted and saved', async () => {
    const { user } = await setup([], { timezone: 'America/Mexico_City' });
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await typeInto((await screen.findByLabelText('Title')) as HTMLInputElement, 'Spaces');
    await typeInto(screen.getByLabelText(/Due date/) as HTMLInputElement, '  2026-11-28  ');
    await user.click(screen.getByRole('checkbox', { name: 'All day' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body).toMatchObject({ dueAt: '2026-11-28T00:00:00Z', dueAllDay: true });
    create.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  const SET_STATUS = 'Set status for the selected tasks';
  const bulkStatusPost = () => http().expectOne((r) => r.method === 'POST' && r.url === '/api/v1/tasks/bulk/status');
  const statusText = () => screen.getByRole('status').textContent;

  it('UC-WEB-20: the Set status select is only in the selection bar, while at least one task is selected', async () => {
    const a = task({ title: 'Alpha' });
    const { user } = await setup([a]);
    expect(screen.queryByRole('combobox', { name: SET_STATUS })).toBeNull();
    await user.click(pick(`Select Alpha`));
    const bar = screen.getByRole('region', { name: 'Actions for the selected tasks' });
    expect(within(bar).getByRole('combobox', { name: SET_STATUS })).toBeTruthy();
    await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('combobox', { name: SET_STATUS })).toBeNull();
  });

  it('UC-WEB-20: the select offers the five statuses and shows none as chosen', async () => {
    const a = task({ title: 'Alpha' });
    const { user } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const select = screen.getByRole('combobox', { name: SET_STATUS });
    expect(select.textContent).toContain('Set status');
    await user.click(select);
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent?.trim());
    expect(options).toEqual(['New', 'Queued', 'In progress', 'Paused', 'Completed']);
    expect(screen.queryAllByRole('option', { selected: true })).toHaveLength(0);
  });

  it('UC-WEB-20: choosing a status sends one request with exactly the selected ids and the status, and asks nothing first', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const c = task({ title: 'Gamma' });
    const { user } = await setup([a, b, c]);
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Gamma`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    const req = bulkStatusPost();
    expect(req.request.body).toEqual({ refs: [a.id, c.id], status: 'paused' });
    expect(screen.queryByRole('dialog')).toBeNull();
    req.flush({ updated: 2 });
  });

  it('UC-WEB-20: it works with the keyboard alone and focus comes back to the select', async () => {
    const a = task({ title: 'Alpha' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    const select = screen.getByRole('combobox', { name: SET_STATUS });
    select.focus();
    // The select reads the legacy key codes: Enter 13, down arrow 40.
    const press = async (key: string, keyCode: number) => {
      (document.activeElement ?? select).dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true, cancelable: true }));
      await view.fixture.whenStable();
    };
    await press('Enter', 13);
    await screen.findByRole('listbox');
    await press('ArrowDown', 40);
    await press('Enter', 13);
    const req = bulkStatusPost();
    expect(['new', 'queued']).toContain((req.request.body as { status: string }).status);
    req.flush({ updated: 1 });
    await view.fixture.whenStable();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: SET_STATUS })));
  });

  it('UC-WEB-20: after a status is applied the select shows none as chosen, so the same status can be picked again', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    for (let i = 0; i < 2; i += 1) {
      await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
      await user.click(await screen.findByRole('option', { name: 'Paused' }));
      bulkStatusPost().flush({ updated: 1 });
      await view.fixture.whenStable();
      expect(screen.getByRole('combobox', { name: SET_STATUS }).textContent).toContain('Set status');
    }
  });

  it('UC-WEB-21: success is announced in the status region with the server count, singular and plural, and the status label', async () => {
    const a = task({ title: 'Alpha' });
    const b = task({ title: 'Beta' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select all tasks on this page'));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'In progress' }));
    bulkStatusPost().flush({ updated: 3 });
    await view.fixture.whenStable();
    expect(statusText()).toBe('3 tasks set to In progress');
    await user.click(pick(`Select Beta`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    expect(statusText()).toBe('1 task set to Completed');
  });

  it('UC-WEB-21: the rows change where they are, with no reload and no next page, and the selection stays', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const b = task({ title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b], {}, 'more');
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    http().expectNone((r) => r.method === 'GET');
    expect(screen.getByTestId(`task-${a.number}`).getAttribute('data-status')).toBe('paused');
    expect(screen.getByRole('combobox', { name: `Status of Alpha` }).textContent).toContain('Paused');
    expect(screen.getByTestId(`task-${b.number}`).getAttribute('data-status')).toBe('new');
    expect(pick(`Select Alpha`).checked).toBe(true);
    expect(screen.getAllByTestId(/^task-/)).toHaveLength(2);
  });

  it('UC-WEB-21: with a status filter, rows whose new status no longer matches leave, drop out of the selection, and nothing refills them', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const b = task({ title: 'Beta', status: 'new' });
    const c = task({ title: 'Gamma', status: 'new' });
    const { user, view } = await setup([a, b, c]);
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [a, b, c], nextCursor: 'more' });
    await view.fixture.whenStable();
    await user.click(pick(`Select Alpha`));
    await user.click(pick(`Select Beta`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    bulkStatusPost().flush({ updated: 2 });
    await view.fixture.whenStable();
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByText('Beta')).toBeNull();
    expect(screen.getByText('Gamma')).toBeTruthy();
    expect(screen.getAllByTestId(/^task-/)).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Actions for the selected tasks' })).toBeNull();
    expect(statusText()).toBe('2 tasks set to Completed');
    http().expectNone((r) => r.method === 'GET');
  });

  it('UC-WEB-21: with a status filter, rows that still match stay and stay selected', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const b = task({ title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b]);
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [a, b], nextCursor: null });
    await view.fixture.whenStable();
    await user.click(pick('Select all tasks on this page'));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({ updated: 2 });
    await view.fixture.whenStable();
    expect(screen.getAllByTestId(/^task-/)).toHaveLength(2);
    expect(screen.getByRole('region', { name: 'Actions for the selected tasks' }).textContent).toContain('2 selected');
    expect(pick(`Select Alpha`).checked).toBe(true);
  });

  it('UC-WEB-21: when every selected row leaves, focus goes to Select all while rows remain, otherwise to the Filters button', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const b = task({ title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b]);
    await pressHideCompleted(user);
    http().expectOne((r) => r.url === '/api/v1/tasks').flush({ items: [a, b], nextCursor: null });
    await view.fixture.whenStable();
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    await waitFor(() => expect(document.activeElement).toBe(pick('Select all tasks on this page')));
    await user.click(pick('Select all tasks on this page'));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters, on' })));
  });

  it('UC-WEB-21: a failed change shows an error and leaves the rows, the selection and the announcement as they were', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was changed');
    expect(screen.getByTestId(`task-${a.number}`).getAttribute('data-status')).toBe('new');
    expect(pick(`Select Alpha`).checked).toBe(true);
    expect(statusText()).toBe('1 selected');
    http().expectNone((r) => r.method === 'GET');
  });

  it('UC-WEB-21: after a bulk change the row dropdown still changes one task, and the announcement gives way to the count', async () => {
    const a = task({ number: 71, title: 'Alpha', status: 'new' });
    const b = task({ number: 72, title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select Alpha'));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    expect(statusText()).toBe('1 task set to Paused');
    await user.click(pick('Select Beta'));
    expect(statusText()).toBe('2 selected');
    await user.click(screen.getByRole('combobox', { name: 'Status of Beta' }));
    await user.click(await screen.findByRole('option', { name: 'Queued' }));
    const patch = await pending('PATCH', `/api/v1/tasks/${b.id}`);
    expect(patch.request.body).toEqual({ status: 'queued' });
    patch.flush({ ...b, status: 'queued' });
  });

  it('UC-WEB-22: New task and Edit open the same wide dialog, sized by the task dialog class', async () => {
    const row = task({ title: 'Wide' });
    const { user } = await setup([row]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await screen.findByLabelText('Title');
    const pane = () => document.querySelector('.cdk-overlay-pane.mat-mdc-dialog-panel') as HTMLElement;
    expect(pane().classList.contains('todo-task-dialog')).toBe(true);
    expect(pane().style.width).toBe('640px');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await screen.findByLabelText('Title');
    expect(pane().classList.contains('todo-task-dialog')).toBe(true);
    expect(pane().style.width).toBe('640px');
  });

  it('UC-WEB-22: the due date and time share one row and the notes field has four rows; All day leaves the date alone in its row', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    const date = (await screen.findByLabelText(/Due date/)) as HTMLInputElement;
    const time = screen.getByLabelText('Due time') as HTMLInputElement;
    const row = date.closest('.when') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.contains(time)).toBe(true);
    expect(row.classList.contains('single')).toBe(false);
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).rows).toBe(4);
    await user.click(screen.getByRole('checkbox', { name: 'All day' }));
    expect(screen.queryByLabelText('Due time')).toBeNull();
    expect(row.classList.contains('single')).toBe(true);
  });

  it('UC-WEB-22: the title and the Cancel and Save buttons are direct parts of the dialog, outside the scrolling fields', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    const dialog = await screen.findByRole('dialog');
    const content = dialog.querySelector('mat-dialog-content')!;
    const title = dialog.querySelector('[mat-dialog-title]')!;
    const actions = dialog.querySelector('mat-dialog-actions')!;
    expect(content.contains(title)).toBe(false);
    expect(content.contains(actions)).toBe(false);
    expect(actions.contains(screen.getByRole('button', { name: 'Save' }))).toBe(true);
    expect(actions.contains(screen.getByRole('button', { name: 'Cancel' }))).toBe(true);
    expect(content.contains(screen.getByLabelText('Title'))).toBe(true);
  });

  it('UC-WEB-22: the dialog keeps its focus order, and ticking All day takes the time field out of it without losing focus', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    await screen.findByRole('dialog');
    const inOrder = (els: Element[]) => els.every((el, i) => i === 0 || !!(els[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    const controls = () => [
      screen.getByLabelText('Title'),
      screen.getByLabelText('Notes'),
      screen.getByRole('combobox', { name: /Status/ }),
      screen.getByLabelText(/Due date/),
      screen.getByRole('button', { name: 'Open calendar' }),
      ...(screen.queryByLabelText('Due time') ? [screen.getByLabelText('Due time')] : []),
      screen.getByRole('checkbox', { name: 'All day' }),
      screen.getByRole('button', { name: 'Cancel' }),
      screen.getByRole('button', { name: 'Save' }),
    ];
    expect(controls()).toHaveLength(9);
    expect(inOrder(controls())).toBe(true);
    const allDay = screen.getByRole('checkbox', { name: 'All day' });
    allDay.focus();
    await user.keyboard(' ');
    expect(screen.queryByLabelText('Due time')).toBeNull();
    expect(controls()).toHaveLength(8);
    expect(inOrder(controls())).toBe(true);
    expect(document.activeElement).toBe(allDay);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('UC-WEB-21: after a failed change the select shows none again, and the same status can be chosen again', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect(screen.getByRole('combobox', { name: SET_STATUS }).textContent).toContain('Set status');
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    const retry = bulkStatusPost();
    expect(retry.request.body).toEqual({ refs: [a.id], status: 'paused' });
    retry.flush({ updated: 1 });
  });

  it('UC-WEB-21: after a failure and a successful retry the error is gone and the success is announced', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const { user, view } = await setup([a]);
    await user.click(pick(`Select Alpha`));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect(await screen.findByRole('alert')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({ updated: 1 });
    await view.fixture.whenStable();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(statusText()).toBe('1 task set to Paused');
  });

  it('UC-WEB-21: a failing change after a success does not leave the old announcement in the status region', async () => {
    const a = task({ title: 'Alpha', status: 'new' });
    const b = task({ title: 'Beta', status: 'new' });
    const { user, view } = await setup([a, b]);
    await user.click(pick('Select all tasks on this page'));
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    bulkStatusPost().flush({ updated: 2 });
    await view.fixture.whenStable();
    expect(statusText()).toBe('2 tasks set to Paused');
    await user.click(screen.getByRole('combobox', { name: SET_STATUS }));
    await user.click(await screen.findByRole('option', { name: 'Completed' }));
    bulkStatusPost().flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was changed');
    expect(statusText()).toBe('2 selected');
  });

  const LONG = 'Responder al casero sobre el contrato de arrendamiento del departamento nuevo';

  it('UC-WEB-27: a long title stays whole in the row text and in the checkbox name, in the element that is cut to one line', async () => {
    await setup([task({ number: 7, title: LONG })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText(LONG).classList.contains('title')).toBe(true);
    expect(within(row).getByRole('checkbox', { name: `Select ${LONG}` })).toBeTruthy();
  });

  it('UC-WEB-27: Edit shows the whole title in a wrapping field with the same length limit', async () => {
    const { user } = await setup([task({ title: LONG })]);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const title = (await screen.findByLabelText('Title')) as HTMLTextAreaElement;
    expect(title.tagName).toBe('TEXTAREA');
    expect(title.value).toBe(LONG);
    expect(title.maxLength).toBe(200);
  });

  it('UC-WEB-27: Enter does not add a line break to the title', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    const title = (await screen.findByLabelText('Title')) as HTMLTextAreaElement;
    await user.type(title, 'One{Enter}two');
    expect(title.value).toBe('Onetwo');
  });

  it('UC-WEB-27: pasted line breaks become spaces in the field and in what is sent', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    const title = (await screen.findByLabelText('Title')) as HTMLTextAreaElement;
    await user.click(title);
    await user.paste('first\r\nsecond\nthird');
    expect(title.value).toBe('first second third');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const create = await pending('POST', '/api/v1/tasks');
    expect(create.request.body.title).toBe('first second third');
    create.flush(task(), { status: 201, statusText: 'Created' });
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-27: a run of line breaks and the spaces around it become one space, and other spaces stay', async () => {
    const { user } = await setup([task({ title: 'two  spaces \n\n  then \r\n next' })]);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(((await screen.findByLabelText('Title')) as HTMLTextAreaElement).value).toBe('two  spaces then next');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const patch = await waitFor(() => http().expectOne((r) => r.method === 'PATCH'));
    expect(patch.request.body.title).toBe('two  spaces then next');
    patch.flush(task());
    http().expectOne((r) => r.method === 'GET').flush({ items: [], nextCursor: null });
  });

  it('UC-WEB-27: after pasting line breaks into the middle of a title, the caret stays right after the pasted text', async () => {
    const { user } = await setup([]);
    await user.click(screen.getByRole('button', { name: 'New task' }));
    const title = (await screen.findByLabelText('Title')) as HTMLTextAreaElement;
    await user.type(title, 'abcdef');
    title.setSelectionRange(3, 3);
    await user.paste('x\ny');
    expect(title.value).toBe('abcx ydef');
    expect(title.selectionStart).toBe('abcx y'.length);
    expect(title.selectionEnd).toBe('abcx y'.length);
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

describe('TasksPage without task numbers', () => {
  it('UC-WEB-28: no task number is shown or announced in the list or the Edit dialog', async () => {
    const { user } = await setup([task({ number: 4711, title: 'Pay rent' })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByRole('checkbox', { name: 'Select Pay rent' })).toBeTruthy();
    expect(within(row).getByRole('combobox', { name: 'Status of Pay rent' })).toBeTruthy();
    expect(shown()).not.toContain('4711');
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    await screen.findByRole('dialog');
    expect(shown()).not.toContain('4711');
  });

  it('UC-WEB-28: a failed status change names the task by its title, without its number', async () => {
    const t = task({ number: 4712, title: 'Water plants', status: 'new' });
    const { user, view } = await setup([t]);
    await user.click(screen.getByRole('combobox', { name: 'Status of Water plants' }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    (await pending('PATCH', `/api/v1/tasks/${t.id}`)).flush({}, { status: 500, statusText: 'Server Error' });
    await view.fixture.whenStable();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not change the status of Water plants.');
    expect(shown()).not.toContain('4712');
  });
});

describe('TasksPage on a phone held sideways', () => {
  const LONG_TITLE = 'Responder al casero sobre el contrato de arrendamiento del departamento nuevo antes de fin de mes';

  it('UC-WEB-29: an overdue row with a long title keeps the full title in its names, its date and mark, and labelled buttons', async () => {
    await setup([task({ title: LONG_TITLE, dueAt: '2020-01-01T18:00:00.000Z' })]);
    const row = screen.getByRole('listitem');
    expect(within(row).getByRole('checkbox', { name: `Select ${LONG_TITLE}` })).toBeTruthy();
    expect(within(row).getByRole('combobox', { name: `Status of ${LONG_TITLE}` })).toBeTruthy();
    expect(row.textContent).toContain('2020-01-01 12:00');
    expect(within(row).getByRole('img', { name: 'Overdue' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Edit' }).getAttribute('aria-label')).toBe('Edit');
    expect(within(row).getByRole('button', { name: 'Move to trash' }).getAttribute('aria-label')).toBe('Move to trash');
  });

  it('UC-WEB-29: a row without a due date is marked so its title can be centred, and a dated row is not', async () => {
    await setup([task({ title: 'Undated' }), task({ title: 'Dated', dueAt: '2999-01-01T18:00:00.000Z' })]);
    const [undated, dated] = screen.getAllByRole('listitem');
    expect(undated!.classList.contains('no-due')).toBe(true);
    expect(dated!.classList.contains('no-due')).toBe(false);
  });
});
