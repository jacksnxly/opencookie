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
