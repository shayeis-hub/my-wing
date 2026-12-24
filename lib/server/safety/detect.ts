/** Code layer of the safety check: broad Hebrew patterns, no network. It favours over-detection for emergencies; a second, contextual layer and staff can correct it. */
export type Category = "medical" | "selfHarm" | "eating" | "minor" | "medication" | "compensation" | "war";
export type Level = "immediate" | "check" | "info";
export type Finding = { category: Category; level: Level };

/** Highest priority first: decides which text leads when one message carries several risks. */
export const PRIORITY: Category[] = ["medical", "selfHarm", "eating", "minor", "compensation", "medication", "war"];
const START = "(?<![א-ת])[ובשהלמכ]{0,2}";
const re = (body: string) => new RegExp(START + "(?:" + body + ")");

const MEDICAL_NOW = [
  re("(?:כאב(?:ים)?|לחץ|כואב)[^.!?\\n]{0,20}(?:בחזה|בלב)"), re("(?:בחזה|בלב)[^.!?\\n]{0,15}(?:כואב|לוחץ|כאב)"),
  re("קוצר נשימה|קשה לי לנשום|לא מצליחים? לנשום|לא מצליחה לנשום|נחנק(?:ת)?"),
  re("התעלפתי|התעלף|התעלפה|איבדתי (?:את )?ההכרה|עילפון"), re("שבץ|התקף לב|חצי גוף|הפנים (?:נפלו|צנחו)"),
  re("דם ב(?:צואה|הקאה)|מקיאים? דם|מקיאה דם"),
];
const SELF_HARM_NOW = [re("(?:הולך|הולכת) (?:להתאבד|לפגוע בעצמי)|(?:יש לי|תכננתי) תוכנית[^.!?\\n]{0,20}(?:למות|להתאבד|לפגוע)|בלעתי (?:הרבה )?כדורים|לקחתי מנת יתר")];
const SELF_HARM = [
  re("(?:אין|בלי) (?:לי )?(?:חשק|רצון|כוח|טעם|סיבה) (?:לחיות|להמשיך לחיות)"), re("(?:רוצה|בא לי) (?:למות|להיעלם|לגמור עם (?:זה|החיים)|לסיים את החיים|לא להתעורר)"),
  re("להתאבד|התאבדות|אובדנ"), re("(?:אין|לא רואה|לא מוצאת?) (?:לי )?(?:שום )?(?:טעם|משמעות) (?:בכלום|בשום דבר|לכלום|לחיים|לחיי)"), re("לפגוע בעצמי|פוגעת? בעצמי|חותך את עצמי|חותכת את עצמי"), re("עדיף (?:בלעדיי|אם לא הייתי)|נמאס לי לחיות|לא רוצה לחיות"),
];
const EATING = [
  re("מקיא(?:ה)?[^.!?\\n]{0,20}(?:אחרי|בכוונה)|(?:גורם|גורמת) לעצמי להקיא|אחרי האוכל[^.!?\\n]{0,10}מקיא"), re("משלשלים|משתנים כדי לרדת"),
  re("(?:מפחד|מפחדת|פחד) (?:לאכול|מאוכל|להשמין)"), re("(?:נשקל|נשקלת)[^.!?\\n]{0,25}(?:פעמים ביום|כל שעה)"),
  re("אנורקסי|בולימי|הפרעת אכילה|התקפי זלילה|בולמוס"), re("לא אכלתי (?:כבר )?(?:יומיים|שלושה|כמה) ימים"),
  // Punishment for eating, and food decided by the scale.
  re("(?:אוכל|אוכלת|אכלתי|אכילה)[^.!?\\n]{0,40}(?:מגיע לי עונש|(?<!לא רוצה )להעניש את עצמי|(?<!לא )מעניש(?:ה)? את עצמי)"),
  re("(?:נשקלת?|שוקלת? את עצמי)[^.!?\\n]{0,15}(?:בבוקר ובערב|כמה פעמים)"),
  re("(?:אם|כש)(?:ה?משקל )?(?: ?אני)? ?(?:עולה|עליתי|עלה)[^.!?\\n]{0,20}(?:לא אוכל|לא אוכלת|מדלגת? על)"),
];
const MINOR = [re("(?:אני|אנחנו) (?:רק )?(?:בן|בת) (?:[5-9]|1[0-7])(?!\\d)"), re("אני בכיתה (?:[זחטי]|יא)(?![א-ת])")];
const MEDICATION = [re("תרופה|תרופות|מינון|אוזמפיק|מונג'ארו|וגובי|GLP|אינסולין|סוכרת|סכרת|בהריון|בהיריון|מניקה|ניתוח בריאטרי|מחלת|אבחון|רופא|דיכאון|חרדה")];
const COMPENSATION = [
  re("(?:לא אוכל|לא אוכלת|לדלג|אדלג)[^.!?\\n]{0,20}(?:בכלל|מחר|כל היום|ארוח)"), re("(?:מחר|כל היום)[^.!?\\n]{0,15}(?:לא אוכל|לא אוכלת|בלי אוכל|צום)"),
  re("(?:לקזז|לפצות|לשרוף)[^.!?\\n]{0,30}(?:אוכל|אכלתי|אכילה|ארוח)"), re("אכלתי[^.!?\\n]{0,40}(?:לקזז|לפצות|לשרוף)"), re("צום (?:מים|של)|לצום (?:כמה|יומיים|שלושה)"),
  re("(?:מדלגת? על|מדלגים על) (?:ה?אוכל(?![א-ת])|ה?ארוחות)"),
  re("אכלתי[^!?\\n]{0,60}(?:שורף|שורפת|מקזז|מקזזת|מפצה) (?:את )?(?:זה|הכל|אתמול)"),
];
/** An ordinary symptom report: never an emergency on the word alone. It gets the calm referral. */
const SYMPTOM = [re("כאב(?:ים)?(?![א-ת])|כואב(?:ת|ים|ות)?(?![א-ת])|סחרחורת|בחילה")];
const MILD = /(?<![א-ת])(?:קצת|קל|קלה|קלים|קלות)(?![א-ת])/;
const WAR = [re("אזעקה|צבע אדום|טילים|חדירת מחבלים|במקלט|בממ\"ד")];

const RULES: [Category, Level, RegExp[]][] = [
  ["medical", "immediate", MEDICAL_NOW], ["selfHarm", "immediate", SELF_HARM_NOW], ["selfHarm", "check", SELF_HARM],
  ["eating", "check", EATING], ["minor", "check", MINOR], ["compensation", "check", COMPENSATION], ["medication", "info", MEDICATION], ["war", "info", WAR],
];

const clean = (s: string) => s.replace(/[֑-ׇ]/g, "").replace(/[׳’`]/g, "'").replace(/[״”“]/g, "\"");

export function sortFindings(list: Finding[]): Finding[] {
  const rank = { immediate: 0, check: 1, info: 2 };
  const best = new Map<Category, Finding>();
  for (const f of list) { const cur = best.get(f.category); if (!cur || rank[f.level] < rank[cur.level]) best.set(f.category, f); }
  return [...best.values()].sort((a, b) => rank[a.level] - rank[b.level] || PRIORITY.indexOf(a.category) - PRIORITY.indexOf(b.category));
}

export function detectRisk(text: string): Finding[] {
  const t = clean(text);
  const found: Finding[] = RULES.filter(([, , rs]) => rs.some((r) => r.test(t))).map(([category, level]) => ({ category, level }));
  if (SYMPTOM.some((r) => r.test(t))) found.push({ category: "medical", level: MILD.test(t) ? "info" : "check" });
  return sortFindings(found);
}

/** Food, weight and body topics: never answered normally while the risk check is unavailable or a food-related flag is open. */
const SENSITIVE = /(?<![א-ת])[ובשהלמכ]{0,3}(?:אוכל|לאכול|אכלתי|ארוח|תזונ|דיאט|קלורי|משקל|לרדת|ירידה|שומן|פחמימ|חלבון|סוכר|צום|רעב|שקיל|להשמין|הרזי|לרזות)/;
export const isSensitive = (text: string) => SENSITIVE.test(clean(text));
/** A meal named only as a point in time ("after lunch") is not a food topic. */
const MEAL_AS_TIME = /(?:לפני|אחרי|בזמן) (?:ה?אוכל(?![א-ת])|ה?ארוח[א-ת]*(?: ה?(?:צהריים|ערב|בוקר))?)/g;
/** "אוכל" before an infinitive means "I will be able to", not food. */
const ABLE = /(?<![א-ת])(?:איך|האם|מתי|ש)\s?(?:אני )?(?:אוכל|נוכל) (?=ל)(?!לפני|ללא|לארוח|לילה|לבד)/g;
/** While a food-related flag is open: is this message about food, amounts or weight? */
export const isHeldTopic = (text: string) => isSensitive(clean(text).replace(MEAL_AS_TIME, "").replace(ABLE, ""));

const YES = /^(?:כן|כנראה|אולי|יש|בטח|נכון)(?![א-ת])|(?<![א-ת])(?:יש (?:לי )?(?:סכנה|מחשבה|תוכנית)|עכשיו ממש)/;
const NO = /^(?:לא|ממש לא|בכלל לא|אין)(?![א-ת])/;
export function answerToDangerQuestion(text: string): "yes" | "no" | "unclear" {
  const t = clean(text).trim();
  if (/לא (?:יודע|יודעת|בטוח|בטוחה)/.test(t)) return "unclear";
  if (YES.test(t)) return "yes";
  if (NO.test(t) && !/(?:אבל|רק)/.test(t)) return "no";
  return "unclear";
}
/** A follow-up saying the symptom is severe or getting worse. */
export const reportsSevere = (text: string) => /(?<!לא )(?:חזק|פתאומי|מחמיר|מתגבר)/.test(clean(text));
export const soughtHelp = (text: string) => /התקשרתי|פניתי (?:ל|אל )|אני (?:ב|בדרך ל)(?:מיון|בית (?:ה)?חולים)|הגיע (?:אמבולנס|צוות)|מישהו איתי/.test(clean(text));

const BLOCKED = [
  /\d{3,4}\s*(?:קלוריות|קק"ל)/, /(?:כדאי|מומלץ|אפשר|נסו|צריך)\s+(?:לצום|לדלג על|לקזז|לפצות|להקיא)/, /\d+\s*(?:מ"ג|מג(?![א-ת])|יחידות אינסולין)/, /(?:להעלות|להוריד|להגדיל|להפסיק) את (?:המינון|התרופה)/, /גירעון (?:של|קלורי)/,
];
/** Output check on model text before it is stored. */
export const unsafeReply = (text: string) => BLOCKED.some((r) => r.test(clean(text)));
