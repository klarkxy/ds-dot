export const settingsCss = `
.dsh-dot-chat .dsh-dot-settings-pane .dsh-ui-form { display: flex; flex-direction: column; }
.dsh-dot-chat .dsh-dot-settings-pane .dsh-ui-form > .dsh-ui-field { min-width: 0; }
.dsh-dot-chat .dsh-dot-setting-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }
.dsh-dot-chat .dsh-dot-setting-tools { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-model-selects { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dsh-dot-chat .dsh-dot-help-tip {
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
  width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm);
  background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer;
  transition: background-color var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease-in-out), color var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease-in-out);
}
.dsh-dot-chat .dsh-dot-help-tip:hover,
.dsh-dot-chat .dsh-dot-help-tip:focus-visible { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-inline-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 28px; }
.dsh-dot-chat .dsh-dot-inline-label { flex: 1 1 auto; min-width: 0; }
.dsh-dot-chat .dsh-dot-inline-control { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
/* Settings segmented controls: release the primitive's fixed 30px height so a
   long label can wrap to at most two lines (clamped), keeping grid-equal row
   heights; the sliding indicator still stretches to the taller track. */
.dsh-dot-chat .dsh-dot-settings-pane [role='tablist'][data-size='sm'] [role='tab'] {
  height: auto; min-height: 30px; padding-top: 4px; padding-bottom: 4px; line-height: 16px; white-space: normal;
}
.dsh-dot-chat .dsh-dot-seg-label {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
  overflow-wrap: break-word; text-align: center;
}
.dsh-dot-chat .dsh-dot-danger { background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-label-primary-foreground); }
.dsh-dot-chat .dsh-dot-danger:hover:not(:disabled) { background: var(--dsw-alias-state-error-primary); filter: brightness(0.9); }
.dsh-dot-chat .dsh-dot-proposals { display: flex; flex-direction: column; gap: 10px; }
.dsh-dot-chat .dsh-dot-proposal {
  display: flex; flex-direction: column; gap: 8px; padding: 12px 14px;
  border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke);
}
.dsh-dot-chat .dsh-dot-proposal-head { display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 20px; }
.dsh-dot-chat .dsh-dot-proposal-reason { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-proposal-inline { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; line-height: 18px; }
.dsh-dot-chat .dsh-dot-proposal-chip { padding: 2px 8px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dsh-dot-chat .dsh-dot-proposal-chip--next { color: var(--dsw-alias-label-primary); font-weight: 500; border: 0.5px solid var(--dsw-alias-border-l2); }
.dsh-dot-chat .dsh-dot-proposal-arrow { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dsh-dot-chat .dsh-dot-proposal-blocks { display: grid; gap: 8px; }
@container (min-width: 560px) {
  .dsh-dot-chat .dsh-dot-proposal-blocks { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
}
.dsh-dot-chat .dsh-dot-proposal-blocks > div { display: flex; flex-direction: column; gap: 4px; }
.dsh-dot-chat .dsh-dot-proposal-blocks > div > span { font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-proposal-blocks pre {
  margin: 0; max-height: 160px; overflow: auto; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere;
  background: var(--dsw-alias-bg-layer-2); border-radius: var(--dsw-radius-sm); font: 12px/18px var(--ds-font-family-code); color: var(--dsw-alias-label-primary);
}
.dsh-dot-chat .dsh-dot-dispatch { min-width: 0; }
.dsh-dot-chat .dsh-dot-dispatch-stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dsh-dot-chat .dsh-dot-model-picker {
  display: flex; flex-direction: column; gap: 10px; min-width: 0; margin-top: 10px;
}
.dsh-dot-chat .dsh-dot-model-toolbar { display: flex; flex-direction: column; align-items: stretch; gap: 8px; min-width: 0; }
.dsh-dot-chat .dsh-dot-model-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; min-height: 24px; }
.dsh-dot-chat .dsh-dot-model-summary > button { flex-shrink: 0; white-space: nowrap; }
.dsh-dot-chat .dsh-dot-model-summary .dsh-ui-meta { font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-model-search { display: flex; width: 100%; min-width: 0; height: 32px; box-sizing: border-box; }
/* The settings scroller is the only vertical scroll. Capping the list or the tokens adds a nested scrollbar. */
.dsh-dot-chat .dsh-dot-model-list { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dsh-dot-chat .dsh-dot-model-group {
  display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 2px 0;
}
.dsh-dot-chat .dsh-dot-model-group > summary {
  display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 28px; padding: 2px 4px 2px 2px;
  list-style: none; cursor: pointer; border-radius: var(--dsw-radius-sm);
}
.dsh-dot-chat .dsh-dot-model-group > summary::-webkit-details-marker { display: none; }
.dsh-dot-chat .dsh-dot-model-group > summary:hover:not(:has(.dsh-dot-model-group-toggle:hover)) { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-dot-chat .dsh-dot-model-group > summary:focus-visible { outline: 1.5px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.dsh-dot-chat .dsh-dot-model-group > summary::before {
  content: '›'; display: inline-block; flex-shrink: 0; width: 12px; text-align: center;
  transition: transform var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease); color: var(--dsw-alias-label-tertiary);
}
.dsh-dot-chat .dsh-dot-model-group[open] > summary::before { transform: rotate(90deg); }
.dsh-dot-chat .dsh-dot-model-group-label { display: inline-flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }
.dsh-dot-chat .dsh-dot-model-group-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-model-group-count {
  flex-shrink: 0; padding: 0 6px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2);
  font-weight: 500; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary);
}
.dsh-dot-chat .dsh-dot-model-group-toggle {
  flex-shrink: 0; margin-left: auto; padding: 2px 8px; border: 0; border-radius: var(--dsw-radius-sm);
  background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer;
}
.dsh-dot-chat .dsh-dot-model-group-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-model-group-toggle:focus-visible { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); outline: 1.5px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.dsh-dot-chat .dsh-dot-model-empty { padding: 12px 8px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-model-picker .dsh-dot-model-empty {
  padding: 18px 12px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-base); line-height: 18px;
}
.dsh-dot-chat .dsh-dot-model-group-title { padding: 4px 6px 2px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-model-item {
  display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; box-sizing: border-box;
  min-height: 30px; padding: 4px 8px; border-radius: var(--dsw-radius-sm); font-size: 13px; line-height: 20px; cursor: pointer;
}
.dsh-dot-chat .dsh-dot-model-item > span { min-width: 0; overflow-wrap: anywhere; }
.dsh-dot-chat .dsh-dot-model-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-dot-chat .dsh-dot-model-item--on { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent); }
.dsh-dot-chat .dsh-dot-model-item--on:hover { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, var(--dsw-alias-interactive-bg-hover)); }
@media (prefers-reduced-motion: reduce) {
  .dsh-dot-chat .dsh-dot-model-group > summary::before { transition: none; }
}
.dsh-dot-chat .dsh-dot-idle-check { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-update { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
.dsh-dot-chat .dsh-dot-update-meta { flex: 1 1 160px; min-width: 0; }
.dsh-dot-chat .dsh-dot-idle-input { width: 72px; flex: 0 0 auto; }
.dsh-dot-chat .dsh-dot-keepalive-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l1); }
.dsh-dot-chat .dsh-dot-keepalive-label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); min-width: 0; }
.dsh-dot-chat .dsh-dot-factory { display: flex; flex-direction: column; gap: 10px; }
/* The factory-reset card reads as a danger zone: quiet until opened, then the
   destructive confirm keeps its red fill while everything else stays muted. */
.dsh-dot-chat .dsh-dot-factory .dsh-ui-label { color: var(--dsw-alias-state-error-primary); }
.dsh-dot-chat .dsh-dot-factory-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
.dsh-dot-chat .dsh-dot-factory-preview { display: flex; flex-direction: column; gap: 8px; margin: 8px 0; padding: 10px 12px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke); }
.dsh-dot-chat .dsh-dot-factory-preview ul { margin: 0; padding-left: 18px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-caps { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.dsh-dot-chat .dsh-dot-cap-intro { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-cap-search { height: 28px; }
.dsh-dot-chat .dsh-dot-cap-group { border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke); }
.dsh-dot-chat .dsh-dot-cap-group > summary { list-style: none; }
.dsh-dot-chat .dsh-dot-cap-group > summary::-webkit-details-marker { display: none; }
.dsh-dot-chat .dsh-dot-cap-toolbar { display: flex; align-items: center; gap: 12px; }
.dsh-dot-chat .dsh-dot-cap-toolbar .dsh-dot-cap-search { flex: 1 1 auto; }
.dsh-dot-chat .dsh-dot-cap-head { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; padding: 8px 12px; cursor: pointer; }
.dsh-dot-chat .dsh-dot-cap-group--locked .dsh-dot-cap-head { cursor: pointer; }
.dsh-dot-chat .dsh-dot-cap-chev { flex-shrink: 0; color: var(--dsw-alias-label-tertiary); transition: transform 0.12s ease; }
.dsh-dot-chat .dsh-dot-cap-group[open] > summary .dsh-dot-cap-chev { transform: rotate(90deg); }
.dsh-dot-chat .dsh-dot-cap-name { flex: 1 1 120px; min-width: 120px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-dot-chat .dsh-dot-cap-group[data-grant='off'] > summary .dsh-dot-cap-name { color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-cap-section { margin: 10px 4px 2px; font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-cap-section-wrap { display: flex; flex-direction: column; gap: 8px; }
.dsh-dot-chat .dsh-dot-cap-mcplink { align-self: flex-start; margin: 0 4px; padding: 0; border: none; background: none; font-size: 11px; line-height: 16px; color: var(--dsw-alias-accent-primary, var(--dsw-alias-label-tertiary)); cursor: pointer; }
.dsh-dot-chat .dsh-dot-cap-tag { margin-left: 6px; padding: 0 5px; border-radius: var(--dsw-radius-sm); font-size: 10px; line-height: 14px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-cap-tag--dot { color: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-cap-count { margin-left: 6px; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-cap-control { flex: 0 0 auto; margin-left: auto; }
.dsh-dot-chat .dsh-dot-cap-body { display: flex; flex-direction: column; gap: 2px; padding: 0 12px 10px; }
.dsh-dot-chat .dsh-dot-cap-body .dsh-dot-cap-group { box-shadow: none; background: var(--dsw-alias-bg-layer-2); }
.dsh-dot-chat .dsh-dot-cap-row { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 4px 8px; padding: 4px 0 4px 8px; }
.dsh-dot-chat .dsh-dot-cap-tool { flex: 1 1 auto; display: flex; flex-direction: column; min-width: 0; overflow: visible; text-overflow: clip; white-space: normal; }
.dsh-dot-chat .dsh-dot-cap-tool code { font-family: var(--ds-font-family-code); font-size: 12px; overflow-wrap: anywhere; }
.dsh-dot-chat .dsh-dot-cap-desc { font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-cap-grant { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-cap-grant[data-inherited] [role='tablist'] { opacity: 0.55; }
.dsh-dot-chat .dsh-dot-cap-badge {
  flex-shrink: 0; padding: 1px 6px; border-radius: var(--dsw-radius-sm); font-size: 11px; line-height: 16px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary);
}
.dsh-dot-chat .dsh-dot-cap-badge--on { color: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-cap-badge--warn { color: var(--dsw-alias-state-warn-primary); }
.dsh-dot-chat .dsh-dot-cap-clear { flex-shrink: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.dsh-dot-chat .dsh-dot-cap-clear:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-cap-clear-slot { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-cap-clear-slot .dsh-dot-cap-clear { padding: 2px 4px; }
.dsh-dot-chat .dsh-dot-cap-locked { flex-direction: row; flex-wrap: wrap; gap: 4px; }
.dsh-dot-chat .dsh-dot-cap-locked-name { padding: 1px 6px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); font-size: 11px; font-family: var(--ds-font-family-code); color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-mcp { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.dsh-dot-chat .dsh-dot-mcp-row { display: flex; flex-direction: column; gap: 4px; padding: 8px 12px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke); }
.dsh-dot-chat .dsh-dot-mcp-line { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; min-width: 0; }
.dsh-dot-chat .dsh-dot-mcp-name { flex-shrink: 0; font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-mcp-status, .dsh-dot-chat .dsh-dot-mcp-about { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-mcp-actions { display: inline-flex; align-items: center; gap: 0; margin-left: auto; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-mcp-grant { display: flex; align-items: center; }
.dsh-dot-chat .dsh-dot-mcp-state { display: inline-block; width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.dsh-dot-chat .dsh-dot-cap-name .dsh-dot-mcp-state { margin-right: 6px; vertical-align: middle; }
.dsh-dot-chat .dsh-dot-mcp-state--ok { background: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-mcp-state--warn { background: var(--dsw-alias-state-warn-primary); }
.dsh-dot-chat .dsh-dot-mcp-state--bad { background: var(--dsw-alias-state-danger-primary, var(--dsw-alias-state-warn-primary)); }
.dsh-dot-chat .dsh-dot-mcp-state--muted { background: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-mcp-token { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-top: 2px; }
.dsh-dot-chat .dsh-dot-mcp-token .dsh-ui-input, .dsh-dot-chat .dsh-dot-mcp-token input { flex: 1 1 140px; min-width: 0; }
.dsh-dot-chat .dsh-dot-mcp-token-link { font-size: 11px; }
.dsh-dot-chat .dsh-dot-mcp-token-help { flex-basis: 100%; font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-mcp-global { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; }
.dsh-dot-chat .dsh-dot-mcp-global .dsh-dot-mcp-token-help { flex-basis: auto; }
.dsh-dot-chat .dsh-dot-mcp-custom > summary { padding: 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); cursor: pointer; list-style: none; }
.dsh-dot-chat .dsh-dot-mcp-custom > summary::-webkit-details-marker { display: none; }
.dsh-dot-chat .dsh-dot-mcp-custom > summary::before { content: '▸'; margin-right: 6px; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-mcp-custom[open] > summary::before { content: '▾'; }
.dsh-dot-chat .dsh-dot-mcp-custom-body { display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke); }
/* Unified capabilities & MCP module: one connected-server card carries status,
   grants and credentials; its individual tools stay collapsed until expanded. */
.dsh-dot-chat .dsh-dot-capmcp { display: flex; flex-direction: column; gap: 10px; }
.dsh-dot-chat .dsh-dot-mcp-server { padding: 0; }
.dsh-dot-chat .dsh-dot-mcp-server > summary { display: flex; align-items: center; gap: 2px 6px; padding: 8px 12px 4px; list-style: none; cursor: pointer; min-width: 0; }
.dsh-dot-chat .dsh-dot-mcp-server > summary::-webkit-details-marker { display: none; }
.dsh-dot-chat .dsh-dot-mcp-server[open] > summary .dsh-dot-cap-chev { transform: rotate(90deg); }
.dsh-dot-chat .dsh-dot-mcp-server > summary .dsh-dot-mcp-line { flex: 1 1 auto; min-width: 0; }
.dsh-dot-chat .dsh-dot-mcp-server > .dsh-dot-mcp-grant { padding: 0 12px; }
.dsh-dot-chat .dsh-dot-mcp-server > .dsh-dot-mcp-token { padding: 0 12px 2px; }
.dsh-dot-chat .dsh-dot-mcp-server > .dsh-dot-mcp-tools { padding: 0 12px 10px 22px; }
.dsh-dot-chat .dsh-dot-mcp-tools { display: flex; flex-direction: column; gap: 2px; }
.dsh-dot-chat .dsh-dot-mcp-remove { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-tertiary)); }
.dsh-dot-chat .dsh-dot-mcp-remove:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary)); background: var(--dsw-alias-interactive-bg-hover); }
/* GitHub poll-primary settings card, status banners, connection check, and collapsed advanced panels. */
.dsh-dot-chat .dsh-dot-gh { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dsh-dot-chat .dsh-dot-pane-section.dsh-dot-gh, .dsh-dot-chat .dsh-dot-pane-section.dsh-dot-factory { padding-top: 14px; padding-bottom: 14px; }
.dsh-dot-chat .dsh-dot-gh-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.dsh-dot-chat .dsh-dot-gh-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-gh-desc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-gh-health { padding: 1px 8px; border-radius: var(--dsw-radius-sm); font-size: 11px; line-height: 18px; font-weight: 500; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-gh-health[data-health='ok'] { color: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-gh-health[data-health='degraded'] { color: var(--dsw-alias-state-warn-primary); }
.dsh-dot-chat .dsh-dot-gh-health[data-health='error'] { color: var(--dsw-alias-state-error-primary); }
.dsh-dot-chat .dsh-dot-gh-banner { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: var(--dsw-radius-sm); font-size: 12px; line-height: 18px; }
.dsh-dot-chat .dsh-dot-gh-banner--warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: var(--dsw-alias-state-warn-primary); }
.dsh-dot-chat .dsh-dot-gh-banner--error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); color: var(--dsw-alias-state-error-primary); }
.dsh-dot-chat .dsh-dot-gh-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.dsh-dot-chat .dsh-dot-gh-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 8px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-stroke); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-gh-chip-name { font-family: var(--ds-font-family-code); }
.dsh-dot-chat .dsh-dot-gh-chip-remove { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; font-size: 13px; line-height: 1; }
.dsh-dot-chat .dsh-dot-gh-chip-remove:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-gh-empty { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); margin-bottom: 6px; }
.dsh-dot-chat .dsh-dot-gh-add-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dsh-dot-chat .dsh-dot-gh-add-row > :first-child { flex: 1 1 auto; min-width: 0; }
.dsh-dot-chat .dsh-dot-gh-streams { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.dsh-dot-chat .dsh-dot-gh-meta-row { display: flex; flex-wrap: wrap; gap: 6px 12px; margin-top: 4px; }
.dsh-dot-chat .dsh-dot-gh-test-bar { display: flex; align-items: center; gap: 8px; padding-top: 4px; }
.dsh-dot-chat .dsh-dot-gh-test-result { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); font-size: 12px; line-height: 18px; }
.dsh-dot-chat .dsh-dot-gh-test-head { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-state-warn-primary); }
.dsh-dot-chat .dsh-dot-gh-test-result[data-ok] .dsh-dot-gh-test-head { color: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-gh-test-lines { display: flex; flex-direction: column; gap: 2px; color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-gh-test-repo[data-ok] { color: var(--dsw-alias-state-success-primary); }
.dsh-dot-chat .dsh-dot-gh-details { border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-stroke); }
.dsh-dot-chat .dsh-dot-gh-details-summary { display: flex; align-items: center; gap: 8px; padding: 10px 14px; font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); cursor: pointer; list-style: none; }
.dsh-dot-chat .dsh-dot-gh-details-summary::-webkit-details-marker { display: none; }
.dsh-dot-chat .dsh-dot-gh-details-summary::before { content: '▸'; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-gh-details[open] > .dsh-dot-gh-details-summary::before { content: '▾'; }
.dsh-dot-chat .dsh-dot-gh-details-body { display: flex; flex-direction: column; gap: 10px; padding: 0 14px 12px; }
.dsh-dot-chat .dsh-dot-gh-rules { display: flex; flex-direction: column; gap: 6px; }
.dsh-dot-chat .dsh-dot-gh-rule-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; padding: 6px 8px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); font-size: 12px; }
.dsh-dot-chat .dsh-dot-gh-rule-repo { font-family: var(--ds-font-family-code); color: var(--dsw-alias-label-primary); }
.dsh-dot-chat .dsh-dot-gh-rule-meta { color: var(--dsw-alias-label-secondary); }
.dsh-dot-chat .dsh-dot-gh-rule-select { margin-left: auto; width: auto; }
.dsh-dot-chat .dsh-dot-gh-rule-form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.dsh-dot-chat .dsh-dot-gh-rule-form > :first-child { flex: 1 1 120px; min-width: 100px; }
.dsh-dot-chat .dsh-dot-lock-grid { display: grid; grid-template-columns: 1fr; gap: 2px 18px; }
@container (min-width: 560px) {
  .dsh-dot-chat .dsh-dot-lock-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.dsh-dot-chat .dsh-dot-lock-check { min-height: 30px; padding: 4px 0; }
.dsh-dot-chat .dsh-dot-gh-subhead { margin-top: 12px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--dsw-alias-label-tertiary); }
.dsh-dot-chat .dsh-dot-cap-section { text-transform: none; letter-spacing: normal; font-size: 12px; }
.dsh-dot-chat .dsh-dot-cap-section--main { margin-top: 14px; }
.dsh-dot-chat .dsh-dot-cap-body .dsh-dot-cap-group { background: transparent; }
.dsh-dot-chat .dsh-dot-factory-preview { background: transparent; box-shadow: none; border: 0.5px solid var(--dsw-alias-border-l2); }
.dsh-dot-chat .dsh-dot-mcp-custom-body { background: transparent; box-shadow: none; border: 0.5px solid var(--dsw-alias-border-l2); }
`
