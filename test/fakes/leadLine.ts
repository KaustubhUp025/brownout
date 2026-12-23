/** The lead line of a Markdown report: the report starts with the "Good morning" section, and the lead follows it. */
export function leadLine(markdown: string): string {
  const lines = markdown.split("\n");
  const found = lines.find((line) => line.startsWith("Needs your attention") || line === "Nothing needs your attention.");
  if (found === undefined) throw new Error("The report has no lead line.");
  return found;
}
