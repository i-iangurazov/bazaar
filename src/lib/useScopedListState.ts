"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore, type SetStateAction } from "react";
import { useScopedLocalStorageState } from "./useScopedLocalStorageState";

import { hasListUrl, readListUrl, writeListUrl, type ListUrlField } from "./list-url-state";

export { commonListFields, readListUrl, type ListUrlField } from "./list-url-state";

const eventName = "bazaar:list-state";
const subscribe = (listener: () => void) => {
  window.addEventListener("popstate", listener);
  window.addEventListener(eventName, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(eventName, listener);
  };
};
const snapshot = () => window.location.search;

/** Native history preserves list state on refresh/back without a server navigation per keystroke. */
export function useScopedListState<T>(options: {
  pathname: string;
  storageKey: string | null;
  defaultValue: T;
  parse: (raw: string) => T | null;
  fields: readonly ListUrlField[];
  serverSearch?: string;
  transientParam?: string;
}) {
  const stored = useScopedLocalStorageState(options);
  const { isReady, setValue: setStoredValue } = stored;
  const search = useSyncExternalStore(subscribe, snapshot, () => options.serverSearch ?? "");
  // Next can mount the destination before committing window.location. The list
  // owns its declared route, never the previous page observed during that render.
  const ownsRoute = typeof window === "undefined"
    ? options.serverSearch !== undefined
    : options.pathname === window.location.pathname;
  const scope = useRef(options.storageKey);
  const scopeChanged = scope.current !== null && scope.current !== options.storageKey;
  const params = new URLSearchParams(scopeChanged || !ownsRoute ? "" : search);
  const explicit = hasListUrl(params, options.fields);
  const value = readListUrl(
    params,
    isReady ? stored.value : options.defaultValue,
    options.defaultValue,
    options.fields,
    options.parse,
  );
  const current = useRef({ ...options, value });
  current.current = { ...options, value };
  const replace = useCallback((params: URLSearchParams) => {
    const query = params.toString();
    const href = window.location.pathname + (query ? `?${query}` : "") + window.location.hash;
    // Next copies its own history state and updates useSearchParams. Passing
    // history.state back includes __NA, which skips that synchronization and
    // lets a later router refresh restore an obsolete URL.
    window.history.replaceState(null, "", href);
    window.dispatchEvent(new Event(eventName));
  }, []);
  const serialized = JSON.stringify(value);
  const storedSerialized = JSON.stringify(stored.value);
  useEffect(() => {
    if (!isReady || !options.storageKey || !ownsRoute) return;
    const config = current.current;
    const previousScope = scope.current;
    scope.current = options.storageKey;
    const params = new URLSearchParams(window.location.search);
    const originalSearch = params.toString();
    if (config.transientParam) params.delete(config.transientParam);
    if (previousScope !== null && previousScope !== options.storageKey) {
      params.delete("list");
      for (const field of config.fields) {
        params.delete(field.param);
        for (const alias of field.aliases ?? []) params.delete(alias);
      }
    }
    const next = writeListUrl(params, config.value, config.fields);
    if (next.toString() !== originalSearch || previousScope !== options.storageKey)
      replace(next);
    if (serialized !== storedSerialized) setStoredValue(config.value);
  }, [
    options.storageKey,
    ownsRoute,
    isReady,
    setStoredValue,
    serialized,
    storedSerialized,
    search,
    replace,
  ]);
  const setValue = useCallback(
    (next: SetStateAction<T>) => {
      const config = current.current;
      if (
        !isReady ||
        !options.storageKey ||
        config.storageKey !== options.storageKey ||
        options.pathname !== window.location.pathname
      )
        return;
      const value = typeof next === "function" ? (next as (value: T) => T)(config.value) : next;
      if (!config.parse(JSON.stringify(value))) return;
      current.current = { ...config, value };
      setStoredValue(value);
      replace(writeListUrl(new URLSearchParams(window.location.search), value, config.fields));
    },
    [options.pathname, options.storageKey, isReady, setStoredValue, replace],
  );
  return {
    ...stored,
    isReady: Boolean(options.storageKey) && isReady && ownsRoute,
    value,
    setValue,
    hasStoredValue: stored.hasStoredValue || explicit,
  };
}
