import { tokenizeCommentBody } from '@connections/shared';
import styles from './Comments.module.css';

interface CommentBodyProps {
  body: string;
  onFocusPerson?: (personId: string) => void;
}

export function CommentBody({ body, onFocusPerson }: CommentBodyProps) {
  const tokens = tokenizeCommentBody(body);

  return (
    <div className={styles.bodyText}>
      {tokens.map((token, idx) => {
        if (token.type === 'text') {
          return <span key={idx}>{token.text}</span>;
        }
        if (token.type === 'bold') {
          return <strong key={idx}>{token.text}</strong>;
        }
        if (token.type === 'italic') {
          return <em key={idx}>{token.text}</em>;
        }
        if (token.type === 'code') {
          return (
            <code key={idx} className={styles.inlineCode}>
              {token.text}
            </code>
          );
        }
        if (token.type === 'user_mention') {
          return (
            <span key={idx} className={styles.mentionChip}>
              @{token.label}
            </span>
          );
        }
        return (
          <button
            key={idx}
            type="button"
            className={styles.personChip}
            onClick={(e) => {
              e.stopPropagation();
              onFocusPerson?.(token.personId);
            }}
            title={`Jump to ${token.label}`}
          >
            #{token.label}
          </button>
        );
      })}
    </div>
  );
}
