import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkCall, describeChange, diff, insideProject, projectName } from '../server/guard.ts';

test('paths: only ordinary files inside the project', () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-guard-')));
  const root = path.join(base, 'site');
  const other = path.join(base, 'site-other');
  fs.mkdirSync(root);
  fs.mkdirSync(other);
  fs.symlinkSync(other, path.join(root, 'link'), 'junction');
  assert.equal(insideProject(root, 'css/new/site.css'), 'css/new/site.css');
  assert.equal(insideProject(root, path.join(root, 'a.js')), 'a.js');
  for (const bad of ['', '../x', '..\\site-other\\x', path.join(other, 'x'), 'link/x', '\\\\server\\share\\x', '//server/x', '\\\\?\\C:\\x', 'C:\\Windows\\x', 'a.txt:hidden',
    '.env', '.ENV.local', '.env.', '.env ', '.git/hooks/pre-commit', '.claude/settings.json', '.vscode/tasks.json', 'node_modules/x/index.js', 'keys/server.pem', 'id_rsa', 'a\0b'])
    assert.throws(() => insideProject(root, bad), Error, JSON.stringify(bad));
  for (const pattern of ['../*', 'C:/**', '/etc/*', '~/*']) assert.throws(() => checkCall(root, 'Glob', { pattern }));
  assert.equal(checkCall(root, 'Glob', { pattern: '**/*.ts' }), 'read');
  for (const tool of ['Bash', 'PowerShell', 'WebFetch', 'NotebookEdit', 'Agent', 'mcp__x__y']) assert.throws(() => checkCall(root, tool, {}));
  assert.throws(() => checkCall(root, 'Write', { file_path: 'big.txt', content: 'x'.repeat(200_001) }));
  fs.rmSync(base, { recursive: true, force: true });
});

test('names and previews', () => {
  assert.equal(projectName('Coffee Timer!'), 'coffee-timer');
  assert.equal(projectName('../../Windows'), 'windows');
  for (const bad of ['', '..', 'CON', 'nul']) assert.throws(() => projectName(bad));
  assert.deepEqual(diff('', 'a\nb'), [{ mark: '+', text: 'a' }, { mark: '+', text: 'b' }]);
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-diff-')));
  fs.writeFileSync(path.join(root, 'a.txt'), 'x\r\ny\r\nx');
  const marks = (input: object) => describeChange(root, 'Edit', { file_path: 'a.txt', old_string: 'x', new_string: '$&z', ...input }).lines.map((l) => l.mark + l.text);
  assert.deepEqual(marks({}), ['-x', '+$&z', ' y', ' x']);
  assert.deepEqual(marks({ replace_all: true }), ['-x', '-y', '-x', '+$&z', '+y', '+$&z']);
  fs.rmSync(root, { recursive: true, force: true });
});
