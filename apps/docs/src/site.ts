export const repositoryUrl = "https://github.com/jacksnxly/opencookie";

export function isGuidePath(pathname: string) {
  return /^\/(?:getting-started|recipes|operating|reference)(?:\/|$)/u.test(
    pathname,
  );
}
