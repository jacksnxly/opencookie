const guidePath =
  /\/content\/docs\/(?:getting-started|recipes|operating|reference)\//u;
const asideKinds = {
  note: "Note",
  tip: "Tip",
  caution: "Caution",
  danger: "Danger",
};

function meaningfulChildren(node) {
  return node.children.filter(
    (child) => child.type !== "text" || child.value.trim() !== "",
  );
}

function formatCommands(list) {
  const items = meaningfulChildren(list);
  if (!items.length || items.some((item) => item.tagName !== "li")) return;
  const rows = items.map((item) => meaningfulChildren(item));
  const isCommand = ([label, command, extra]) =>
    label?.type === "text" &&
    /:\s*$/u.test(label.value) &&
    command?.tagName === "code" &&
    !extra;
  if (!rows.every(isCommand)) return;

  list.properties.className = [
    ...(list.properties.className ?? []),
    "guide-commands",
  ];
  list.properties.role = "list";
  items.forEach((item, index) => {
    const [label, command] = rows[index];
    item.children = [
      { type: "element", tagName: "span", properties: {}, children: [label] },
      command,
    ];
  });
}

/** Present existing guide content without changing its source or heading IDs. */
export function guideMarkup() {
  return (tree, file) => {
    if (!guidePath.test((file.path ?? "").replaceAll("\\", "/"))) return;

    function format(node) {
      if (node.tagName === "ul") formatCommands(node);
      if (node.type === "mdxJsxFlowElement" && node.name === "Aside") {
        const title = node.attributes.find(
          (attribute) => attribute.name === "title",
        );
        const variant =
          node.attributes.find((attribute) => attribute.name === "type")
            ?.value ?? "note";
        const kind = Object.hasOwn(asideKinds, variant) && asideKinds[variant];
        if (kind && typeof title?.value === "string" && title.value !== kind) {
          title.value = `${kind} · ${title.value}`;
        }
      }
      node.children = node.children?.map((child) => {
        if (child.children) format(child);
        if (child.tagName !== "table") return child;
        return {
          type: "element",
          tagName: "div",
          properties: {
            className: ["guide-table"],
            tabIndex: 0,
            role: "group",
            ariaLabel: "Scrollable table",
          },
          children: [child],
        };
      });
    }
    format(tree);
  };
}
