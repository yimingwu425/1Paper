import { useEffect, useState } from 'react';

export function useSessionValue<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // State is still retained during the current mount.
    }
  }, [key, value]);
  return [value, setValue] as const;
}
