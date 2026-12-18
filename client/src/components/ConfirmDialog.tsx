import { useEffect, useRef } from "react";

interface ConfirmDialogProps {
  title: string;
  text: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Show it by rendering it. Escape cancels.
export function ConfirmDialog({ title, text, confirmLabel, danger, onConfirm, onCancel }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  return <dialog ref={dialog} onClose={onCancel} aria-labelledby="confirm-title" aria-describedby="confirm-text">
    <h2 id="confirm-title">{title}</h2>
    <p id="confirm-text">{text}</p>
    <div className="dialog-actions">
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      <button type="button" className={danger ? "danger" : undefined} onClick={onConfirm}>{confirmLabel}</button>
    </div>
  </dialog>;
}
