import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");

export function astroInternalImports(file, source) {
  const modules = [];
  const frontmatter = /^---[^\S\n]*\n([\s\S]*?)^---[^\S\n]*$/mu.exec(source);
  if (frontmatter) modules.push(frontmatter[1]);
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gu))
    modules.push(match[1]);
  const issues = new Set();
  for (const content of modules) {
    const tree = ts.createSourceFile(
      file + ".ts",
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    function inspect(node) {
      const specifier =
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : ts.isCallExpression(node) &&
              node.expression.kind === ts.SyntaxKind.ImportKeyword
            ? node.arguments[0]
            : undefined;
      if (specifier && ts.isStringLiteralLike(specifier)) {
        const name = specifier.text;
        const target = relative(root, resolve(root, dirname(file), name));
        if (
          /^packages\/.*\/(?:src|dist)\//u.test(target) ||
          /^(?:@opencookie-dev\/[^/]+|opencookie)\/(?:src|dist)\//u.test(name)
        )
          issues.add(name);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(tree);
  }
  return [...issues];
}

if (import.meta.main) {
  const files = await readdir(join(root, "apps/site/src"), {
    recursive: true,
    withFileTypes: true,
  });
  for (const file of files.filter(
    (entry) => entry.isFile() && entry.name.endsWith(".astro"),
  )) {
    const path = join(file.parentPath, file.name);
    for (const specifier of astroInternalImports(
      relative(root, path),
      await readFile(path, "utf8"),
    )) {
      console.error(
        `${relative(root, path)} imports package internals: ${specifier}`,
      );
      process.exitCode = 1;
    }
  }
  if (!process.exitCode)
    console.log("Site Astro imports respect package boundaries.");
}
