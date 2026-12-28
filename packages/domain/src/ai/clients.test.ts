import { codexToml, formFields, mcpServersJson, setupFor } from './clients';

describe('the settings an AI application is given (ADR 0057)', () => {
  const win = setupFor('C:\\Users\\Example User\\AppData\\Roaming\\ResearchBase\\ai-applications\\researchbase-mcp.cjs', 'C:\\Users\\Example User\\AppData\\Roaming\\ResearchBase');
  it('Codex’s TOML keeps Windows paths and spaces whole', () => {
    const t = codexToml(win);
    expect(t).toBe([
      '[mcp_servers.researchbase]',
      'command = "node"',
      'args = ["C:\\\\Users\\\\Example User\\\\AppData\\\\Roaming\\\\ResearchBase\\\\ai-applications\\\\researchbase-mcp.cjs"]',
      'env = { RESEARCHBASE_FOLDER = "C:\\\\Users\\\\Example User\\\\AppData\\\\Roaming\\\\ResearchBase" }',
    ].join('\n'));
  });
  it('a quotation mark in a path is escaped, not ended on', () => {
    expect(codexToml(setupFor('/home/a"b/s.cjs', '/home/a"b'))).toContain('args = ["/home/a\\"b/s.cjs"]');
  });
  it('the JSON form parses back to the same command', () => {
    expect(JSON.parse(mcpServersJson(win))).toEqual({ mcpServers: { researchbase: { command: 'node', args: [win.script], env: { RESEARCHBASE_FOLDER: win.folder } } } });
  });
  it('the form’s fields name the type STDIO and the folder', () => {
    expect(formFields(win).map((f) => f.label)).toEqual(['Name', 'Type', 'Command', 'Arguments', 'Environment variable']);
    expect(formFields(win)[1]!.value).toBe('STDIO');
  });
});
