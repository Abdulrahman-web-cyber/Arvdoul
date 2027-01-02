/**
 * Subscribe a non-render-helper component to language changes without relying
 * on a React i18next provider. Useful for surfaces that only format dates or
 * numbers and therefore do not need a `t` function.
 */
import { useEffect, useReducer } from 'react';
import i18n from './index.js';
import { logIgnored } from '../utils/logIgnored.js';

export function useLocaleVersion() {
  const [, forceRender] = useReducer((value) => value + 1, 0);
  useEffect(() => {
    if (!i18n?.on) return undefined;
    const onChanged = () => forceRender();
    i18n.on('languageChanged', onChanged);
    return () => {
      try {
        i18n.off?.('languageChanged', onChanged);
      } catch (offError) {
        // The listener is best-effort; teardown must never throw.
        logIgnored('src/i18n/useLocale.js:off')(offError);
      }
    };
  }, []);
  return i18n?.language || 'en';
}

export default useLocaleVersion;
