import { useEffect, useMemo, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import {
  formatPersonMentionToken,
  formatUserMentionToken,
  tokenizeCommentBody,
} from '@connections/shared';
import { useGraphStore } from '../../store/graphStore.js';
import { useCommentsStore } from '../../store/commentsStore.js';
import { getInitials } from '../../engine/geometry.js';
import ui from '../ui.module.css';
import styles from './Comments.module.css';

interface CommentComposerProps {
  initialBody?: string;
  placeholder?: string;
  submitLabel?: string;
  autoFocus?: boolean;
  onSubmit: (serializedBody: string) => Promise<boolean | void> | boolean | void;
  onCancel?: () => void;
}

interface MentionOption {
  kind: 'user' | 'person';
  id: string;
  label: string;
  sublabel?: string;
  color: string;
}

interface TriggerMatch {
  kind: 'user' | 'person';
  start: number;
  end: number;
  query: string;
}

function detectTrigger(text: string, caretPos: number): TriggerMatch | null {
  const before = text.slice(0, caretPos);
  const match = before.match(/(?:^|[\s(])([@#])([^\s@#\n]{0,40})$/);
  if (!match) return null;
  const triggerChar = match[1];
  const query = match[2] ?? '';
  const start = caretPos - query.length - 1;
  return {
    kind: triggerChar === '@' ? 'user' : 'person',
    start,
    end: caretPos,
    query,
  };
}

function hydrateDisplayAndMap(initialBody: string): {
  display: string;
  userMap: Map<string, string>;
  personMap: Map<string, string>;
} {
  const userMap = new Map<string, string>();
  const personMap = new Map<string, string>();
  if (!initialBody) return { display: '', userMap, personMap };

  const tokens = tokenizeCommentBody(initialBody);
  let display = '';
  for (const t of tokens) {
    if (t.type === 'text') display += t.text;
    else if (t.type === 'bold') display += `**${t.text}**`;
    else if (t.type === 'italic') display += `*${t.text}*`;
    else if (t.type === 'code') display += `\`${t.text}\``;
    else if (t.type === 'user_mention') {
      display += `@${t.label}`;
      userMap.set(t.label, t.userId);
    } else if (t.type === 'person_mention') {
      display += `#${t.label}`;
      personMap.set(t.label, t.personId);
    }
  }
  return { display, userMap, personMap };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function CommentComposer({
  initialBody = '',
  placeholder = 'Write a comment... Use @ to mention a collaborator or # to link a person',
  submitLabel = 'Post',
  autoFocus = false,
  onSubmit,
  onCancel,
}: CommentComposerProps) {
  const graph = useGraphStore((s) => s.graph);
  const roster = useGraphStore((s) => s.roster);
  const mentionableMembers = useCommentsStore((s) => s.mentionableMembers);

  const initialHydrated = useMemo(() => hydrateDisplayAndMap(initialBody), [initialBody]);
  const [text, setText] = useState(initialHydrated.display);
  const [submitting, setSubmitting] = useState(false);
  const [trigger, setTrigger] = useState<TriggerMatch | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const userMentionsRef = useRef<Map<string, string>>(new Map(initialHydrated.userMap));
  const personMentionsRef = useRef<Map<string, string>>(new Map(initialHydrated.personMap));
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setText(initialHydrated.display);
    userMentionsRef.current = new Map(initialHydrated.userMap);
    personMentionsRef.current = new Map(initialHydrated.personMap);
  }, [initialHydrated]);

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  // Build deduplicated list of user mention candidates (graph members + online authenticated peers)
  const userCandidates = useMemo<MentionOption[]>(() => {
    const byId = new Map<string, MentionOption>();
    for (const m of mentionableMembers) {
      byId.set(m.userId, {
        kind: 'user',
        id: m.userId,
        label: m.displayName,
        sublabel: m.email,
        color: m.color,
      });
    }
    for (const peer of roster) {
      if (peer.userId && !byId.has(peer.userId)) {
        byId.set(peer.userId, {
          kind: 'user',
          id: peer.userId,
          label: peer.name,
          sublabel: peer.role ?? 'online',
          color: peer.color,
        });
      }
    }
    return Array.from(byId.values());
  }, [mentionableMembers, roster]);

  const personCandidates = useMemo<MentionOption[]>(() => {
    if (!graph) return [];
    return graph.people.map((p) => ({
      kind: 'person',
      id: p.id,
      label: p.name,
      sublabel: p.tags[0],
      color: p.avatarColor,
    }));
  }, [graph]);

  const options = useMemo<MentionOption[]>(() => {
    if (!trigger) return [];
    const q = trigger.query.toLowerCase();
    const source = trigger.kind === 'user' ? userCandidates : personCandidates;
    return source
      .filter(
        (opt) =>
          opt.label.toLowerCase().includes(q) ||
          (opt.sublabel && opt.sublabel.toLowerCase().includes(q)),
      )
      .slice(0, 7);
  }, [trigger, userCandidates, personCandidates]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.kind, trigger?.query]);

  const insertOption = (opt: MentionOption) => {
    if (!trigger) return;
    const prefix = opt.kind === 'user' ? '@' : '#';
    const inserted = `${prefix}${opt.label} `;
    const nextText = `${text.slice(0, trigger.start)}${inserted}${text.slice(trigger.end)}`;
    if (opt.kind === 'user') {
      userMentionsRef.current.set(opt.label, opt.id);
    } else {
      personMentionsRef.current.set(opt.label, opt.id);
    }
    setText(nextText);
    setTrigger(null);

    const nextCaret = trigger.start + inserted.length;
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const serializeBody = (raw: string): string => {
    let serialized = raw.trim();

    // Replace longest labels first so partial prefixes don't collide
    const userEntries = Array.from(userMentionsRef.current.entries()).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [label, userId] of userEntries) {
      const re = new RegExp(`@${escapeRegExp(label)}(?![\\w])`, 'g');
      serialized = serialized.replace(re, formatUserMentionToken(label, userId));
    }

    const personEntries = Array.from(personMentionsRef.current.entries()).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [label, personId] of personEntries) {
      const re = new RegExp(`#${escapeRegExp(label)}(?![\\w])`, 'g');
      serialized = serialized.replace(re, formatPersonMentionToken(label, personId));
    }

    return serialized;
  };

  const handleSubmit = async () => {
    const serialized = serializeBody(text);
    if (!serialized || submitting) return;
    setSubmitting(true);
    try {
      const res = await onSubmit(serialized);
      if (res !== false) {
        setText('');
        setTrigger(null);
        userMentionsRef.current.clear();
        personMentionsRef.current.clear();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.composerWrap}>
      {trigger && options.length > 0 && (
        <div className={styles.autocompleteMenu} role="listbox">
          <div className={styles.autocompleteHeader}>
            {trigger.kind === 'user' ? 'Mention collaborator' : 'Link person in graph'}
          </div>
          {options.map((opt, idx) => (
            <button
              key={`${opt.kind}-${opt.id}`}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`${styles.autocompleteItem} ${
                idx === activeIndex ? styles.autocompleteItemActive : ''
              }`}
              onMouseDown={(e) => {
                e.preventDefault();
                insertOption(opt);
              }}
            >
              <span className={styles.autocompleteDot} style={{ background: opt.color }}>
                {getInitials(opt.label)}
              </span>
              <span>{opt.label}</span>
              {opt.sublabel && <span className={styles.autocompleteSub}>{opt.sublabel}</span>}
            </button>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        className={styles.composerInput}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          const val = e.target.value;
          setText(val);
          setTrigger(detectTrigger(val, e.target.selectionStart ?? val.length));
        }}
        onClick={(e) => {
          const el = e.currentTarget;
          setTrigger(detectTrigger(el.value, el.selectionStart ?? el.value.length));
        }}
        onKeyUp={(e) => {
          if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
          const el = e.currentTarget;
          setTrigger(detectTrigger(el.value, el.selectionStart ?? el.value.length));
        }}
        onKeyDown={(e) => {
          if (trigger && options.length > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % options.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + options.length) % options.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              const chosen = options[activeIndex];
              if (chosen) insertOption(chosen);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setTrigger(null);
              return;
            }
          }

          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSubmit();
          } else if (e.key === 'Escape' && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />

      <div className={styles.composerFooter}>
        <span className={styles.composerHint}>@mention · #person · Ctrl+Enter</span>
        <div className={ui.row} style={{ gap: 6 }}>
          {onCancel && (
            <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={onCancel}>
              Cancel
            </button>
          )}
          <button
            type="button"
            className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
            disabled={!text.trim() || submitting}
            onClick={() => void handleSubmit()}
          >
            <Send size={12} /> {submitting ? 'Saving...' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
