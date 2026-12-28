import { parseArgs } from 'node:util';

// --名前 値 の形の引数を読む。書かなかったものは、既定の値になる
export function readArgs<T extends Record<string, string>>(defaults: T): Record<keyof T, string> {
  const options = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, { type: 'string' as const, default: value }]));
  return parseArgs({ options }).values as Record<keyof T, string>;
}
