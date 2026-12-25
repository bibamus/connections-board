import { ArrowLeft, Network } from 'lucide-react';
import { MagicLinkForm } from './MagicLinkForm.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

interface AuthPageProps {
  redirectTo?: string;
  onNavigate: (path: string) => void;
}

export function AuthPage({ redirectTo, onNavigate }: AuthPageProps) {
  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <div className={styles.logoBox}>
            <Network size={20} />
          </div>
          <div>
            <h1 className={styles.heading}>Sign in to Connections</h1>
          </div>
        </div>

        <p className={styles.subtext}>
          Enter your email address to receive a one-click magic link. New accounts are created
          automatically on first sign-in.
        </p>

        <MagicLinkForm redirectTo={redirectTo} onNavigate={onNavigate} />

        <button type="button" className={`${ui.btn} ${ui.btnGhost}`} onClick={() => onNavigate('/')}>
          <ArrowLeft size={14} /> Back to Home
        </button>
      </div>
    </div>
  );
}
