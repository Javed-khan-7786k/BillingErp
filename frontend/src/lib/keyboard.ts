export const isEditableTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

export const nextListRowIndex = (current: number, total: number, direction: 'up' | 'down') => {
  if (!total) return -1;
  return direction === 'down' ? Math.min(current + 1, total - 1) : Math.max(current - 1, 0);
};
