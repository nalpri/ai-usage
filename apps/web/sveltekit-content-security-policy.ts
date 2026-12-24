/** What a page may load, whoever serves it (ADR 0101). Each build adds what lets its own inline scripts run. */
export const contentSecurityPolicyDirectives = {
  'default-src': ['self'],
  'script-src': ['self'],
  // Inline style attributes can carry neither a nonce nor a hash, so styles stay open.
  'style-src': ['self', 'unsafe-inline'],
  'img-src': ['self'],
  'font-src': ['self'],
  'connect-src': ['self'],
  'object-src': ['none'],
  'base-uri': ['none'],
  'form-action': ['self'],
  'frame-ancestors': ['none'],
} satisfies Readonly<Record<string, ('none' | 'self' | 'unsafe-inline')[]>>;
