import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClass?: string;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  title,
  onClose,
  children,
  maxWidthClass = 'max-w-xl',
}) => {
  const { t } = useI18n();
  const [dirty, setDirty] = useState(false);
  if (!open) return null;
  const handleClose = () => {
    if (dirty && !window.confirm(t.shortcuts.discardChanges)) return;
    setDirty(false);
    onClose();
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-[2px]">
      <div className={`w-full ${maxWidthClass} rounded-xl bg-white shadow-2xl border border-zinc-200 max-h-[90vh] flex flex-col`}>
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
          <h3 className="text-base font-semibold text-zinc-800">{title}</h3>
          <button
            onClick={handleClose}
            data-shortcut-close
            className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto p-4" onChangeCapture={() => setDirty(true)}>{children}</div>
      </div>
    </div>
  );
};
