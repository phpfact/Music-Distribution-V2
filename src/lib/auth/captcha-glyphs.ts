/**
 * Self-contained geometric vector glyph paths for backend CAPTCHA SVG rasterization.
 * Rendered purely via SVG <path> geometry (zero system-font dependency) so Docker
 * and host environments produce identical crisp, human-readable output via Sharp.
 *
 * ViewBox coordinate box per character: x = [0..24], y = [0..34].
 * Cap height sits at y = [4..26], lowercase x-height at y = [12..26], descenders to y = 32.
 * Ambiguous characters `0`, `O`, `i`, `L`, `J` are strictly omitted from all sets.
 */

export const CAPTCHA_UPPER_CHARS  = "ABCDEFGHIKMNPQRSTUVWXYZ" as const;
export const CAPTCHA_LOWER_CHARS  = "abcdefghjklmnopqrstuvwxyz" as const;
export const CAPTCHA_DIGIT_CHARS  = "123456789" as const;
export const CAPTCHA_ALLOWED_CHARS =
  `${CAPTCHA_UPPER_CHARS}${CAPTCHA_LOWER_CHARS}${CAPTCHA_DIGIT_CHARS}` as const;

export const CAPTCHA_GLYPH_PATHS: Record<string, string> = {
  // Uppercase (J, L, O strictly excluded)
  A: "M4 26 L12 4 L20 26 M7 19 L17 19",
  B: "M5 26 L5 4 L14 4 C19 4 19 14 14 14 L5 14 M14 14 C20 14 20 26 14 26 L5 26",
  C: "M19 8 C15 3 5 4 5 15 C5 26 15 27 19 22",
  D: "M5 4 L5 26 L13 26 C20 26 20 4 13 4 Z",
  E: "M18 4 L6 4 L6 26 L18 26 M6 15 L15 15",
  F: "M18 4 L6 4 L6 26 M6 15 L15 15",
  G: "M19 8 C15 3 5 4 5 15 C5 26 16 27 19 22 L19 16 L13 16",
  H: "M5 4 L5 26 M19 4 L19 26 M5 15 L19 15",
  I: "M7 4 L17 4 M12 4 L12 26 M7 26 L17 26",
  K: "M5 4 L5 26 M19 4 L6 15 L19 26",
  M: "M4 26 L4 4 L12 17 L20 4 L20 26",
  N: "M5 26 L5 4 L19 26 L19 4",
  P: "M5 26 L5 4 L14 4 C20 4 20 15 14 15 L5 15",
  Q: "M12 4 C5 4 5 26 12 26 C19 26 19 4 12 4 M14 20 L20 27",
  R: "M5 26 L5 4 L14 4 C20 4 20 15 14 15 L5 15 M13 15 L19 26",
  S: "M18 7 C14 3 6 4 6 9 C6 15 18 14 18 21 C18 26 9 27 5 23",
  T: "M4 4 L20 4 M12 4 L12 26",
  U: "M5 4 L5 19 C5 27 19 27 19 19 L19 4",
  V: "M4 4 L12 26 L20 4",
  W: "M3 4 L7 26 L12 13 L17 26 L21 4",
  X: "M5 4 L19 26 M19 4 L5 26",
  Y: "M4 4 L12 15 L20 4 M12 15 L12 26",
  Z: "M5 4 L19 4 L5 26 L19 26",

  // Lowercase (i strictly excluded)
  a: "M7 14 C10 11 17 11 17 16 L17 26 M17 18 C9 17 6 20 6 23 C6 26 14 27 17 23",
  b: "M6 4 L6 26 M6 15 C9 11 18 12 18 19 C18 26 9 27 6 23",
  c: "M17 15 C14 11 6 12 6 19 C6 26 14 27 17 23",
  d: "M18 4 L18 26 M18 15 C15 11 6 12 6 19 C6 26 15 27 18 23",
  e: "M6 19 L18 19 C18 11 6 11 6 19 C6 26 15 27 17 24",
  f: "M16 5 C12 3 10 5 10 9 L10 26 M6 14 L15 14",
  g: "M18 12 L18 27 C18 32 10 33 7 30 M18 15 C15 11 6 12 6 19 C6 26 15 26 18 22",
  h: "M6 4 L6 26 M6 16 C9 11 17 12 17 17 L17 26",
  j: "M14 12 L14 27 C14 32 9 33 6 31 M14 6 L14 7",
  k: "M6 4 L6 26 M16 12 L7 19 L17 26",
  l: "M10 4 L10 22 C10 26 13 26 16 25",
  m: "M4 26 L4 12 M4 16 C6 11 12 11 12 16 L12 26 M12 16 C14 11 20 11 20 16 L20 26",
  n: "M6 26 L6 12 M6 16 C9 11 17 11 17 16 L17 26",
  o: "M12 12 C6 12 6 26 12 26 C18 26 18 12 12 12",
  p: "M6 12 L6 32 M6 15 C9 11 18 12 18 19 C18 26 9 27 6 23",
  q: "M18 12 L18 32 M18 15 C15 11 6 12 6 19 C6 26 15 27 18 23",
  r: "M7 12 L7 26 M7 17 C9 12 14 12 17 14",
  s: "M17 14 C14 11 7 12 7 15 C7 19 17 18 17 23 C17 26 10 27 6 24",
  t: "M11 6 L11 22 C11 26 14 26 17 25 M7 12 L16 12",
  u: "M6 12 L6 21 C6 27 17 27 17 21 L17 12 L17 26",
  v: "M6 12 L12 26 L18 12",
  w: "M4 12 L8 26 L12 16 L16 26 L20 12",
  x: "M6 12 L18 26 M18 12 L6 26",
  y: "M6 12 L12 25 M18 12 L10 30 C9 32 7 32 5 31",
  z: "M6 12 L17 12 L6 26 L17 26",

  // Digits (0 strictly excluded)
  "1": "M7 9 L12 4 L12 26 M7 26 L17 26",
  "2": "M6 9 C8 3 18 3 18 10 C18 16 6 21 6 26 L18 26",
  "3": "M6 8 C9 3 18 4 18 9 C18 14 12 15 10 15 C16 15 19 18 19 22 C19 27 9 27 6 23",
  "4": "M15 26 L15 4 L5 19 L19 19",
  "5": "M17 4 L7 4 L7 14 C11 12 18 13 18 20 C18 26 10 27 6 23",
  "6": "M17 6 C12 2 6 7 6 16 C6 26 18 27 18 20 C18 14 7 14 6 19",
  "7": "M5 4 L19 4 L9 26",
  "8": "M12 15 C7 15 7 4 12 4 C17 4 17 15 12 15 C6 15 6 26 12 26 C18 26 18 15 12 15",
  "9": "M18 11 C17 16 6 16 6 10 C6 4 18 3 18 14 C18 23 12 27 7 24",
};
