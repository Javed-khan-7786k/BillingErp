import { describe, expect, it } from 'vitest';
import { isEditableTarget, nextListRowIndex } from './keyboard';

describe('keyboard shortcut guards', () => {
  it('does not treat non-editable elements as typing targets', () => {
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: false } as unknown as HTMLElement)).toBe(false);
    expect(isEditableTarget({ tagName: 'INPUT', isContentEditable: false } as unknown as HTMLElement)).toBe(true);
  });

  it('keeps list selection within available rows', () => {
    expect(nextListRowIndex(-1, 3, 'down')).toBe(0);
    expect(nextListRowIndex(2, 3, 'down')).toBe(2);
    expect(nextListRowIndex(0, 3, 'up')).toBe(0);
  });
});
