export const repositoryUrl = "https://github.com/jacksnxly/opencookie";

export function isGuidePath(pathname: string) {
  return pathname !== "/" && !/^\/404(?:\/|\.html)?$/u.test(pathname);
}
