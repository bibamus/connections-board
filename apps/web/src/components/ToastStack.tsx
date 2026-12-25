import { X } from 'lucide-react';
import { useGraphStore } from '../store/graphStore.js';
import styles from './ToastStack.module.css';

export function ToastStack() {
  const toasts = useGraphStore((s) => s.toasts);
  const dismissToast = useGraphStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className={styles.stack} role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`${styles.toast} ${
            toast.kind === 'error'
              ? styles.toastError
              : toast.kind === 'success'
                ? styles.toastSuccess
                : styles.toastInfo
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
