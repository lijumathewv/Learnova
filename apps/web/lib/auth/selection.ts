/**
 * Immutable add/remove helper for checkbox groups such as teacher subjects.
 */
export function toggleSelection(
  values: readonly string[],
  value: string,
): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}
