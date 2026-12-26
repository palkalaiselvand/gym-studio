import React, { useEffect, useId, useRef } from 'react';
import { useAction } from './consoleHooks';
import { ErrorText } from './parts';

interface DialogProps {
  title: string;
  /** Escape calls it. Leave it out when the dialog must be answered with one of its buttons. */
  onClose?: () => void;
  children: React.ReactNode;
}

/** A modal dialog: it takes the focus, keeps Tab inside, and gives the focus back when it closes. */
export const Dialog: React.FC<DialogProps> = ({ title, onClose, children }) => {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const opener = document.activeElement as HTMLElement;
    const dialog = box.current!;
    (dialog.querySelector<HTMLElement>('input, select') ?? dialog).focus();
    return () => opener.focus();
  }, []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') onClose?.();
    if (event.key !== 'Tab') return;
    const stops = [...box.current!.querySelectorAll<HTMLElement>('input, select, button')];
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement === edge || document.activeElement === box.current && event.shiftKey) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    }
  };

  return (
    // Pressing the backdrop must not take the focus out of the dialog, nor close it: that would lose what was typed.
    <div className="pc-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) event.preventDefault(); }}>
      <div ref={box} className="pc-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
};

interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  /** Marks the confirming button as destructive. */
  isDanger?: boolean;
  /** Does the change. When it fails, the dialog stays and shows why; when it works, the caller closes the dialog. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ title, confirmLabel, isDanger, onConfirm, onClose, children }) => {
  const { isBusy, error, run } = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      {children}
      <ErrorText>{error}</ErrorText>
      <div className="pc-dialog-actions">
        <button type="button" className="pc-button" onClick={onClose}>Cancel</button>
        <button type="button" className={isDanger ? 'pc-button pc-danger' : 'pc-button pc-primary'} aria-disabled={isBusy} onClick={() => { void run(onConfirm); }}>
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
};
