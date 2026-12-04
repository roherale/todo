import { render } from '@testing-library/angular';
import { App } from '../app';
import { harness, settle } from '../testing';

describe('height of the top bar', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('UC-WEB-30: what sticks under the top bar follows its real height, also when the bar wraps', async () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const view = await render(App, { providers: harness().providers });
    await settle();
    const bar = view.container.querySelector('mat-toolbar') as HTMLElement;
    const offset = () => document.documentElement.style.getPropertyValue('--todo-bar');
    for (const height of [64, 100]) {
      Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: height });
      resized();
      expect(offset()).toBe(`${height}px`);
    }
  });
});
