import type { Element, Root } from "hast";

const excluded = new Set(["img", "image", "iframe", "object", "embed", "script", "style", "link", "foreignobject", "use"]);
const urlProperties = /^(?:href|xlinkHref|src|srcSet|poster|data|action|formAction|ping|background|filter|clipPath|mask)$/i;

/** Keep KaTeX layout and MathML, while preventing math output from loading or navigating URLs. */
export function inertMath() {
  function visit(parent: Root | Element, insideMath = false) {
    parent.children = parent.children.filter(child => {
      if (child.type !== "element") return true;
      const classes = Object.hasOwn(child.properties, "className") && child.properties.className;
      const math = insideMath || (Array.isArray(classes) && classes.some(name => name === "katex" || name === "katex-display"));
      if (math) {
        const tag = child.tagName.toLowerCase();
        if (excluded.has(tag)) return false;
        if (tag === "a") child.tagName = "span";
        for (const [name, value] of Object.entries(child.properties)) {
          if (urlProperties.test(name) || /^on/i.test(name) ||
              (name === "style" && typeof value === "string" && /[\\@]|(?:url|image(?:-set)?|expression)\s*\(/i.test(value))) {
            delete child.properties[name];
          }
        }
      }
      visit(child, math);
      return true;
    }) as typeof parent.children;
  }

  return (tree: Root) => visit(tree);
}
