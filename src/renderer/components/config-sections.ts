import { appState } from '../state.js';
import { showMcpAddModal } from './mcp-add-modal.js';
import type { ProviderConfig, ProviderId, McpServer, Agent, Skill, Command } from '../types.js';

const collapsed: Record<string, boolean> = {};
type ConfigSectionId = 'mcp' | 'agents' | 'skills' | 'commands';
const sectionEls: Partial<Record<ConfigSectionId, HTMLElement>> = {};

function scopeBadge(scope: 'user' | 'project'): string {
  return `<span class="scope-badge ${scope}">${scope}</span>`;
}

function renderSection(id: ConfigSectionId, title: string, items: HTMLElement[], count: number, onAdd?: () => void): HTMLElement {
  const section = document.createElement('div');
  section.className = 'config-section';

  const isCollapsed = collapsed[id] ?? true;

  const header = document.createElement('div');
  header.className = 'config-section-header';
  header.innerHTML = `<span class="config-section-toggle ${isCollapsed ? 'collapsed' : ''}">&#x25BC;</span>${title}<span class="config-section-count">${count}</span>`;

  if (onAdd) {
    const addBtn = document.createElement('button');
    addBtn.className = 'config-section-add-btn';
    addBtn.textContent = '+';
    addBtn.title = `Add ${title.replace(/s$/, '')}`;
    addBtn.addEventListener('click', (e) => { e.stopPropagation(); onAdd(); });
    header.appendChild(addBtn);
  }

  const body = document.createElement('div');
  body.className = `config-section-body${isCollapsed ? ' hidden' : ''}`;

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'config-empty';
    empty.textContent = 'None configured';
    body.appendChild(empty);
  } else {
    items.forEach(el => body.appendChild(el));
  }

  header.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.config-section-add-btn')) return;
    collapsed[id] = !collapsed[id];
    const toggle = header.querySelector('.config-section-toggle')!;
    toggle.classList.toggle('collapsed');
    body.classList.toggle('hidden');
  });

  section.appendChild(header);
  section.appendChild(body);
  return section;
}

function openConfigFile(filePath: string): void {
  const project = appState.activeProject;
  if (project && filePath) {
    appState.addFileReaderSession(project.id, filePath);
  }
}

function mcpItem(server: McpServer): HTMLElement {
  const el = document.createElement('div');
  el.className = 'config-item config-item-clickable';
  el.innerHTML = `<span class="config-item-name">${esc(server.name)}</span><span class="config-item-detail">${esc(server.status)}</span>${scopeBadge(server.scope)}`;

  const removeBtn = document.createElement('button');
  removeBtn.className = 'config-item-remove-btn';
  removeBtn.textContent = '\u00d7';
  removeBtn.title = 'Remove server';
  removeBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm(`Remove MCP server "${server.name}"?`)) return;
    const projectPath = appState.activeProject?.path;
    await window.vibeyard.mcp.removeServer(server.name, server.filePath, server.scope, projectPath);
    refresh();
  });
  el.appendChild(removeBtn);

  el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.config-item-remove-btn')) return;
    openConfigFile(server.filePath);
  });
  return el;
}

function agentItem(agent: Agent): HTMLElement {
  const el = document.createElement('div');
  el.className = 'config-item config-item-clickable';
  el.innerHTML = `<span class="config-item-name">${esc(agent.name)}</span><span class="config-item-detail">${esc(agent.model)}</span>${scopeBadge(agent.scope)}`;
  el.addEventListener('click', () => openConfigFile(agent.filePath));
  return el;
}

function skillItem(skill: Skill): HTMLElement {
  const el = document.createElement('div');
  el.className = 'config-item config-item-clickable';
  el.innerHTML = `<span class="config-item-name">${esc(skill.name)}</span><span class="config-item-detail">${esc(skill.description)}</span>${scopeBadge(skill.scope)}`;
  el.addEventListener('click', () => openConfigFile(skill.filePath));
  return el;
}

function commandItem(cmd: Command): HTMLElement {
  const el = document.createElement('div');
  el.className = 'config-item config-item-clickable';
  el.innerHTML = `<span class="config-item-name">/${esc(cmd.name)}</span><span class="config-item-detail">${esc(cmd.description)}</span>${scopeBadge(cmd.scope)}`;
  el.addEventListener('click', () => openConfigFile(cmd.filePath));
  return el;
}

function esc(s: string): string {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function applyVisibility(): void {
  const views = appState.preferences.sidebarViews;
  if (!views) return;
  sectionEls.mcp?.classList.toggle('hidden', !views.mcpServers);
  sectionEls.agents?.classList.toggle('hidden', !views.agents);
  sectionEls.skills?.classList.toggle('hidden', !views.skills);
  sectionEls.commands?.classList.toggle('hidden', !views.commands);
}

export function getConfigProviderId(): ProviderId {
  const project = appState.activeProject;
  if (!project) return 'claude';

  const activeSession = appState.activeSession;
  if (activeSession && !activeSession.type) {
    return (activeSession.providerId || 'claude') as ProviderId;
  }

  const recentCliSession = [...project.sessions].reverse().find(session => !session.type);
  return (recentCliSession?.providerId || 'claude') as ProviderId;
}

function clearSectionEls(): void {
  sectionEls.mcp = undefined;
  sectionEls.agents = undefined;
  sectionEls.skills = undefined;
  sectionEls.commands = undefined;
}

async function refresh(): Promise<void> {
  const container = document.getElementById('config-sections');
  if (!container) return;

  const project = appState.activeProject;
  if (!project) {
    container.replaceChildren();
    clearSectionEls();
    return;
  }

  // Only show loading indicator on first render (when container is empty)
  const isFirstLoad = container.children.length === 0;
  if (isFirstLoad) {
    container.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'config-loading';
    loading.textContent = 'Loading...';
    container.appendChild(loading);
  }

  const providerId = getConfigProviderId();
  let config: ProviderConfig;
  try {
    config = await window.vibeyard.provider.getConfig(providerId, project.path);
  } catch {
    container.replaceChildren();
    clearSectionEls();
    return;
  }

  container.replaceChildren();
  clearSectionEls();

  const sections: Array<{ key: ConfigSectionId; title: string; items: HTMLElement[]; count: number; onAdd?: () => void; skip?: boolean }> = [
    {
      key: 'mcp',
      title: 'MCP Servers',
      items: config.mcpServers.map(mcpItem),
      count: config.mcpServers.length,
      onAdd: providerId === 'claude' ? () => showMcpAddModal(() => refresh()) : undefined,
    },
    { key: 'agents', title: 'Agents', items: config.agents.map(agentItem), count: config.agents.length },
    { key: 'skills', title: 'Skills', items: config.skills.map(skillItem), count: config.skills.length },
    {
      key: 'commands',
      title: 'Commands',
      items: config.commands.map(commandItem),
      count: config.commands.length,
      // Codex provider doesn't expose user slash commands
      skip: providerId === 'codex',
    },
  ];

  for (const s of sections) {
    if (s.skip) continue;
    const el = renderSection(s.key, s.title, s.items, s.count, s.onAdd);
    sectionEls[s.key] = el;
    container.appendChild(el);
  }

  applyVisibility();
}

function watchActiveProject(): void {
  const project = appState.activeProject;
  if (project) {
    window.vibeyard.provider.watchProject(getConfigProviderId(), project.path);
  }
}

export function initConfigSections(): void {
  appState.on('project-changed', () => { watchActiveProject(); refresh(); });
  appState.on('state-loaded', () => { watchActiveProject(); refresh(); });
  appState.on('session-changed', () => { watchActiveProject(); refresh(); });
  appState.on('preferences-changed', () => applyVisibility());
  window.vibeyard.provider.onConfigChanged(() => refresh());
}
