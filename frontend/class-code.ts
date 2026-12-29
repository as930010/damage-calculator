const classCodePattern = /^[A-Za-z][A-Za-z0-9]*$/;

export function classCodeIssue(code: unknown): string | undefined {
  if (typeof code !== 'string' || !classCodePattern.test(code)) {
    return '職業代碼請以半形英文字母開頭，後面只能填半形英文字母或數字。';
  }
  if (Object.hasOwn(Object.prototype, code)) return '「' + code + '」是系統保留名稱，請換一個職業代碼。';
}

export function sanitizeClassCode(value: string): string {
  return value.replace(/[^A-Za-z]/g, '');
}

/** Keep letter-only input for rosters without numbered jobs. */
export function classCodeInput(codes: readonly string[]) {
  const sanitize = codes.some(code => /[0-9]/.test(code))
    ? (value: string) => value.replace(/[^A-Za-z0-9]/g, '')
    : sanitizeClassCode;
  return { sanitize, allowCharacter: (character: string) => sanitize(character) === character };
}

export function resolveClassCode(value: string, classCodes: readonly string[]): string | null {
  if (!value || !classCodePattern.test(value)) return null;
  const key = value.toLowerCase();
  return classCodes.find(code => code.toLowerCase() === key) ?? null;
}

/** The same UI code policy, prepared once for a fixed candidate list. */
export function createClassCodeResolver(classCodes: readonly string[]) {
  const codes = new Map<string, string>();
  for (const code of classCodes) {
    const key = code.toLowerCase();
    if (!codes.has(key)) codes.set(key, code);
  }
  return (value: string): string | null => value && classCodePattern.test(value) ? codes.get(value.toLowerCase()) ?? null : null;
}
