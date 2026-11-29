import sealedText from './l10n.sealed?raw';
import { unseal } from './sealed';
import { addMissingStrings, type Lang } from '../../i18n';

/**
 * Translations the other story files do not carry yet (Hinglish for the opening, the moments, Episode Three and the
 * Ledger; feminine forms Hindi and Urdu need), sealed like them: the plain master is private. Only keys nobody else
 * has are added, so a story file that later gets its own translation of a line wins over this one.
 */
export const l10nReady: Promise<void> = unseal<{ strings: Partial<Record<Lang, Record<string, string>>> }>(sealedText)
  .then((d) => addMissingStrings(d.strings))
  .catch((e) => { console.warn('l10n data did not load', e); });
