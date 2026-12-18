export function auditThresholds(maximum: number, fullMaximum: number | null | undefined, red?: number | null, yellow?: number | null) {
  const full = fullMaximum && fullMaximum > 0 ? fullMaximum : maximum;
  const factor = full > maximum ? maximum / full : 1;
  return { red: (red ?? full * .7) * factor, yellow: (yellow ?? full * .9) * factor };
}
