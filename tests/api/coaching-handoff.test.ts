import { describe, it, expect } from "vitest";
import { wantsHuman } from "@/lib/server/v1/coachingHandoff";

describe("wantsHuman", () => {
  it.each([
    "רוצה לדבר עם נציג אנושי",
    "אפשר מענה אנושי בבקשה?",
    "תעבירו אותי לנציג",
    "אני צריכה לדבר עם מישהו מהצוות",
    "אשמח לשיחה עם בן אדם",
    "נציג בבקשה",
    "אני רוצה מענה מהצוות",
    "אפשר לדבר עם הצוות?",
  ])("treats %s as a request for a person", (t) => expect(wantsHuman(t)).toBe(true));

  it.each([
    "בוקר טוב",
    "איך להתחיל לשתות מים?",
    "אני לא רוצה לדבר עם הצוות, רק לשאול על שינה",
    "אין צורך בנציג, תודה",
    "מה התפקיד של הצוות במועדון?",
    "בן אדם צריך לישון שבע שעות?",
    "",
    "רוצה לדבר עם נציג " + "ארוך ".repeat(60),
  ])("does not treat %s as one", (t) => expect(wantsHuman(t)).toBe(false));
});
