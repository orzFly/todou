/**
 * happy-dom's ResizeObserver never calls back, so a held landing (T-527) can
 * only be watched through one the test fires by hand.
 */
export class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }
  unobserved: Element[] = [];
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve(el: Element) {
    this.unobserved.push(el);
  }
  disconnect() {
    this.disconnected = true;
  }
  fire() {
    // The real one never fires past disconnect().
    if (this.disconnected) return;
    this.callback([], this as unknown as ResizeObserver);
  }
  /** One callback with an entry for each target, for a callback that reads them. */
  fireFor(targets: readonly Element[]) {
    if (this.disconnected) return;
    this.callback(
      targets.map((target) => ({ target }) as ResizeObserverEntry),
      this as unknown as ResizeObserver,
    );
  }
}

/** Every resize of the page that a live hold would hear. */
export function resizePage(): void {
  for (const observer of FakeResizeObserver.instances) {
    if (observer.observed.includes(document.body)) observer.fire();
  }
}
