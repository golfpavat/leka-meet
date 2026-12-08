// Languages a summary can be written in. '' = the language the meeting was held in.
// `name` is what the AI is told; `label` is what the menu shows (in the language itself).
// Shared by web/ and web-firefox/ (keep byte-identical).

export const SUMMARY_LANGUAGES = Object.freeze([
  { code: '', name: '', label: 'Same as the meeting' },
  { code: 'en', name: 'English', label: 'English' },
  { code: 'th', name: 'Thai', label: 'ไทย (Thai)' },
  { code: 'zh-Hans', name: 'Simplified Chinese', label: '简体中文 (Chinese, Simplified)' },
  { code: 'zh-Hant', name: 'Traditional Chinese', label: '繁體中文 (Chinese, Traditional)' },
  { code: 'ja', name: 'Japanese', label: '日本語 (Japanese)' },
  { code: 'ko', name: 'Korean', label: '한국어 (Korean)' },
  { code: 'vi', name: 'Vietnamese', label: 'Tiếng Việt (Vietnamese)' },
  { code: 'id', name: 'Indonesian', label: 'Bahasa Indonesia (Indonesian)' },
  { code: 'ms', name: 'Malay', label: 'Bahasa Melayu (Malay)' },
  { code: 'fil', name: 'Filipino', label: 'Filipino' },
  { code: 'lo', name: 'Lao', label: 'ລາວ (Lao)' },
  { code: 'km', name: 'Khmer', label: 'ខ្មែរ (Khmer)' },
  { code: 'my', name: 'Burmese', label: 'မြန်မာ (Burmese)' },
  { code: 'hi', name: 'Hindi', label: 'हिन्दी (Hindi)' },
  { code: 'ar', name: 'Arabic', label: 'العربية (Arabic)' },
  { code: 'tr', name: 'Turkish', label: 'Türkçe (Turkish)' },
  { code: 'ru', name: 'Russian', label: 'Русский (Russian)' },
  { code: 'uk', name: 'Ukrainian', label: 'Українська (Ukrainian)' },
  { code: 'pl', name: 'Polish', label: 'Polski (Polish)' },
  { code: 'de', name: 'German', label: 'Deutsch (German)' },
  { code: 'fr', name: 'French', label: 'Français (French)' },
  { code: 'es', name: 'Spanish', label: 'Español (Spanish)' },
  { code: 'pt', name: 'Portuguese', label: 'Português (Portuguese)' },
  { code: 'it', name: 'Italian', label: 'Italiano (Italian)' },
  { code: 'nl', name: 'Dutch', label: 'Nederlands (Dutch)' },
  { code: 'sv', name: 'Swedish', label: 'Svenska (Swedish)' },
]);

const BY_CODE = new Map(SUMMARY_LANGUAGES.map((l) => [l.code, l]));

// The language the AI is asked for, or '' for "same as the meeting". Unknown codes fall back to ''.
export function languageName(code) { return BY_CODE.get(String(code || ''))?.name || ''; }
export function languageLabel(code) { return BY_CODE.get(String(code || ''))?.label || SUMMARY_LANGUAGES[0].label; }
export const isLanguage = (code) => BY_CODE.has(String(code ?? ''));

// Fill a <select> with the languages and pick `chosen`.
export function fillLanguageSelect(select, chosen = '') {
  if (!select) return;
  select.replaceChildren(...SUMMARY_LANGUAGES.map((l) => {
    const o = document.createElement('option'); o.value = l.code; o.textContent = l.label; return o;
  }));
  select.value = isLanguage(chosen) ? String(chosen || '') : '';
}
