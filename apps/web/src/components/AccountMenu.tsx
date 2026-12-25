import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { LogIn, LogOut, Shield, User } from 'lucide-react';
import { useAuthStore } from '../store/authStore.js';
import { useGraphStore } from '../store/graphStore.js';
import { getInitials } from '../engine/geometry.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

export function AccountMenu() {
  const user = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.authStatus);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const openProfileModal = useAuthStore((s) => s.openProfileModal);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useGraphStore((s) => s.pushToast);

  if (authStatus === 'loading') {
    return null;
  }

  if (!user) {
    return (
      <button type="button" className={ui.btn} onClick={() => openAuthModal()}>
        <LogIn size={14} /> Sign In
      </button>
    );
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className={styles.accountTrigger} title={user.email}>
          <span className={styles.accountAvatar} style={{ background: user.color }}>
            {getInitials(user.displayName)}
          </span>
          <span>{user.displayName}</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.menuContent} sideOffset={6} align="end">
          <div className={styles.menuHeader}>
            <div className={styles.menuName}>{user.displayName}</div>
            <div className={styles.menuEmail}>{user.email}</div>
          </div>

          <DropdownMenu.Item className={styles.menuItem} onSelect={openProfileModal}>
            <User size={14} /> Account &amp; Profile
          </DropdownMenu.Item>
          <DropdownMenu.Item className={styles.menuItem} onSelect={openProfileModal}>
            <Shield size={14} /> Active Sessions (30d)
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={`${styles.menuItem} ${styles.menuItemDanger}`}
            onSelect={async () => {
              try {
                await logout();
                pushToast('info', 'Signed out');
              } catch (err) {
                pushToast('error', err instanceof Error ? err.message : 'Failed to sign out');
              }
            }}
          >
            <LogOut size={14} /> Sign Out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
