import { render } from '@testing-library/angular';
import { App } from '../app';
import { harness, settle } from '../testing';

describe('height of the top bar is watched', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubObserver() {
    const calls = { observed: [] as Element[], disconnected: 0 };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(element: Element) {
          calls.observed.push(element);
        }
        unobserve() {}
        disconnect() {
          calls.disconnected += 1;
        }
      },
    );
    return calls;
  }

  it('UC-WEB-30: the top bar itself is the element watched for its height', async () => {
    const calls = stubObserver();
    const view = await render(App, { providers: harness().providers });
    await settle();
    expect(calls.observed).toEqual([view.container.querySelector('mat-toolbar')]);
  });

  it('UC-WEB-30: when the app goes away the watch stops and the measured height is dropped', async () => {
    const calls = stubObserver();
    const view = await render(App, { providers: harness().providers });
    await settle();
    document.documentElement.style.setProperty('--todo-bar', '99px');
    view.fixture.destroy();
    expect(calls.disconnected).toBeGreaterThan(0);
    expect(document.documentElement.style.getPropertyValue('--todo-bar')).toBe('');
  });
});
