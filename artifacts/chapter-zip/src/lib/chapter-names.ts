const GENERIC_PATH_SEGMENTS = new Set([
  'book',
  'books',
  'chapter',
  'chapters',
  'comic',
  'comics',
  'detail',
  'episode',
  'episodes',
  'manga',
  'novel',
  'novels',
  'one-shot',
  'oneshot',
  'oneshots',
  'read',
  'reader',
  'series',
  'special',
  'specials',
  'story',
  'stories',
  'truyen',
  'truyen-tranh',
  'truyện',
]);

function decodePathSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function humanizeSlug(value: string, maxLength = 80) {
  return decodePathSegment(value)
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[+_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase('vi-VN') + word.slice(1))
    .join(' ')
    .slice(0, maxLength);
}

function isChapterSegment(value: string) {
  const segment = decodePathSegment(value).replace(/\.[a-z0-9]{1,5}$/i, '');
  return /^(?:chapter|chap|ch|episode|ep|volume|vol|chuong|chương|tap|tập)[\s._-]*\d+(?:[\s._-].*)?$/iu.test(segment);
}

function parseHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function seriesSlugFromStoryRoute(url: URL) {
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => decodePathSegment(segment).replace(/\.[a-z0-9]{1,5}$/i, ''));
  const storyRouteIndex = segments.findIndex((segment) =>
    /^(?:truyen|truyện|truyen-tranh)$/iu.test(segment),
  );
  const storySlug = storyRouteIndex >= 0 ? segments[storyRouteIndex + 1] : undefined;
  if (
    storySlug &&
    !GENERIC_PATH_SEGMENTS.has(storySlug.toLocaleLowerCase('vi-VN')) &&
    !isChapterSegment(storySlug) &&
    !/^\d+$/.test(storySlug)
  ) {
    return storySlug;
  }
  return undefined;
}

export function isHttpUrl(value: string) {
  return parseHttpUrl(value) !== null;
}

export function suggestSeriesTitleFromUrl(value: string) {
  const url = parseHttpUrl(value);
  if (!url) return '';

  const storySlug = seriesSlugFromStoryRoute(url);
  if (storySlug) return humanizeSlug(storySlug);

  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => decodePathSegment(segment).replace(/\.[a-z0-9]{1,5}$/i, ''));
  const candidate = segments
    .filter(
      (segment) =>
        !GENERIC_PATH_SEGMENTS.has(segment.toLocaleLowerCase('vi-VN')) &&
        !isChapterSegment(segment) &&
        !/^\d+$/.test(segment),
    )
    .at(-1);
  if (candidate) return humanizeSlug(candidate);

  return humanizeSlug(url.hostname.replace(/^www\./i, '').split('.')[0] || 'Truyện') || 'Truyện';
}

export function suggestChapterTitleFromUrl(value: string) {
  const url = parseHttpUrl(value);
  if (!url) return '';

  const segments = url.pathname.split('/').filter(Boolean);
  const lastSegment = decodePathSegment(segments.at(-1) ?? '').replace(
    /\.[a-z0-9]{1,5}$/i,
    '',
  );
  const chapterMatch = lastSegment.match(
    /^(?:chapter|chap|ch|episode|ep|volume|vol|chuong|chương|tap|tập)[\s._-]*(\d+(?:\.\d+)?)(?:[\s._-]+(.+))?$/iu,
  );
  if (chapterMatch) {
    const detail = chapterMatch[2] ? humanizeSlug(chapterMatch[2], 120) : '';
    return `Chương ${chapterMatch[1]}${detail ? ` - ${detail}` : ''}`.slice(0, 120);
  }
  if (/^\d+(?:\.\d+)?$/.test(lastSegment)) return `Chương ${lastSegment}`;

  for (const key of ['chapter', 'chap', 'ch', 'episode', 'ep', 'tap']) {
    const valueFromQuery = url.searchParams.get(key);
    if (!valueFromQuery) continue;
    const number = valueFromQuery.match(/\d+(?:\.\d+)?/);
    if (number) return `Chương ${number[0]}`;
    return humanizeSlug(valueFromQuery, 120) || 'Chương 1';
  }

  const storySlug = seriesSlugFromStoryRoute(url);
  if (storySlug && /^(?:one[\s._-]?shot|oneshot)$/iu.test(lastSegment)) {
    return `${humanizeSlug(storySlug, 112)} Oneshot`.slice(0, 120);
  }

  return humanizeSlug(lastSegment, 120) || 'Chương 1';
}
