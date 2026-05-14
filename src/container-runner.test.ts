import { describe, expect, it, vi, beforeEach } from 'vitest';

// --- Hoisted mock variables (accessible inside vi.mock factory closures) ---
const { mockReadEnvFile, mockEnsureAgent, mockApplyContainerConfig } = vi.hoisted(() => ({
  mockReadEnvFile: vi.fn<(keys: string[]) => Record<string, string>>(),
  mockEnsureAgent: vi.fn().mockResolvedValue(undefined),
  mockApplyContainerConfig: vi.fn().mockImplementation(async (args: string[]) => {
    args.push('--label', 'onecli=mock');
    return true;
  }),
}));

// --- Mocks ---

vi.mock('./log.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('./env.js', () => ({
  readEnvFile: (...args: unknown[]) => mockReadEnvFile(args[0] as string[]),
}));

vi.mock('./config.js', () => ({
  CONTAINER_IMAGE: 'nanoclaw:latest',
  CONTAINER_IMAGE_BASE: 'nanoclaw-base:latest',
  CONTAINER_INSTALL_LABEL: 'nanoclaw-install=test',
  DATA_DIR: '/tmp/nc-data',
  GROUPS_DIR: '/tmp/nc-groups',
  ONECLI_API_KEY: 'test-key',
  ONECLI_URL: 'http://localhost:9999',
  TIMEZONE: 'UTC',
}));

vi.mock('@onecli-sh/sdk', () => ({
  OneCLI: function () {
    return {
      ensureAgent: mockEnsureAgent,
      applyContainerConfig: mockApplyContainerConfig,
    };
  },
}));

vi.mock('./container-runtime.js', () => ({
  CONTAINER_RUNTIME_BIN: 'docker',
  hostGatewayArgs: vi.fn().mockReturnValue([]),
  readonlyMountArgs: vi.fn().mockImplementation((h: string, c: string) => ['-v', `${h}:${c}:ro`]),
  stopContainer: vi.fn(),
}));

vi.mock('./container-config.js', () => ({ materializeContainerJson: vi.fn() }));
vi.mock('./db/container-configs.js', () => ({
  getContainerConfig: vi.fn(),
  updateContainerConfigScalars: vi.fn(),
  updateContainerConfigJson: vi.fn(),
}));
vi.mock('./db/session-db.js', () => ({ upsertHostDestination: vi.fn() }));
vi.mock('./claude-md-compose.js', () => ({ composeGroupClaudeMd: vi.fn() }));
vi.mock('./db/agent-groups.js', () => ({ getAgentGroup: vi.fn() }));
vi.mock('./db/connection.js', () => ({ getDb: vi.fn(), hasTable: vi.fn() }));
vi.mock('./group-init.js', () => ({ initGroupFilesystem: vi.fn() }));
vi.mock('./modules/typing/index.js', () => ({ stopTypingRefresh: vi.fn() }));
vi.mock('./channels/host-replies.js', () => ({ clearHostReplies: vi.fn() }));
vi.mock('./modules/mount-security/index.js', () => ({ validateAdditionalMounts: vi.fn().mockReturnValue([]) }));
vi.mock('./providers/index.js', () => ({}));
vi.mock('./providers/provider-container-registry.js', () => ({
  getProviderContainerConfig: vi.fn().mockReturnValue(null),
}));
vi.mock('./session-manager.js', () => ({
  heartbeatPath: vi.fn().mockReturnValue('/tmp/hb'),
  inboundDbPath: vi.fn().mockReturnValue('/tmp/inbound.db'),
  markContainerRunning: vi.fn(),
  markContainerStopped: vi.fn(),
  openInboundDb: vi.fn(),
  sessionDir: vi.fn().mockReturnValue('/tmp/sess'),
  writeSessionRouting: vi.fn(),
}));

import { resolveProviderName, buildContainerArgs, writeGhTokenEnvFile } from './container-runner.js';

beforeEach(() => {
  vi.clearAllMocks();
  mockReadEnvFile.mockReturnValue({});
});

// --- helpers ---

function makeAgentGroup(overrides: Partial<{ id: string; name: string; folder: string }> = {}) {
  return {
    id: 'grp-1',
    name: 'test-group',
    folder: 'test-group',
    agent_provider: null,
    created_at: '2026-01-01',
    ...overrides,
  };
}

function makeContainerConfig(overrides: Partial<{ imageTag: string; skills: string[] | 'all' }> = {}) {
  return {
    imageTag: '',
    skills: [] as string[],
    additionalMounts: [],
    mcpServers: {} as Record<string, import('./container-config.js').McpServerConfig>,
    packages: { apt: [] as string[], npm: [] as string[] },
    ...overrides,
  };
}

describe('resolveProviderName', () => {
  it('prefers session over container config', () => {
    expect(resolveProviderName('codex', 'claude')).toBe('codex');
  });

  it('falls back to container config when session is null', () => {
    expect(resolveProviderName(null, 'opencode')).toBe('opencode');
  });

  it('defaults to claude when nothing is set', () => {
    expect(resolveProviderName(null, undefined)).toBe('claude');
  });

  it('lowercases the resolved name', () => {
    expect(resolveProviderName('CODEX', null)).toBe('codex');
    expect(resolveProviderName(null, 'Claude')).toBe('claude');
  });

  it('treats empty string as unset (falls through)', () => {
    expect(resolveProviderName('', 'opencode')).toBe('opencode');
    expect(resolveProviderName(null, '')).toBe('claude');
  });
});

describe('buildContainerArgs — GH_TOKEN security', () => {
  it('does not expose GH_TOKEN as a -e flag in the docker CLI args', async () => {
    mockReadEnvFile.mockReturnValue({ GH_TOKEN: 'ghp_secret123' });

    const args = await buildContainerArgs(
      [],
      'test-container',
      makeAgentGroup(),
      makeContainerConfig(),
      'claude',
      {},
      undefined,
    );

    // GH_TOKEN must NOT appear as a -e KEY=VALUE argument — that would expose
    // the token in /proc/<pid>/cmdline and ps aux output on the host.
    const joinedArgs = args.join(' ');
    expect(joinedArgs).not.toContain('GH_TOKEN=ghp_secret123');
    expect(joinedArgs).not.toContain('-e GH_TOKEN');
  });
});

describe('writeGhTokenEnvFile — secure env-file injection', () => {
  it('creates a chmod-600 env file and returns --env-file arg pair', () => {
    const result = writeGhTokenEnvFile('ghp_testtoken99');

    expect(result).toBeDefined();
    expect(result.argPair).toEqual(['--env-file', expect.stringMatching(/gh\.env$/)]);

    // File must exist and contain the token
    const fs = require('fs') as typeof import('fs');
    const content = fs.readFileSync(result.argPair[1], 'utf-8');
    expect(content).toBe('GH_TOKEN=ghp_testtoken99\n');

    // File must be owner-read-only (mode 0o600)
    const stat = fs.statSync(result.argPair[1]);
    expect(stat.mode & 0o777).toBe(0o600);

    // Cleanup must unlink the file and its parent temp dir
    result.cleanup();
    expect(fs.existsSync(result.argPair[1])).toBe(false);
  });
});
