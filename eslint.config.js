import js from '@eslint/js';
import plugin_jsdoc from 'eslint-plugin-jsdoc';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules', 'coverage', 'dist', '.beads']
  },
  js.configs.recommended,
  plugin_jsdoc.configs['flat/contents-typescript-flavor-error'],
  {
    settings: {
      jsdoc: {
        mode: 'typescript',
        preferredTypes: {
          object: 'Object'
        }
      }
    },
    rules: {
      'jsdoc/check-line-alignment': 'warn',
      'jsdoc/tag-lines': ['warn', 'never', { startLines: 1 }],
      'jsdoc/text-escaping': 'off',
      'jsdoc/require-hyphen-before-param-description': 'warn'
    }
  },
  {
    files: ['scripts/**/*.js', 'hub/**/*.js'],
    languageOptions: {
      globals: globals.node
    }
  }
]);
