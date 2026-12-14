import type { ZodType } from "zod";

/**
 * A zod schema built on first use instead of at import time (T-989).
 *
 * zod builds a schema when its definition runs, and the barrel file pulls in
 * every schema module. Defined eagerly, they would all be constructed before
 * any CLI command starts: about 2200 instances, about 100 ms on QuickJS.
 *
 * The value returned is a Proxy standing in for the schema, not the schema
 * itself: the two are different objects. Anything read through the Proxy —
 * `.parse`, `.optional()`, `.shape` — reaches the built schema, so methods
 * bind to it and derived schemas are ordinary zod instances. Code comparing
 * object identity, or printing the value with `console.log`, sees the Proxy.
 */
export function lazySchema<T extends ZodType>(build: () => T): T {
  let built: T | undefined;
  const schema = (): T => {
    built ??= build();
    return built;
  };
  return new Proxy(Object.create(null) as T, {
    get: (_target, key) => {
      const target = schema();
      return Reflect.get(target, key, target);
    },
    set: (_target, key, value) => Reflect.set(schema(), key, value),
    has: (_target, key) => Reflect.has(schema(), key),
    ownKeys: () => Reflect.ownKeys(schema()),
    getOwnPropertyDescriptor: (_target, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(schema(), key);
      // zod defines `_zod` and `_def` non-configurable, and a Proxy may not
      // report a non-configurable property its (empty) target lacks: passing
      // the descriptor through unchanged throws a TypeError.
      return descriptor && { ...descriptor, configurable: true };
    },
    defineProperty: (_target, key, descriptor) =>
      Reflect.defineProperty(schema(), key, descriptor),
    deleteProperty: (_target, key) => Reflect.deleteProperty(schema(), key),
    getPrototypeOf: () => Reflect.getPrototypeOf(schema()),
  });
}
