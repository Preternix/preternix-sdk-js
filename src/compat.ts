import type * as Mapper from './vendor/preternix_compat.mjs';

let loaded: Promise<typeof Mapper> | undefined;

/**
 * The column mapper of the Preternix drop-in migrator, loaded on first use so runs without `compat` never parse
 * its tables. Also published on its own as `@preternix/sdk/compat`.
 */
export function loadCompat(): Promise<typeof Mapper> {
  loaded ??= import('./vendor/preternix_compat.mjs');
  return loaded;
}
