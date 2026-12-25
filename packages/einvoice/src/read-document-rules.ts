/*
 * How an XML element gets its business term or group (EN 16931-1) in read-document.ts. A rule is a term, a node with
 * rules for the children, or a function that decides by the element's content.
 */

export interface DocumentElement {
  /** Local name, without namespace prefix */
  name: string;
  /** Business term (BT-…) or group (BG-…) of EN 16931-1; BG-DEX-… are the groups of sub lines in the XRechnung extension */
  term?: string;
  /** Text as in the XML, without surrounding white space */
  value?: string;
  attributes: Record<string, string>;
  /** Business terms an attribute holds, such as BT-130 for unitCode */
  attributeTerms?: Record<string, string>;
  children: DocumentElement[];
}

export interface RuleNode {
  term?: string;
  attributeTerms?: Record<string, string>;
  children?: Rules;
}

export type Rule = string | RuleNode | ((element: DocumentElement) => Rule | undefined);
export type Rules = { [name: string]: Rule };

export const group = (term: string | undefined, children: Rules): RuleNode => ({ term, children });

export const childValue = (element: DocumentElement, ...path: string[]): string | undefined =>
  path.reduce<DocumentElement | undefined>((node, name) => node?.children.find((child) => child.name === name), element)?.value;

/** Sets the terms of an element and its descendants. Rules are looked up as own properties: names come from the sender */
export function applyRule(element: DocumentElement, rule: Rule): void {
  if (typeof rule === "string") {
    element.term = rule;
    return;
  }
  if (typeof rule === "function") {
    const decided = rule(element);
    if (decided !== undefined) applyRule(element, decided);
    return;
  }
  if (rule.term) element.term = rule.term;
  const own = Object.entries(rule.attributeTerms ?? {}).filter(([name]) => Object.hasOwn(element.attributes, name));
  if (own.length > 0) element.attributeTerms = Object.fromEntries(own);
  const rules = rule.children;
  if (!rules) return;
  for (const child of element.children) {
    const next = Object.hasOwn(rules, child.name) ? rules[child.name] : undefined;
    if (next !== undefined) applyRule(child, next);
  }
}

/** BG-20/BG-21 and BG-27/BG-28: the ChargeIndicator (xs:boolean) tells an allowance (false) from a charge (true) */
export function allowanceCharge(indicator: string[], allowance: [string, Rules], charge: [string, Rules]): Rule {
  return (element) => {
    const value = childValue(element, ...indicator);
    if (value === "false" || value === "0") return group(...allowance);
    return value === "true" || value === "1" ? group(...charge) : undefined;
  };
}
