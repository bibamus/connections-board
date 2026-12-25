import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useAuthStore } from '../store/authStore.js';
import { MagicLinkForm } from './MagicLinkForm.js';
import ui from './ui.module.css';

interface AuthModalProps {
  onNavigate: (path: string) => void;
}

export function AuthModal({ onNavigate }: AuthModalProps) {
  const open = useAuthStore((s) => s.authModalOpen);
  const redirectTo = useAuthStore((s) => s.authModalRedirectTo);
  const close = useAuthStore((s) => s.closeAuthModal);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={ui.dialogOverlay} />
        <Dialog.Content className={`${ui.dialogContent} ${ui.dialogContentSm}`}>
          <div className={ui.dialogHeader}>
            <Dialog.Title className={ui.dialogTitle}>Sign in to Connections</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          <div className={ui.dialogBody}>
            <MagicLinkForm
              redirectTo={redirectTo ?? undefined}
              onNavigate={(path) => {
                close();
                onNavigate(path);
              }}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
