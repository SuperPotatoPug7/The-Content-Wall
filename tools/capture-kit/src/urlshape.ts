/** A URL reduced to what the routing checks need: which host, which kind of path, which parameter names. */
export function urlShape(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${url.protocol}...`;
    const host = ['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)
      ? url.hostname
      : 'other-host';
    let path = '/other';
    if (/^\/shorts\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname)) path = '/shorts/{id}';
    else if (/^\/shorts\/?$/.test(url.pathname)) path = '/shorts';
    else if (url.pathname.startsWith('/shorts')) path = '/shorts/...';
    else if (url.pathname === '/watch') path = '/watch';
    else if (url.pathname === '/') path = '/';
    const names = [...url.searchParams.keys()].map((name) => (/^[a-z_]{1,12}$/.test(name) ? name : '?'));
    return `${url.protocol === 'http:' ? 'http://' : ''}${host}${path}${names.length > 0 ? `?${names.join('&')}` : ''}`;
  } catch {
    return 'unparseable';
  }
}
