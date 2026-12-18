export function isPublicPage(path: string) {
  return ['/', '/setup-password', '/confirm-email', '/forgot-password', '/reset-password'].includes(path);
}
