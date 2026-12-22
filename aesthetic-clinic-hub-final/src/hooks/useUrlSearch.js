import { useEffect, useState } from 'react';
import { useDebouncedValue } from './useDebouncedValue';

/**
 * Search box bound to a URL query param (`?q=`). Typing updates the box at
 * once and commits to the URL when typing pauses. When the URL changes from
 * anywhere else — header search, a removed filter chip, "Clear all filters",
 * Back/Forward — the box shows the new value instead of going stale.
 *
 *   const [keyword, setKeyword] = useUrlSearch(filters.q, (q) => setFilters({ q }));
 */
export function useUrlSearch(value, commit, delay = 300) {
  const [keyword, setKeyword] = useState(value);
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    // The URL changed since the last render: adopt it (React "adjust state on prop change" pattern).
    setSyncedValue(value);
    setKeyword(value);
  }
  const debounced = useDebouncedValue(keyword, delay);

  useEffect(() => {
    if (debounced !== value) commit(debounced);
    // Only the debounced keyword should trigger a commit; `value` and `commit` change with the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  return [keyword, setKeyword];
}
