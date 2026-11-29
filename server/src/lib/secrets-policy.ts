const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'passw0rd', 'qwerty123', 'qwertyuiop', 'letmein123', 'welcome123',
  'admin12345', 'administrator', 'iloveyou123', 'zimbabwe123', 'harare12345', 'tatmaq12345', '1234567890', '12345678910',
]);

/** Returns a human-readable problem, or null when the password is acceptable. */
export function passwordProblem(password: string, personal: string[] = []): string | null {
  if (password.length < 10) return 'Use at least 10 characters';
  if (password.length > 128) return 'Password is too long';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 3) return 'Mix at least three of: lower case, upper case, numbers and symbols';
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'That password is too common';
  if (/(.)\1{3,}/.test(password)) return 'Avoid repeating the same character four or more times';
  for (const p of personal) {
    const bit = p.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (bit.length >= 4 && lower.replace(/[^a-z0-9]/g, '').includes(bit)) return 'Do not include your name, phone number or email in your password';
  }
  return null;
}

const COMMON_PINS = new Set(['1234', '4321', '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1212', '2580', '1004', '2000', '123456', '654321', '000000', '111111', '121212', '112233']);

/** Returns a human-readable problem, or null when the PIN is acceptable. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return 'A PIN is 4 to 6 digits';
  if (COMMON_PINS.has(pin)) return 'That PIN is too easy to guess';
  if (/^(\d)\1+$/.test(pin)) return 'Do not use the same digit repeated';
  const digits = pin.split('').map(Number);
  const step = digits.slice(1).map((d, i) => d - digits[i]);
  if (step.every((s) => s === 1) || step.every((s) => s === -1)) return 'Do not use a run of consecutive digits';
  return null;
}
