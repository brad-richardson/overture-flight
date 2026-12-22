import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/collision.js', () => ({}));

/** Just enough of a page for a notice with two buttons */
class FakeElement {
  id = '';
  textContent = '';
  children: (FakeElement | string)[] = [];
  parent: FakeElement | null = null;
  private onClick = (): void => {};
  setAttribute(): void {}
  addEventListener(_type: string, listener: () => void): void { this.onClick = listener; }
  append(child: FakeElement | string): void {
    this.children.push(child);
    if (child instanceof FakeElement) child.parent = this;
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
  }
  click(): void { this.onClick(); }
}

let body: FakeElement;
let ui: typeof import('../src/ui.js');
const notices = () => body.children as FakeElement[];
const texts = () => notices().map(notice => notice.children[0]);
const press = (label: string) =>
  (notices()[0].children as FakeElement[]).find(child => child.textContent === label)!.click();

describe('reload notice', () => {
  const reload = vi.fn();

  beforeEach(async () => {
    body = new FakeElement();
    vi.stubGlobal('document', {
      body,
      createElement: () => new FakeElement(),
      getElementById: (id: string) => notices().find(element => element.id === id) ?? null,
    });
    vi.stubGlobal('location', { reload });
    vi.resetModules();
    ui = await import('../src/ui.js');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('says once that there are no buildings, and stays away after Close', () => {
    ui.showNoBuildingsNotice();
    ui.showNoBuildingsNotice();
    expect(texts()).toEqual(['The buildings can\'t load.']);
    press('Close');
    ui.showNoBuildingsNotice();
    expect(texts()).toEqual([]);
  });

  it('still says that the graphics stopped, after Close or over another notice', () => {
    ui.showNoBuildingsNotice();
    ui.showGraphicsLostNotice();
    expect(texts()).toEqual(['The graphics stopped working.']);
    press('Reload');
    expect(reload).toHaveBeenCalledOnce();
    press('Close');
    expect(texts()).toEqual([]);
    ui.showGraphicsLostNotice();
    expect(texts()).toEqual(['The graphics stopped working.']);
  });

  it('keeps the graphics notice when the buildings fail later', () => {
    ui.showGraphicsLostNotice();
    ui.showNoBuildingsNotice();
    expect(texts()).toEqual(['The graphics stopped working.']);
  });
});
