export default {
  minSyntaxHighlightingColorContrast: 5.5,
  styleOverrides: {
    borderRadius: "var(--radius-card)",
    borderWidth: "0px",
    codePaddingBlock: "1.1rem",
    frames: { frameBoxShadowCssValue: "none" },
  },
  plugins: [
    {
      name: "Keyboard access to scrolling code",
      hooks: {
        postprocessRenderedBlock: ({ renderData }) => {
          // Search the surrounding explanation and the API index instead of
          // showing a partial source listing as the result excerpt.
          renderData.blockAst.properties["data-pagefind-ignore"] = "all";
          const pre =
            renderData.blockAst.tagName === "pre"
              ? renderData.blockAst
              : renderData.blockAst.children.find(
                  (child) => child.tagName === "pre",
                );
          if (pre) pre.properties.tabIndex = 0;
        },
      },
    },
  ],
};
