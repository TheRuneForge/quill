// Messages are written for the user, but database and upstream errors are not:
// they stay out of API responses.
export function publicMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : fallback;
  const internal =
    message.startsWith("D1_") ||
    message.trimStart().startsWith("{") ||
    message.trimStart().startsWith("<") ||
    /SQLITE_|constraint failed|AADSTS/i.test(message);
  return internal ? "Något gick fel. Försök igen senare." : message.slice(0, 300);
}
