import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

// systemd only warns on a malformed line and drops it; this fails instead.
test('every unit file line is a section, comment or Key=value', () => {
  const dir = new URL('units/', import.meta.url);
  for (const name of readdirSync(dir)) {
    readFileSync(new URL(name, dir), 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (!line.trim() || /^[#;]/.test(line) || /^\[\w+\]$/.test(line))
          return;
        assert.match(
          line,
          /^[A-Za-z]+=/,
          `${name}:${index + 1} is not Key=value; systemd ignores it: "${line}"`
        );
      });
  }
});
