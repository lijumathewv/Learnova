import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('API health route is defined', () => { const src = readFileSync(new URL('../src/module.ts', import.meta.url), 'utf8'); assert.match(src, /Controller\('health'\)/); });
