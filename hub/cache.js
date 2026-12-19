import { watch } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';

const MAX_ENTRIES = 128;

/**
 * Fingerprint a file from nanosecond stat fields so both atomic renames
 * (inode change) and rapid in-place overwrites (mtimeNs/ctimeNs change)
 * invalidate immediately.
 *
 * @param {import('node:fs').BigIntStats} info
 */
function stamp(info) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

/**
 * Cache parsed file contents in memory keyed by path, revalidating with a
 * single nanosecond `stat()` plus a non-persistent `fs.watch` invalidation
 * hook. Edits, atomic renames, and deletions take effect on the next call
 * without a server restart.
 *
 * @template T
 * @param {(text: string) => T} parse
 * @param {{maxEntries?: number}} [options]
 */
export function createFileCache(parse, options = {}) {
  const limit = options.maxEntries ?? MAX_ENTRIES;
  /** @type {Map<string, {stamp: string, value: T, watcher?: import('node:fs').FSWatcher}>} */
  const entries = new Map();

  /** @param {string} file */
  function evict(file) {
    const existing = entries.get(file);
    if (!existing) return;
    entries.delete(file);
    try {
      existing.watcher?.close();
    } catch {
      // Ignore watcher close errors on already-removed paths.
    }
  }

  /**
   * @param {string} file
   * @returns {Promise<T>}
   */
  async function get(file) {
    let info;
    try {
      info = await stat(file, { bigint: true });
    } catch (error) {
      evict(file);
      throw error;
    }
    const key = stamp(info);
    const hit = entries.get(file);
    if (hit && hit.stamp === key) {
      // Refresh LRU order.
      entries.delete(file);
      entries.set(file, hit);
      return hit.value;
    }
    let text = await readFile(file, 'utf8');
    // Only cache text read while the fingerprint held still: a write between
    // the read and the re-stat would otherwise pin old contents to new metadata.
    let before = key;
    let after = stamp(await stat(file, { bigint: true }));
    for (let tries = 0; after !== before; tries++) {
      if (tries >= 3) {
        evict(file);
        return parse(text);
      }
      before = after;
      text = await readFile(file, 'utf8');
      after = stamp(await stat(file, { bigint: true }));
    }
    const value = parse(text);
    evict(file);
    while (entries.size >= limit) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      evict(oldest);
    }
    /** @type {import('node:fs').FSWatcher | undefined} */
    let watcher;
    try {
      watcher = watch(file, { persistent: false }, () => evict(file));
      watcher.on('error', () => evict(file));
    } catch {
      // Environments without fs.watch still revalidate via nanosecond stat().
    }
    entries.set(file, { stamp: after, value, watcher });
    return value;
  }

  function clear() {
    for (const file of [...entries.keys()]) evict(file);
  }

  return { get, evict, clear };
}

const tokenCache = createFileCache((text) => text.trim());

/**
 * Read a trimmed bearer token file with in-memory caching.
 *
 * @param {string} file
 */
export function readTokenFile(file) {
  return tokenCache.get(file);
}
