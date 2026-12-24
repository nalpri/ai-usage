import { describe, expect, test } from 'bun:test';
import { contentSecurityPolicyOf, documentRoute } from './shell-adapter';

const literal = (content: string) => ({ content, dynamic: false });
const parameter = (content: string) => ({ content, dynamic: true });

describe('the shell of the static pages', () => {
  test('names each inline script by what the browser hashes, and no other', () => {
    const hash = 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=';
    const policy = contentSecurityPolicyOf(
      '<script src="/_app/start.js"></script><script>alert(1)</script><p>alert(2)</p><script>a < b && "</p>"</script>',
    );
    const scripts = policy.split('; ').find((rule) => rule.startsWith('script-src'));
    expect(scripts).toStartWith(`script-src 'self' '${hash}' 'sha256-`);
    expect(scripts?.match(/'sha256-/g)).toHaveLength(2);
  });

  test('names a script by its text as a browser reads it, whatever ends its lines', () => {
    const expected = contentSecurityPolicyOf('<script>\nalert(1)\n\n</script>');
    expect(contentSecurityPolicyOf('<script>\r\nalert(1)\r\n\r\n</script>')).toBe(expected);
    expect(contentSecurityPolicyOf('<script>\ralert(1)\r\r</script>')).toBe(expected);
  });

  test('leaves the rest of the policy as the current application has it', () => {
    expect(contentSecurityPolicyOf('<p></p>')).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; " +
        "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });

  test('writes the path of a page as the server reads it', () => {
    expect(documentRoute([])).toBe('/');
    expect(documentRoute([literal('skills'), literal('projects'), parameter('[projectKey]')])).toBe(
      '/skills/projects/{projectKey}',
    );
  });

  test.each([parameter('[...rest]'), parameter('[[locale]]'), parameter('[id=number]'), literal('a{b}')])(
    'refuses the segment %j, which the server cannot tell',
    (segment) => {
      expect(() => documentRoute([segment])).toThrow('The Rust web server has no form for the route segment');
    },
  );
});
