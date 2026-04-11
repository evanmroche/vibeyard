import { appState } from '../state.js';
import { defaultPreferences } from '../state/defaults.js';
import { closeModal } from './modal.js';
import { createCustomSelect, type CustomSelectInstance } from './custom-select.js';
import { shortcutManager, displayKeys, eventToAccelerator } from '../shortcuts.js';
import { loadProviderAvailability, getProviderAvailabilitySnapshot } from '../provider-availability.js';
import { THEMES, DEFAULT_THEME_ID } from '../themes.js';
import type { CliProviderMeta, Preferences, ProviderId, SettingsValidationResult, SidebarFooterMode, ThemeId } from '../../shared/types.js';


const overlay = document.getElementById('modal-overlay')!;
const modal = document.getElementById('modal')!;
const titleEl = document.getElementById('modal-title')!;
const bodyEl = document.getElementById('modal-body')!;
const btnCancel = document.getElementById('modal-cancel')!;
const btnConfirm = document.getElementById('modal-confirm')!;

type Section = 'general' | 'appearance' | 'sidebar' | 'topbar' | 'shortcuts' | 'setup' | 'about';

export function showPreferencesModal(): void {
  titleEl.textContent = 'Preferences';
  bodyEl.innerHTML = '';
  modal.classList.add('modal-wide');

  // Build two-pane layout
  const layout = document.createElement('div');
  layout.className = 'preferences-layout';

  // Side menu
  const menu = document.createElement('div');
  menu.className = 'preferences-menu';

  const sections: { id: Section; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'sidebar', label: 'Sidebar' },
    { id: 'topbar', label: 'Topbar' },
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'setup', label: 'Setup' },
    { id: 'about', label: 'About' },
  ];

  const menuItems: Map<Section, HTMLDivElement> = new Map();
  for (const section of sections) {
    const item = document.createElement('div');
    item.className = 'preferences-menu-item';
    item.textContent = section.label;
    item.dataset.section = section.id;
    menu.appendChild(item);
    menuItems.set(section.id, item);
  }

  // Content area
  const content = document.createElement('div');
  content.className = 'preferences-content';

  layout.appendChild(menu);
  layout.appendChild(content);
  bodyEl.appendChild(layout);

  let currentSection: Section = 'general';
  // These outlive renderSection() because _cleanup destroys them on modal close.
  let defaultProviderSelect: CustomSelectInstance | null = null;
  let themeSelect: CustomSelectInstance | null = null;
  let activeRecorder: { cleanup: () => void } | null = null;

  const snapshot: Preferences = structuredClone(appState.preferences);

  function cleanupRecorder() {
    if (activeRecorder) {
      activeRecorder.cleanup();
      activeRecorder = null;
    }
  }

  function renderSection(section: Section) {
    cleanupRecorder();
    currentSection = section;
    content.innerHTML = '';

    // Update active menu item
    for (const [id, item] of menuItems) {
      item.classList.toggle('active', id === section);
    }

    if (section === 'general') {
      // Default provider dropdown
      const providerRow = document.createElement('div');
      providerRow.className = 'modal-toggle-field';

      const providerLabel = document.createElement('label');
      providerLabel.textContent = 'Default coding tool';

      const currentDefault = appState.preferences.defaultProvider ?? 'claude';

      const buildProviderOptions = (providers: CliProviderMeta[]) =>
        providers.map(p => ({ value: p.id, label: p.displayName }));

      const wireProviderSelect = (sel: CustomSelectInstance) => {
        sel.onChange((v) => appState.setPreference('defaultProvider', v as ProviderId));
      };

      let providerSnapshot = getProviderAvailabilitySnapshot();
      if (providerSnapshot) {
        defaultProviderSelect = createCustomSelect('pref-default-provider', buildProviderOptions(providerSnapshot.providers), currentDefault);
        wireProviderSelect(defaultProviderSelect);
      } else {
        defaultProviderSelect = createCustomSelect('pref-default-provider', [{ value: currentDefault, label: 'Loading…' }], currentDefault);
        wireProviderSelect(defaultProviderSelect);
        loadProviderAvailability().then(() => {
          if (currentSection !== 'general') return;
          providerSnapshot = getProviderAvailabilitySnapshot();
          if (providerSnapshot) {
            if (defaultProviderSelect) defaultProviderSelect.destroy();
            defaultProviderSelect = createCustomSelect('pref-default-provider', buildProviderOptions(providerSnapshot.providers), currentDefault);
            wireProviderSelect(defaultProviderSelect);
            providerRow.querySelector('.custom-select')?.remove();
            providerRow.appendChild(defaultProviderSelect.element);
          }
        });
      }

      providerRow.appendChild(providerLabel);
      providerRow.appendChild(defaultProviderSelect.element);
      content.appendChild(providerRow);

      const row = document.createElement('div');
      row.className = 'modal-toggle-field';

      const label = document.createElement('label');
      label.htmlFor = 'pref-sound-on-waiting';
      label.textContent = 'Play sound when session finishes work';

      const soundCheckbox = document.createElement('input');
      soundCheckbox.type = 'checkbox';
      soundCheckbox.id = 'pref-sound-on-waiting';
      soundCheckbox.checked = appState.preferences.soundOnSessionWaiting;
      soundCheckbox.addEventListener('change', () => {
        appState.setPreference('soundOnSessionWaiting', soundCheckbox.checked);
      });

      row.appendChild(label);
      row.appendChild(soundCheckbox);
      content.appendChild(row);

      const notifRow = document.createElement('div');
      notifRow.className = 'modal-toggle-field';

      const notifLabel = document.createElement('label');
      notifLabel.htmlFor = 'pref-notifications-desktop';
      notifLabel.textContent = 'Desktop notifications when sessions need attention';

      const notificationsCheckbox = document.createElement('input');
      notificationsCheckbox.type = 'checkbox';
      notificationsCheckbox.id = 'pref-notifications-desktop';
      notificationsCheckbox.checked = appState.preferences.notificationsDesktop;
      notificationsCheckbox.addEventListener('change', () => {
        appState.setPreference('notificationsDesktop', notificationsCheckbox.checked);
      });

      notifRow.appendChild(notifLabel);
      notifRow.appendChild(notificationsCheckbox);
      content.appendChild(notifRow);

      const historyRow = document.createElement('div');
      historyRow.className = 'modal-toggle-field';

      const historyLabel = document.createElement('label');
      historyLabel.htmlFor = 'pref-session-history';
      historyLabel.textContent = 'Record session history when sessions close';

      const historyCheckbox = document.createElement('input');
      historyCheckbox.type = 'checkbox';
      historyCheckbox.id = 'pref-session-history';
      historyCheckbox.checked = appState.preferences.sessionHistoryEnabled;
      historyCheckbox.addEventListener('change', () => {
        appState.setPreference('sessionHistoryEnabled', historyCheckbox.checked);
      });

      historyRow.appendChild(historyLabel);
      historyRow.appendChild(historyCheckbox);
      content.appendChild(historyRow);

      const insightsRow = document.createElement('div');
      insightsRow.className = 'modal-toggle-field';

      const insightsLabel = document.createElement('label');
      insightsLabel.htmlFor = 'pref-insights-enabled';
      insightsLabel.textContent = 'Show insight alerts';

      const insightsCheckbox = document.createElement('input');
      insightsCheckbox.type = 'checkbox';
      insightsCheckbox.id = 'pref-insights-enabled';
      insightsCheckbox.checked = appState.preferences.insightsEnabled;
      insightsCheckbox.addEventListener('change', () => {
        appState.setPreference('insightsEnabled', insightsCheckbox.checked);
      });

      insightsRow.appendChild(insightsLabel);
      insightsRow.appendChild(insightsCheckbox);
      content.appendChild(insightsRow);

      const autoTitleRow = document.createElement('div');
      autoTitleRow.className = 'modal-toggle-field';

      const autoTitleLabel = document.createElement('label');
      autoTitleLabel.htmlFor = 'pref-auto-title';
      autoTitleLabel.textContent = 'Auto-name sessions from conversation title';

      const autoTitleCheckbox = document.createElement('input');
      autoTitleCheckbox.type = 'checkbox';
      autoTitleCheckbox.id = 'pref-auto-title';
      autoTitleCheckbox.checked = appState.preferences.autoTitleEnabled;
      autoTitleCheckbox.addEventListener('change', () => {
        appState.setPreference('autoTitleEnabled', autoTitleCheckbox.checked);
      });

      autoTitleRow.appendChild(autoTitleLabel);
      autoTitleRow.appendChild(autoTitleCheckbox);
      content.appendChild(autoTitleRow);

      // Declared up-front so the worktreePerSession change handler (below) can
      // toggle them; they're appended to `content` in visual order further down.
      const superYoloRow = document.createElement('div');
      superYoloRow.className = 'modal-toggle-field';

      const superYoloLabel = document.createElement('label');
      superYoloLabel.htmlFor = 'pref-super-yolo';
      superYoloLabel.textContent = 'Super YOLO: let the agent run without permission prompts (dangerous)';

      const superYoloCheckbox = document.createElement('input');
      superYoloCheckbox.type = 'checkbox';
      superYoloCheckbox.id = 'pref-super-yolo';
      superYoloCheckbox.checked = appState.preferences.superYoloMode === true;
      superYoloCheckbox.disabled = !(appState.preferences.worktreePerSession ?? false);
      superYoloCheckbox.addEventListener('change', () => {
        appState.setPreference('superYoloMode', superYoloCheckbox.checked);
      });

      superYoloRow.appendChild(superYoloLabel);
      superYoloRow.appendChild(superYoloCheckbox);

      const superYoloHint = document.createElement('div');
      superYoloHint.textContent = "Enable 'Create a git worktree per session' first — Super YOLO only runs inside an isolated worktree.";
      superYoloHint.style.cssText = 'font-size:11px;color:var(--text-muted);margin:-4px 0 8px 0;padding-left:2px;';
      superYoloHint.style.display = (appState.preferences.worktreePerSession ?? false) ? 'none' : '';

      const worktreeRow = document.createElement('div');
      worktreeRow.className = 'modal-toggle-field';

      const worktreeLabel = document.createElement('label');
      worktreeLabel.htmlFor = 'pref-worktree-per-session';
      worktreeLabel.textContent = 'Create a git worktree per session (auto-merged on close)';

      const worktreePerSessionCheckbox = document.createElement('input');
      worktreePerSessionCheckbox.type = 'checkbox';
      worktreePerSessionCheckbox.id = 'pref-worktree-per-session';
      worktreePerSessionCheckbox.checked = appState.preferences.worktreePerSession ?? false;
      worktreePerSessionCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreePerSession', worktreePerSessionCheckbox.checked);
        // Super YOLO is hard-gated on worktrees — turning worktrees off force-disables it.
        if (!worktreePerSessionCheckbox.checked && appState.preferences.superYoloMode) {
          appState.setPreference('superYoloMode', false);
          superYoloCheckbox.checked = false;
        }
        superYoloCheckbox.disabled = !worktreePerSessionCheckbox.checked;
        superYoloHint.style.display = worktreePerSessionCheckbox.checked ? 'none' : '';
      });

      worktreeRow.appendChild(worktreeLabel);
      worktreeRow.appendChild(worktreePerSessionCheckbox);
      content.appendChild(worktreeRow);

      const guardrailRow = document.createElement('div');
      guardrailRow.className = 'modal-toggle-field';

      const guardrailLabel = document.createElement('label');
      guardrailLabel.htmlFor = 'pref-worktree-guardrail';
      guardrailLabel.textContent = 'Guard against destructive git ops in worktree sessions (Claude Code only)';

      const guardrailCheckbox = document.createElement('input');
      guardrailCheckbox.type = 'checkbox';
      guardrailCheckbox.id = 'pref-worktree-guardrail';
      guardrailCheckbox.checked = appState.preferences.worktreeGuardrail !== false;
      guardrailCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreeGuardrail', guardrailCheckbox.checked);
      });

      guardrailRow.appendChild(guardrailLabel);
      guardrailRow.appendChild(guardrailCheckbox);
      content.appendChild(guardrailRow);

      content.appendChild(superYoloRow);
      content.appendChild(superYoloHint);

      const linkModulesRow = document.createElement('div');
      linkModulesRow.className = 'modal-toggle-field';

      const linkModulesLabel = document.createElement('label');
      linkModulesLabel.htmlFor = 'pref-worktree-link-node-modules';
      linkModulesLabel.textContent = 'Symlink node_modules into new worktrees (skip reinstall)';

      const linkModulesCheckbox = document.createElement('input');
      linkModulesCheckbox.type = 'checkbox';
      linkModulesCheckbox.id = 'pref-worktree-link-node-modules';
      linkModulesCheckbox.checked = appState.preferences.worktreeLinkNodeModules !== false;
      linkModulesCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreeLinkNodeModules', linkModulesCheckbox.checked);
      });

      linkModulesRow.appendChild(linkModulesLabel);
      linkModulesRow.appendChild(linkModulesCheckbox);
      content.appendChild(linkModulesRow);

      const reviveHistoryRow = document.createElement('div');
      reviveHistoryRow.className = 'modal-toggle-field';

      const reviveHistoryLabel = document.createElement('label');
      reviveHistoryLabel.htmlFor = 'pref-worktree-revive-on-history-resume';
      reviveHistoryLabel.textContent = 'Revive worktree when resuming a session from history';

      const reviveHistoryCheckbox = document.createElement('input');
      reviveHistoryCheckbox.type = 'checkbox';
      reviveHistoryCheckbox.id = 'pref-worktree-revive-on-history-resume';
      reviveHistoryCheckbox.checked = appState.preferences.worktreeReviveOnHistoryResume !== false;
      reviveHistoryCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreeReviveOnHistoryResume', reviveHistoryCheckbox.checked);
      });

      reviveHistoryRow.appendChild(reviveHistoryLabel);
      reviveHistoryRow.appendChild(reviveHistoryCheckbox);
      content.appendChild(reviveHistoryRow);

      const perSessionPortRow = document.createElement('div');
      perSessionPortRow.className = 'modal-toggle-field';

      const perSessionPortLabel = document.createElement('label');
      perSessionPortLabel.htmlFor = 'pref-worktree-per-session-port';
      perSessionPortLabel.textContent = 'Assign a unique PORT to each worktree session (avoid dev server collisions)';

      const perSessionPortCheckbox = document.createElement('input');
      perSessionPortCheckbox.type = 'checkbox';
      perSessionPortCheckbox.id = 'pref-worktree-per-session-port';
      perSessionPortCheckbox.checked = appState.preferences.worktreePerSessionPort !== false;
      perSessionPortCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreePerSessionPort', perSessionPortCheckbox.checked);
      });

      perSessionPortRow.appendChild(perSessionPortLabel);
      perSessionPortRow.appendChild(perSessionPortCheckbox);
      content.appendChild(perSessionPortRow);

      const autoOpenBrowserRow = document.createElement('div');
      autoOpenBrowserRow.className = 'modal-toggle-field';

      const autoOpenBrowserLabel = document.createElement('label');
      autoOpenBrowserLabel.htmlFor = 'pref-worktree-auto-open-browser';
      autoOpenBrowserLabel.textContent = 'Auto-open a linked browser tab on first dev server detection';

      const autoOpenBrowserCheckbox = document.createElement('input');
      autoOpenBrowserCheckbox.type = 'checkbox';
      autoOpenBrowserCheckbox.id = 'pref-worktree-auto-open-browser';
      autoOpenBrowserCheckbox.checked = appState.preferences.worktreeAutoOpenBrowser !== false;
      autoOpenBrowserCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreeAutoOpenBrowser', autoOpenBrowserCheckbox.checked);
      });

      autoOpenBrowserRow.appendChild(autoOpenBrowserLabel);
      autoOpenBrowserRow.appendChild(autoOpenBrowserCheckbox);
      content.appendChild(autoOpenBrowserRow);

      const autoClearRow = document.createElement('div');
      autoClearRow.className = 'modal-toggle-field';

      const autoClearLabel = document.createElement('label');
      autoClearLabel.htmlFor = 'pref-auto-clear-resolved-conflicts';
      autoClearLabel.textContent = 'Auto-clear resolved merge conflicts';

      const autoClearCheckbox = document.createElement('input');
      autoClearCheckbox.type = 'checkbox';
      autoClearCheckbox.id = 'pref-auto-clear-resolved-conflicts';
      autoClearCheckbox.checked = appState.preferences.autoClearResolvedConflicts !== false;
      autoClearCheckbox.addEventListener('change', () => {
        appState.setPreference('autoClearResolvedConflicts', autoClearCheckbox.checked);
      });

      autoClearRow.appendChild(autoClearLabel);
      autoClearRow.appendChild(autoClearCheckbox);
      content.appendChild(autoClearRow);

      const devServerRow = document.createElement('div');
      devServerRow.className = 'modal-toggle-field';

      const devServerLabel = document.createElement('label');
      devServerLabel.htmlFor = 'pref-auto-detect-dev-server';
      devServerLabel.textContent = 'Auto-detect dev server URLs in session output';

      const devServerCheckbox = document.createElement('input');
      devServerCheckbox.type = 'checkbox';
      devServerCheckbox.id = 'pref-auto-detect-dev-server';
      devServerCheckbox.checked = appState.preferences.autoDetectDevServer !== false;
      devServerCheckbox.addEventListener('change', () => {
        appState.setPreference('autoDetectDevServer', devServerCheckbox.checked);
      });

      devServerRow.appendChild(devServerLabel);
      devServerRow.appendChild(devServerCheckbox);
      content.appendChild(devServerRow);

      const summariesRow = document.createElement('div');
      summariesRow.className = 'modal-toggle-field';

      const summariesLabel = document.createElement('label');
      summariesLabel.htmlFor = 'pref-worktree-summaries';
      summariesLabel.textContent = 'Auto-name sessions from worktree commits (uses your CLI credits)';

      const summariesCheckbox = document.createElement('input');
      summariesCheckbox.type = 'checkbox';
      summariesCheckbox.id = 'pref-worktree-summaries';
      summariesCheckbox.checked = appState.preferences.worktreeSummaries !== false;
      summariesCheckbox.addEventListener('change', () => {
        appState.setPreference('worktreeSummaries', summariesCheckbox.checked);
      });

      summariesRow.appendChild(summariesLabel);
      summariesRow.appendChild(summariesCheckbox);
      content.appendChild(summariesRow);

    } else if (section === 'appearance') {
      const themeRow = document.createElement('div');
      themeRow.className = 'modal-toggle-field';

      const themeLabel = document.createElement('label');
      themeLabel.textContent = 'Theme';

      const themeOptions = Object.values(THEMES).map(t => ({ value: t.id, label: t.label }));
      themeSelect = createCustomSelect('pref-theme', themeOptions, appState.preferences.theme ?? DEFAULT_THEME_ID);
      themeSelect.onChange((value) => {
        appState.setPreference('theme', value as ThemeId);
      });

      themeRow.appendChild(themeLabel);
      themeRow.appendChild(themeSelect.element);
      content.appendChild(themeRow);

    } else if (section === 'sidebar') {
      const views = appState.preferences.sidebarViews ?? {
        mcpServers: true,
        agents: true,
        skills: true,
        commands: true,
        gitPanel: true,
        sessionHistory: true,
        readinessSection: true,
      };
      const toggles: { key: keyof typeof views; label: string }[] = [
        { key: 'mcpServers', label: 'MCP Servers' },
        { key: 'agents', label: 'Agents' },
        { key: 'skills', label: 'Skills' },
        { key: 'commands', label: 'Commands' },
        { key: 'gitPanel', label: 'Git Panel' },
        { key: 'readinessSection', label: 'AI Readiness' },
        { key: 'sessionHistory', label: 'Session History' },
      ];

      const checkboxes = {} as Record<keyof typeof views, HTMLInputElement>;
      const commitSidebarViews = () => {
        appState.setPreference('sidebarViews', {
          mcpServers: checkboxes.mcpServers.checked,
          agents: checkboxes.agents.checked,
          skills: checkboxes.skills.checked,
          commands: checkboxes.commands.checked,
          gitPanel: checkboxes.gitPanel.checked,
          sessionHistory: checkboxes.sessionHistory.checked,
          readinessSection: checkboxes.readinessSection.checked,
        });
      };
      for (const toggle of toggles) {
        const row = document.createElement('div');
        row.className = 'modal-toggle-field';

        const label = document.createElement('label');
        label.htmlFor = `pref-sidebar-${toggle.key}`;
        label.textContent = toggle.label;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = `pref-sidebar-${toggle.key}`;
        cb.checked = views[toggle.key] ?? true;
        cb.addEventListener('change', commitSidebarViews);

        row.appendChild(label);
        row.appendChild(cb);
        content.appendChild(row);
        checkboxes[toggle.key] = cb;
      }

      // Footer mode selector
      const currentMode: SidebarFooterMode = appState.preferences.sidebarFooterMode ?? 'cost';
      const footerRow = document.createElement('div');
      footerRow.className = 'modal-toggle-field';
      const footerLabel = document.createElement('label');
      footerLabel.textContent = 'Sidebar footer';
      const footerModeSelect = createCustomSelect(
        'pref-sidebar-footer-mode',
        [
          { value: 'off', label: 'Off' },
          { value: 'cost', label: 'Total Cost' },
          { value: 'window', label: '5h Window Usage' },
        ],
        currentMode,
      );
      footerModeSelect.onChange((v) => {
        appState.setPreference('sidebarFooterMode', v as SidebarFooterMode);
      });
      footerRow.appendChild(footerLabel);
      footerRow.appendChild(footerModeSelect.element);
      content.appendChild(footerRow);

    } else if (section === 'topbar') {
      const items = appState.preferences.topbarItems ?? defaultPreferences.topbarItems!;
      const toggles: { key: keyof typeof items; label: string }[] = [
        { key: 'gitStatus', label: 'Git Status' },
        { key: 'syncRepo', label: 'Sync Repo' },
        { key: 'help', label: 'Help' },
        { key: 'usageStats', label: 'Usage Stats' },
        { key: 'toggleTerminal', label: 'Toggle Terminal' },
        { key: 'mcpInspector', label: 'MCP Inspector' },
        { key: 'toggleSwarm', label: 'Toggle Swarm' },
        { key: 'newSession', label: 'New Session' },
      ];

      const checkboxes = {} as Record<keyof typeof items, HTMLInputElement>;
      const commitTopbarItems = () => {
        appState.setPreference('topbarItems', {
          gitStatus: checkboxes.gitStatus.checked,
          syncRepo: checkboxes.syncRepo.checked,
          help: checkboxes.help.checked,
          usageStats: checkboxes.usageStats.checked,
          toggleTerminal: checkboxes.toggleTerminal.checked,
          mcpInspector: checkboxes.mcpInspector.checked,
          toggleSwarm: checkboxes.toggleSwarm.checked,
          newSession: checkboxes.newSession.checked,
        });
      };
      for (const toggle of toggles) {
        const row = document.createElement('div');
        row.className = 'modal-toggle-field';

        const label = document.createElement('label');
        label.htmlFor = `pref-topbar-${toggle.key}`;
        label.textContent = toggle.label;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = `pref-topbar-${toggle.key}`;
        cb.checked = items[toggle.key] ?? true;
        cb.addEventListener('change', commitTopbarItems);

        row.appendChild(label);
        row.appendChild(cb);
        content.appendChild(row);
        checkboxes[toggle.key] = cb;
      }

    } else if (section === 'shortcuts') {
      renderShortcutsSection(content);

    } else if (section === 'setup') {
      renderSetupSection(content);

    } else if (section === 'about') {
      const aboutDiv = document.createElement('div');
      aboutDiv.className = 'about-section';

      const appName = document.createElement('div');
      appName.className = 'about-app-name';
      appName.textContent = 'Vibeyard';

      const versionLine = document.createElement('div');
      versionLine.className = 'about-version';
      versionLine.textContent = 'Version: loading...';

      const updateRow = document.createElement('div');
      updateRow.className = 'about-update-row';

      const updateBtn = document.createElement('button');
      updateBtn.className = 'about-update-btn';
      updateBtn.textContent = 'Check for Updates';

      const updateStatus = document.createElement('span');
      updateStatus.className = 'about-update-status';

      updateBtn.addEventListener('click', () => {
        updateBtn.disabled = true;
        updateStatus.textContent = 'Checking...';
        window.vibeyard.update.checkNow().then(() => {
          // If no update event fires within a few seconds, show "up to date"
          const timeout = setTimeout(() => {
            updateStatus.textContent = 'You\u2019re up to date.';
            updateBtn.disabled = false;
          }, 5000);
          const unsub = window.vibeyard.update.onAvailable((info) => {
            clearTimeout(timeout);
            updateStatus.textContent = `Update v${info.version} available — downloading...`;
            unsub();
          });
          const unsubErr = window.vibeyard.update.onError(() => {
            clearTimeout(timeout);
            updateStatus.textContent = 'Update check failed.';
            updateBtn.disabled = false;
            unsubErr();
          });
        }).catch(() => {
          updateStatus.textContent = 'Update check failed.';
          updateBtn.disabled = false;
        });
      });

      updateRow.appendChild(updateBtn);
      updateRow.appendChild(updateStatus);

      const linksDiv = document.createElement('div');
      linksDiv.className = 'about-links';

      const ghLink = document.createElement('a');
      ghLink.className = 'about-link';
      ghLink.textContent = 'GitHub';
      ghLink.href = '#';
      ghLink.addEventListener('click', (e) => { e.preventDefault(); window.vibeyard.app.openExternal('https://github.com/elirantutia/vibeyard'); });

      const bugLink = document.createElement('a');
      bugLink.className = 'about-link';
      bugLink.textContent = 'Report a Bug';
      bugLink.href = '#';
      bugLink.addEventListener('click', (e) => { e.preventDefault(); window.vibeyard.app.openExternal('https://github.com/elirantutia/vibeyard/issues'); });

      linksDiv.appendChild(ghLink);
      linksDiv.appendChild(bugLink);

      const communityDiv = document.createElement('div');
      communityDiv.className = 'about-community';
      communityDiv.append(
        'Vibeyard is open source. ',
        (() => { const a = document.createElement('a'); a.className = 'about-link'; a.href = '#'; a.textContent = 'Contribute on GitHub'; a.addEventListener('click', (e) => { e.preventDefault(); window.vibeyard.app.openExternal('https://github.com/elirantutia/vibeyard'); }); return a; })(),
        ' \u2014 and if you find it useful, give it a star!',
      );

      const debugRow = document.createElement('div');
      debugRow.className = 'modal-toggle-field';

      const debugLabel = document.createElement('label');
      debugLabel.htmlFor = 'pref-debug-mode';
      debugLabel.textContent = 'Debug Mode';

      const debugModeCheckbox = document.createElement('input');
      debugModeCheckbox.type = 'checkbox';
      debugModeCheckbox.id = 'pref-debug-mode';
      debugModeCheckbox.checked = appState.preferences.debugMode;
      debugModeCheckbox.addEventListener('change', () => {
        appState.setPreference('debugMode', debugModeCheckbox.checked);
        window.vibeyard.menu.rebuild(debugModeCheckbox.checked);
      });

      debugRow.appendChild(debugLabel);
      debugRow.appendChild(debugModeCheckbox);

      aboutDiv.appendChild(appName);
      aboutDiv.appendChild(versionLine);
      aboutDiv.appendChild(updateRow);
      aboutDiv.appendChild(linksDiv);
      aboutDiv.appendChild(communityDiv);
      aboutDiv.appendChild(debugRow);
      content.appendChild(aboutDiv);

      window.vibeyard.app.getVersion().then((ver) => {
        versionLine.textContent = `Version: ${ver}`;
      });
    }
  }

  function renderShortcutsSection(container: HTMLElement) {
    const grouped = shortcutManager.getAll();

    for (const [category, shortcuts] of grouped) {
      const header = document.createElement('div');
      header.className = 'shortcut-category-header';
      header.textContent = category;
      container.appendChild(header);

      for (const shortcut of shortcuts) {
        const row = document.createElement('div');
        row.className = 'shortcut-row';

        const label = document.createElement('div');
        label.className = 'shortcut-row-label';
        label.textContent = shortcut.label;

        const keyBtn = document.createElement('button');
        keyBtn.className = 'shortcut-key-btn';
        keyBtn.textContent = displayKeys(shortcut.resolvedKeys);

        const hasOverride = shortcutManager.hasOverride(shortcut.id);
        if (hasOverride) {
          keyBtn.classList.add('customized');
        }

        const resetBtn = document.createElement('button');
        resetBtn.className = 'shortcut-reset-btn';
        resetBtn.textContent = 'Reset';
        resetBtn.title = 'Reset to default';
        if (!hasOverride) {
          resetBtn.style.visibility = 'hidden';
        }

        // Click key button to start recording
        keyBtn.addEventListener('click', () => {
          cleanupRecorder();
          keyBtn.textContent = 'Press keys...';
          keyBtn.classList.add('recording');

          const onKeydown = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();

            const accelerator = eventToAccelerator(e);
            if (!accelerator) return; // Bare modifier press

            // Save the override
            shortcutManager.setOverride(shortcut.id, accelerator);
            cleanup();
            // Re-render to update display
            renderSection('shortcuts');
          };

          const onBlur = () => {
            cleanup();
            keyBtn.textContent = displayKeys(shortcutManager.getKeys(shortcut.id));
            keyBtn.classList.remove('recording');
          };

          const cleanup = () => {
            document.removeEventListener('keydown', onKeydown, true);
            keyBtn.removeEventListener('blur', onBlur);
            keyBtn.classList.remove('recording');
            activeRecorder = null;
          };

          document.addEventListener('keydown', onKeydown, true);
          keyBtn.addEventListener('blur', onBlur);
          activeRecorder = { cleanup };
        });

        // Reset button
        resetBtn.addEventListener('click', () => {
          cleanupRecorder();
          shortcutManager.resetOverride(shortcut.id);
          renderSection('shortcuts');
        });

        row.appendChild(label);
        row.appendChild(keyBtn);
        row.appendChild(resetBtn);
        container.appendChild(row);
      }
    }
  }

  function renderCheckItem(parent: HTMLElement, opts: {
    label: string;
    description: string;
    ok: boolean;
    statusText: string;
    helpText?: string;
    onFix?: () => Promise<void>;
  }) {
    const row = document.createElement('div');
    row.className = 'setup-check-row';

    const icon = document.createElement('span');
    icon.className = opts.ok ? 'setup-check-icon ok' : 'setup-check-icon error';
    icon.textContent = opts.ok ? '\u2713' : '\u2717';

    const info = document.createElement('div');
    info.className = 'setup-check-info';

    const title = document.createElement('div');
    title.className = 'setup-check-label';
    title.textContent = opts.label;

    const desc = document.createElement('div');
    desc.className = 'setup-check-desc';
    desc.textContent = opts.description;

    info.appendChild(title);
    info.appendChild(desc);

    if (!opts.ok && opts.helpText) {
      const help = document.createElement('div');
      help.className = 'setup-check-help';
      help.textContent = opts.helpText;
      info.appendChild(help);
    }

    const status = document.createElement('div');
    status.className = opts.ok ? 'setup-check-status ok' : 'setup-check-status error';
    status.textContent = opts.statusText;

    row.appendChild(icon);
    row.appendChild(info);
    row.appendChild(status);

    const { onFix } = opts;
    if (onFix) {
      const btn = document.createElement('button');
      btn.className = 'setup-fix-btn';
      btn.textContent = 'Fix';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Fixing\u2026';
        try {
          await onFix();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Fix';
        }
      });
      row.appendChild(btn);
    }

    parent.appendChild(row);
  }

  async function fixAndRerender(providerId?: string) {
    await window.vibeyard.settings.reinstall(providerId);
    renderSection('setup');
  }

  function renderProviderHeader(parent: HTMLElement, displayName: string) {
    const header = document.createElement('div');
    header.className = 'setup-provider-header';
    header.textContent = displayName;
    parent.appendChild(header);
  }

  interface ProviderStatus {
    meta: CliProviderMeta;
    validation: SettingsValidationResult;
    binary: { ok: boolean; message: string };
  }

  async function fetchProviderStatuses(): Promise<ProviderStatus[]> {
    const providers = await window.vibeyard.provider.listProviders();
    return Promise.all(
      providers.map(meta =>
        Promise.all([
          window.vibeyard.settings.validate(meta.id),
          window.vibeyard.provider.checkBinary(meta.id),
        ]).then(([validation, binary]) => ({ meta, validation, binary })),
      ),
    );
  }

  function hasProviderIssue({ meta, validation, binary }: ProviderStatus): boolean {
    if (!binary.ok) return true;
    if ((meta.capabilities.costTracking || meta.capabilities.contextWindow) && validation.statusLine !== 'vibeyard') return true;
    if (meta.capabilities.hookStatus && validation.hooks !== 'complete') return true;
    return false;
  }

  async function renderSetupSection(container: HTMLElement) {
    const section = document.createElement('div');
    section.className = 'setup-section';

    const loading = document.createElement('div');
    loading.className = 'setup-loading';
    loading.textContent = 'Checking configuration\u2026';
    section.appendChild(loading);
    container.appendChild(section);

    const results = await fetchProviderStatuses();

    if (currentSection !== 'setup') return;

    applySetupBadge(results.some(hasProviderIssue));

    section.innerHTML = '';

    for (const { meta, validation, binary } of results) {
      renderProviderHeader(section, meta.displayName);

      renderCheckItem(section, {
        label: meta.displayName,
        description: `The ${meta.binaryName} binary must be installed for sessions to work.`,
        ok: binary.ok,
        statusText: binary.ok ? 'Installed' : 'Not found',
        helpText: binary.ok ? undefined : binary.message,
      });

      if (!binary.ok) continue;

      const { capabilities } = meta;

      if (capabilities.costTracking || capabilities.contextWindow) {
        const slOk = validation.statusLine === 'vibeyard';
        let slStatus = 'Configured';
        if (validation.statusLine === 'missing') slStatus = 'Not configured';
        else if (validation.statusLine === 'foreign') slStatus = 'Overwritten by another tool';

        renderCheckItem(section, {
          label: 'Status Line',
          description: 'Required for cost tracking and context window monitoring.',
          ok: slOk,
          statusText: slStatus,
          onFix: slOk ? undefined : () => fixAndRerender(meta.id),
        });
      }

      if (capabilities.hookStatus) {
        const hooksOk = validation.hooks === 'complete';
        let hooksStatus = 'All hooks installed';
        if (validation.hooks === 'missing') hooksStatus = 'No hooks installed';
        else if (validation.hooks === 'partial') hooksStatus = 'Some hooks missing';

        renderCheckItem(section, {
          label: 'Session Hooks',
          description: 'Required for session activity tracking.',
          ok: hooksOk,
          statusText: hooksStatus,
          onFix: hooksOk ? undefined : () => fixAndRerender(meta.id),
        });

        const hookList = document.createElement('div');
        hookList.className = 'setup-hook-details';
        for (const [event, installed] of Object.entries(validation.hookDetails)) {
          const item = document.createElement('div');
          item.className = 'setup-hook-item';
          const icon = document.createElement('span');
          icon.className = installed ? 'setup-check-icon ok' : 'setup-check-icon error';
          icon.textContent = installed ? '\u2713' : '\u2717';
          const name = document.createElement('span');
          name.className = 'setup-hook-name';
          name.textContent = event;
          item.appendChild(icon);
          item.appendChild(name);
          hookList.appendChild(item);
        }
        section.appendChild(hookList);

        if (capabilities.costTracking && validation.statusLine !== 'vibeyard' && !hooksOk) {
          const fixAllRow = document.createElement('div');
          fixAllRow.className = 'setup-fix-all-row';

          const fixAllBtn = document.createElement('button');
          fixAllBtn.className = 'setup-fix-btn';
          fixAllBtn.textContent = 'Fix All';
          fixAllBtn.addEventListener('click', async () => {
            fixAllBtn.disabled = true;
            fixAllBtn.textContent = 'Fixing\u2026';
            try {
              await fixAndRerender(meta.id);
            } catch {
              fixAllBtn.disabled = false;
              fixAllBtn.textContent = 'Fix All';
            }
          });

          fixAllRow.appendChild(fixAllBtn);
          section.appendChild(fixAllRow);
        }
      }
    }
  }

  function applySetupBadge(hasIssue: boolean) {
    const setupItem = menuItems.get('setup');
    if (setupItem) {
      setupItem.classList.toggle('has-badge', hasIssue);
    }
  }

  async function updateSetupBadge() {
    const results = await fetchProviderStatuses();
    applySetupBadge(results.some(hasProviderIssue));
  }
  updateSetupBadge();

  // Menu click handler
  menu.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('.preferences-menu-item') as HTMLElement | null;
    if (target && target.dataset.section) {
      renderSection(target.dataset.section as Section);
    }
  });

  // Show initial section
  renderSection('general');

  btnConfirm.textContent = 'Done';
  overlay.classList.remove('hidden');

  // Clean up previous listeners
  if ((overlay as any)._cleanup) {
    (overlay as any)._cleanup();
    (overlay as any)._cleanup = null;
  }

  const handleConfirm = () => {
    cleanupRecorder();
    closeModal();
    modal.classList.remove('modal-wide');
    btnConfirm.textContent = 'Create';
  };

  const handleCancel = () => {
    cleanupRecorder();
    const debugModeWasChanged = appState.preferences.debugMode !== snapshot.debugMode;
    for (const key of Object.keys(snapshot) as (keyof Preferences)[]) {
      if (JSON.stringify(appState.preferences[key]) !== JSON.stringify(snapshot[key])) {
        appState.setPreference(key, snapshot[key] as never);
      }
    }
    // setPreference doesn't rebuild the native menu — only the change listener does.
    if (debugModeWasChanged) {
      window.vibeyard.menu.rebuild(snapshot.debugMode);
    }
    closeModal();
    modal.classList.remove('modal-wide');
    btnConfirm.textContent = 'Create';
  };

  const handleKeydown = (e: KeyboardEvent) => {
    // Don't intercept if we're recording a shortcut
    if (activeRecorder) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      handleConfirm();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  btnConfirm.addEventListener('click', handleConfirm);
  btnCancel.addEventListener('click', handleCancel);
  document.addEventListener('keydown', handleKeydown);

  (overlay as any)._cleanup = () => {
    cleanupRecorder();
    if (defaultProviderSelect) defaultProviderSelect.destroy();
    if (themeSelect) themeSelect.destroy();
    btnConfirm.removeEventListener('click', handleConfirm);
    btnCancel.removeEventListener('click', handleCancel);
    document.removeEventListener('keydown', handleKeydown);
  };
}
