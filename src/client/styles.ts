/**
 * Theme-safe stylesheet for dsh-clash-sentinel using real DeepSeek Harness `--dsw-alias-*` tokens.
 */

const STYLE_ID = "dsh-clash-sentinel-styles";

const CSS_TEXT = `
.cs-sidebar-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
  text-align: left;
  box-sizing: border-box;
}
.cs-sidebar-btn:hover {
  background: var(--dsw-alias-bg-hover, rgba(128, 128, 128, 0.12));
}
.cs-sidebar-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.cs-sidebar-phase {
  margin-left: auto;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #888);
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cs-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--dsw-alias-label-tertiary, #8c8c8c);
}
.cs-dot-ok {
  background: var(--dsw-alias-status-success, #22c55e);
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.18);
}
.cs-dot-busy {
  background: var(--dsw-alias-status-warning, #f59e0b);
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.2);
}
.cs-dot-off {
  background: var(--dsw-alias-status-error, #ef4444);
}

/* Settings page layout (aligned with DSH native plugin cards) */
.cs-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  max-width: 920px;
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 13px;
  box-sizing: border-box;
}
.cs-panel-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cs-panel-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-panel-subtitle {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary, #888);
  line-height: 1.55;
}
.cs-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-secondary, transparent);
}
.cs-card-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-helper {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #888);
  line-height: 1.55;
}
.cs-stepper {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.cs-stepper-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-primary, transparent);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #888);
}
.cs-stepper-item[data-state="active"] {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  background: rgba(37, 99, 235, 0.08);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 600;
}
.cs-stepper-item[data-state="done"] {
  border-color: rgba(34, 197, 94, 0.45);
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-step-num {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
  background: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-stepper-item[data-state="active"] .cs-step-num {
  background: var(--dsw-alias-brand-primary, #2563eb);
  color: #ffffff;
}
.cs-stepper-item[data-state="done"] .cs-step-num {
  background: var(--dsw-alias-status-success, #22c55e);
  color: #ffffff;
}
.cs-step-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-primary, rgba(128, 128, 128, 0.03));
}
.cs-step-box[data-state="active"] {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.14);
}
.cs-step-box[data-state="done"] {
  border-color: rgba(34, 197, 94, 0.38);
}
.cs-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.cs-step-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

/* Scenario picker cards */
.cs-scenario-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
.cs-scenario-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.26));
  background: var(--dsw-alias-bg-secondary, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.cs-scenario-card:hover {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
}
.cs-scenario-card[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  background: rgba(37, 99, 235, 0.09);
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.16);
}
.cs-scenario-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 6px;
}
.cs-scenario-name {
  font-size: 13px;
  font-weight: 600;
}
.cs-scenario-desc {
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #888);
  line-height: 1.45;
}
.cs-scenario-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #888);
  margin-top: 2px;
}

/* Switch / toggle rows */
.cs-switch-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cs-switch-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  background: var(--dsw-alias-bg-secondary, transparent);
  cursor: pointer;
}
.cs-switch-row input[type="checkbox"] {
  margin-top: 2px;
  flex-shrink: 0;
  cursor: pointer;
}
.cs-switch-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cs-switch-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-switch-desc {
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #888);
  line-height: 1.45;
}

/* Collapsible advanced drawer */
.cs-collapsible {
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-secondary, transparent);
}
.cs-collapsible-summary {
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  cursor: pointer;
  user-select: none;
}
.cs-collapsible-summary::-webkit-details-marker {
  display: none;
}
.cs-collapsible-summary::before {
  content: "▸";
  display: inline-block;
  margin-right: 4px;
  transition: transform 0.15s ease;
}
.cs-collapsible[open] > .cs-collapsible-summary::before {
  transform: rotate(90deg);
}
.cs-collapsible-subhint {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary, #888);
}
.cs-collapsible-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 14px 14px 14px;
}

/* Progress bar */
.cs-progress {
  width: 100%;
  height: 6px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
}
.cs-progress-fill {
  height: 100%;
  background: var(--dsw-alias-brand-primary, #2563eb);
  transition: width 0.2s ease;
}

/* Shared controls */
.cs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.cs-title {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.cs-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 13px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-bg-primary, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s ease, opacity 0.15s ease;
}
.cs-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, rgba(128, 128, 128, 0.12));
}
.cs-btn-primary {
  background: var(--dsw-alias-brand-primary, #2563eb);
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  color: #ffffff;
}
.cs-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-brand-primary, #2563eb);
}
.cs-btn-danger {
  color: var(--dsw-alias-status-error, #ef4444);
  border-color: var(--dsw-alias-status-error, #ef4444);
}
.cs-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.cs-input,
.cs-select {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-bg-primary, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 12.5px;
}
.cs-select-inline {
  width: auto;
}
.cs-field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 10px 14px;
}
.cs-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cs-field label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #888);
}
.cs-banner {
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.55;
  background: var(--dsw-alias-bg-primary, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25));
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-banner-ok {
  border-color: var(--dsw-alias-status-success, #22c55e);
  background: rgba(34, 197, 94, 0.07);
}
.cs-banner-warn {
  border-color: var(--dsw-alias-status-warning, #f59e0b);
  background: rgba(245, 158, 11, 0.08);
}
.cs-banner-err {
  border-color: var(--dsw-alias-status-error, #ef4444);
  color: var(--dsw-alias-status-error, #ef4444);
  background: rgba(239, 68, 68, 0.07);
}
.cs-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25));
  background: var(--dsw-alias-bg-primary, transparent);
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-pill-ok {
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(34, 197, 94, 0.12);
  color: var(--dsw-alias-status-success, #16a34a);
}
.cs-pill-warn {
  border-color: rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.12);
  color: var(--dsw-alias-status-warning, #d97706);
}
.cs-pill-err {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.12);
  color: var(--dsw-alias-status-error, #dc2626);
}
.cs-weight-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-secondary, transparent);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cs-weight-row {
  display: grid;
  grid-template-columns: 92px 1fr 48px;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

/* Embedded Node Ranking & Audit table inside Settings */
.cs-tabs-inline {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.cs-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cs-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-bg-primary, transparent);
  color: var(--dsw-alias-label-secondary, #888);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.cs-chip:hover {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-chip[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  background: rgba(37, 99, 235, 0.12);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}
.cs-search-input {
  width: 210px;
  max-width: 100%;
  padding: 5px 10px;
  font-size: 12px;
}
.cs-empty-box {
  padding: 18px 14px;
  border-radius: 8px;
  border: 1px dashed var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-primary, transparent);
  color: var(--dsw-alias-label-secondary, #888);
  font-size: 12.5px;
  text-align: center;
  line-height: 1.55;
}
.cs-table-wrap {
  flex: 1;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  border-radius: 8px;
  background: var(--dsw-alias-bg-primary, transparent);
}
.cs-table-wrap-inline {
  max-height: 440px;
}
.cs-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.cs-table th,
.cs-table td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  vertical-align: middle;
}
.cs-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--dsw-alias-bg-secondary, var(--dsw-alias-bg-primary, #f8fafc));
  font-weight: 600;
  color: var(--dsw-alias-label-secondary, #666);
  white-space: nowrap;
}
.cs-node-name {
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  word-break: break-word;
}
.cs-node-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 3px;
}
.cs-table-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.cs-btn-sm {
  padding: 4px 9px;
  font-size: 11.5px;
  border-radius: 6px;
}
.cs-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  padding-bottom: 8px;
}
.cs-tab {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #888);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.cs-tab-active {
  border-color: var(--dsw-alias-brand-primary, #2563eb);
  background: rgba(37, 99, 235, 0.1);
  color: var(--dsw-alias-label-primary, inherit);
}
.cs-detail-box {
  padding: 10px 12px;
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.05));
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cs-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
}
.cs-summary-item {
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  background: var(--dsw-alias-bg-secondary, transparent);
  font-size: 11px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cs-summary-item span {
  color: var(--dsw-alias-label-secondary, #888);
}
.cs-summary-item strong {
  font-size: 13px;
}

/* Floating failover toasts */
.cs-toast-stack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 9995;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(380px, 90vw);
  pointer-events: none;
}
.cs-toast {
  pointer-events: auto;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-primary, #ffffff);
  color: var(--dsw-alias-label-primary, inherit);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cs-toast-warning { border-left: 3px solid var(--dsw-alias-status-warning, #f59e0b); }
.cs-toast-error { border-left: 3px solid var(--dsw-alias-status-error, #ef4444); }
.cs-toast-info { border-left: 3px solid var(--dsw-alias-status-success, #22c55e); }

/* ToolView cards */
.cs-toolcard {
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, transparent);
  font-size: 12px;
  overflow: hidden;
  margin: 4px 0;
}
.cs-toolcard-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
  cursor: pointer;
}
.cs-toolcard-body {
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
`;

export function ensureSentinelStyles(): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(STYLE_ID);
  if (existing) {
    if (existing.textContent !== CSS_TEXT) {
      existing.textContent = CSS_TEXT;
    }
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS_TEXT;
  document.head.appendChild(style);
}

export function removeSentinelStyles(): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(STYLE_ID);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
}
