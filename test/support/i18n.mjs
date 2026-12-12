// A stand-in for api.i18n: messages keyed by their English, `{placeholders}`
// filled and plural forms picked by `count` the way core does, with every key
// asked for recorded. A key the language's file lacks falls back to en.json
// (the English plural forms), then to the key itself.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LOCALES = path.join(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), "locales");

export const locale = (code) => JSON.parse(readFileSync(path.join(LOCALES, `${code}.json`), "utf8"));

function format(message, values, language) {
  const count = values?.count;
  const text =
    typeof message === "string"
      ? message
      : typeof count === "number"
        ? (message[`=${count}`] ?? message[new Intl.PluralRules(language).select(count)] ?? message.other)
        : message.other;
  return text.replace(/\{(\w+)\}/g, (token, name) => (values?.[name] === undefined ? token : String(values[name])));
}

export function fakeI18n({ language = "en", messages = {} } = {}) {
  const english = locale("en");
  const asked = new Set();
  const t = (key, values) => {
    asked.add(key);
    return format(messages[key] ?? english[key] ?? key, values, language);
  };
  return {
    asked,
    i18n: { t, useT: () => t, language: () => language, useLanguage: () => language, onChange: () => () => {} },
  };
}
