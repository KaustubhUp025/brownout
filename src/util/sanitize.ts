export function sanitizeTerminalOutput(str: string): string {
  if (typeof str !== "string") {
    return "";
  }
  return str.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}
