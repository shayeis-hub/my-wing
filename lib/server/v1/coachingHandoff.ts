const MAX_REQUEST_CHARS = 160;
const HUMAN = "(?:נציג|נציגה|בן אדם|בנאדם|אדם אמיתי|מישהו אמיתי|איש צוות|אשת צוות|מישהו מהצוות|הצוות|צוות המועדון|מאמן|מאמנת)";
const ASK = "(?:רוצה|רוצים|צריך|צריכה|מבקש|מבקשת|אפשר|אשמח|מעדיף|מעדיפה|תעבירו|תעביר|העבירו|העבר|תחברו|תחבר|חבר|חברו)";

const REQUEST: RegExp[] = [
  /(?:מענה|תשובה|שיחה|עזרה|מענה אישי)\s+(?:אנושי|אנושית|מאדם|מבן אדם|מנציג|מנציגה|מהצוות|מצוות)/,
  new RegExp(`${ASK}[^.!?\\n]{0,25}${HUMAN}`),
  new RegExp(`(?:לדבר|לשוחח|לכתוב)\\s+עם\\s+${HUMAN}`),
  new RegExp(`(?:תעבירו|תעביר|העבירו|העבר)\\s+אותי\\s+(?:ל|אל\\s+)${HUMAN}`),
  /(?:נציג|נציגה)\s+(?:אנושי|אנושית|בבקשה)/,
];
const NEGATED = new RegExp(`(?:לא|בלי|אל|אין צורך|אין לי צורך)\\s+[^.!?\\n]{0,15}(?:לדבר|לשוחח|נציג|נציגה|בן אדם|מענה אנושי|${HUMAN})`);

/** A short message that plainly asks for a person. Doubt means false: the member can still use the button. */
export function wantsHuman(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > MAX_REQUEST_CHARS) return false;
  if (NEGATED.test(t)) return false;
  return REQUEST.some((r) => r.test(t));
}
