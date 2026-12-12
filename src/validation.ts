export class InvalidInput extends Error {}

export function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidInput(`${field} is required`);
  }
  return value.trim();
}
