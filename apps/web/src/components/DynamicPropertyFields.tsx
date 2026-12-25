import { ExternalLink } from 'lucide-react';
import type { PropertyBag, PropertyDefinition, PropertyValue } from '@connections/shared';
import ui from './ui.module.css';
import styles from './DynamicPropertyFields.module.css';

interface DynamicPropertyFieldsProps {
  schema: PropertyDefinition[];
  values: PropertyBag;
  onChange: (key: string, value: PropertyValue) => void;
  onBlurCommit?: (key: string, value: PropertyValue) => void;
  readOnly?: boolean;
}

export function DynamicPropertyFields({
  schema,
  values,
  onChange,
  onBlurCommit,
  readOnly = false,
}: DynamicPropertyFieldsProps) {
  const ordered = [...schema].sort((a, b) => a.sortOrder - b.sortOrder);

  if (ordered.length === 0) {
    return <p className={ui.muted}>No custom properties defined yet.</p>;
  }

  return (
    <div className={styles.list}>
      {ordered.map((def) => {
        const raw = values[def.key];

        if (def.fieldType === 'boolean') {
          const checked = Boolean(raw);
          return (
            <label key={def.id} className={styles.checkboxRow}>
              <span>
                {def.label}
                {def.required && <span className={ui.requiredMark}>*</span>}
              </span>
              <input
                type="checkbox"
                checked={checked}
                disabled={readOnly}
                onChange={(e) => {
                  if (readOnly) return;
                  onChange(def.key, e.target.checked);
                  onBlurCommit?.(def.key, e.target.checked);
                }}
              />
            </label>
          );
        }

        if (def.fieldType === 'select') {
          const strVal = typeof raw === 'string' ? raw : '';
          return (
            <div key={def.id} className={ui.field}>
              <label className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </label>
              <select
                className={ui.select}
                value={strVal}
                disabled={readOnly}
                onChange={(e) => {
                  if (readOnly) return;
                  const next = e.target.value || null;
                  onChange(def.key, next);
                  onBlurCommit?.(def.key, next);
                }}
              >
                <option value="">— Select —</option>
                {(def.options ?? []).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          );
        }

        if (def.fieldType === 'multiselect') {
          const selected = Array.isArray(raw) ? raw : [];
          return (
            <div key={def.id} className={ui.field}>
              <span className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </span>
              <div className={styles.optionChips}>
                {(def.options ?? []).map((opt) => {
                  const isSel = selected.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={readOnly}
                      className={`${styles.optionChip} ${isSel ? styles.optionChipSelected : ''}`}
                      onClick={() => {
                        if (readOnly) return;
                        const next = isSel
                          ? selected.filter((v) => v !== opt)
                          : [...selected, opt];
                        onChange(def.key, next);
                        onBlurCommit?.(def.key, next);
                      }}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }

        if (def.fieldType === 'longtext') {
          const strVal = typeof raw === 'string' ? raw : '';
          return (
            <div key={def.id} className={ui.field}>
              <label className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </label>
              <textarea
                className={ui.textarea}
                value={strVal}
                readOnly={readOnly}
                onChange={(e) => !readOnly && onChange(def.key, e.target.value)}
                onBlur={(e) => !readOnly && onBlurCommit?.(def.key, e.target.value || null)}
                placeholder={`Enter ${def.label.toLowerCase()}...`}
              />
            </div>
          );
        }

        if (def.fieldType === 'number') {
          const numStr = raw === null || raw === undefined ? '' : String(raw);
          return (
            <div key={def.id} className={ui.field}>
              <label className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </label>
              <input
                type="number"
                className={ui.input}
                value={numStr}
                readOnly={readOnly}
                onChange={(e) => {
                  if (readOnly) return;
                  const val = e.target.value === '' ? null : Number(e.target.value);
                  onChange(def.key, val);
                }}
                onBlur={(e) => {
                  if (readOnly) return;
                  const val = e.target.value === '' ? null : Number(e.target.value);
                  onBlurCommit?.(def.key, val);
                }}
              />
            </div>
          );
        }

        if (def.fieldType === 'date') {
          const strVal = typeof raw === 'string' ? raw : '';
          return (
            <div key={def.id} className={ui.field}>
              <label className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </label>
              <input
                type="date"
                className={ui.input}
                value={strVal}
                disabled={readOnly}
                onChange={(e) => {
                  if (readOnly) return;
                  const next = e.target.value || null;
                  onChange(def.key, next);
                  onBlurCommit?.(def.key, next);
                }}
              />
            </div>
          );
        }

        if (def.fieldType === 'url') {
          const strVal = typeof raw === 'string' ? raw : '';
          const validUrl = /^https?:\/\/.+/.test(strVal);
          return (
            <div key={def.id} className={ui.field}>
              <label className={ui.fieldLabel}>
                <span>
                  {def.label}
                  {def.required && <span className={ui.requiredMark}>*</span>}
                </span>
              </label>
              <div className={styles.urlRow}>
                <input
                  type="url"
                  className={ui.input}
                  value={strVal}
                  readOnly={readOnly}
                  placeholder="https://..."
                  onChange={(e) => !readOnly && onChange(def.key, e.target.value)}
                  onBlur={(e) => !readOnly && onBlurCommit?.(def.key, e.target.value.trim() || null)}
                />
                {validUrl && (
                  <a
                    href={strVal}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.urlLink}
                    title="Open URL"
                  >
                    <ExternalLink size={14} />
                  </a>
                )}
              </div>
            </div>
          );
        }

        // Default: text
        const strVal = raw === null || raw === undefined ? '' : String(raw);
        return (
          <div key={def.id} className={ui.field}>
            <label className={ui.fieldLabel}>
              <span>
                {def.label}
                {def.required && <span className={ui.requiredMark}>*</span>}
              </span>
            </label>
            <input
              type="text"
              className={ui.input}
              value={strVal}
              readOnly={readOnly}
              placeholder={`Enter ${def.label.toLowerCase()}...`}
              onChange={(e) => !readOnly && onChange(def.key, e.target.value)}
              onBlur={(e) => !readOnly && onBlurCommit?.(def.key, e.target.value.trim() || null)}
            />
          </div>
        );
      })}
    </div>
  );
}
