/** Text shown once when the app connects the user to their Derech Keva wing (unisex Hebrew). */
export function linkMessage(lang: string, wingName: string): string {
  const name = wingName.slice(0, 80);
  return lang === "he" ? `התחברת לכנף "${name}"` : `You joined the wing "${name}"`;
}
