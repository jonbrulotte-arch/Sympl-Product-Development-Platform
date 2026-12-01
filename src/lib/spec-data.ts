// "Specification Data": a computed, never-stored attribute whose value is one
// "Attribute Name: Value" line per category-specific attribute that is not
// itself synced to Salsify. Used by the Salsify push, the product grid and the
// product page, so all three show exactly what will be sent. Client-safe.

export const SPEC_DATA = "SPEC_DATA";

export type SpecDataConfig = { excludeKeys?: string[] };

export type SpecSourceAttr = {
  id: string;
  key: string;
  label: string;
  categoryId?: string | null;
  attributeType: string;
  salsifyEnabled?: boolean;
  salsifyPropertyId?: string | null;
  computedKind?: string | null;
  isActive?: boolean;
  sortOrder?: number;
  section?: { sortOrder?: number | null; id?: string; name?: string } | null;
};

export type SpecValueRow = {
  attributeDefinitionId: string;
  valueIndex: number;
  textValue: string | null;
  numberValue?: unknown;
  booleanValue?: boolean | null;
};

export function specDataConfig(raw: unknown): SpecDataConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  return { excludeKeys: Array.isArray(r.excludeKeys) ? r.excludeKeys.filter((k): k is string => typeof k === "string") : [] };
}

/** True when an attribute is a candidate source: category-specific and not synced to Salsify. */
export function isSpecSource(a: SpecSourceAttr): boolean {
  return !!a.categoryId && !a.computedKind && a.isActive !== false && !(a.salsifyEnabled && a.salsifyPropertyId);
}

function show(v: unknown, type: string): string {
  if (v === null || v === undefined) return "";
  if (type === "BOOLEAN" || typeof v === "boolean") {
    const s = String(v).trim().toLowerCase();
    if (["true", "yes", "1"].includes(s)) return "Yes";
    if (["false", "no", "0"].includes(s)) return "No";
  }
  return String(v).trim();
}

/**
 * The lines for one product. `attrs` may be every attribute: only sources that
 * apply to the product's category chain (`applicable`, or all category
 * attributes when omitted) and that have a value are used, in section then
 * attribute order. Multiple values join with ", ".
 */
export function buildSpecData(
  values: SpecValueRow[],
  attrs: SpecSourceAttr[],
  config: SpecDataConfig = {},
  applicable?: Set<string>,
): string[] {
  const exclude = new Set(config.excludeKeys ?? []);
  const byAttr = new Map<string, SpecValueRow[]>();
  for (const v of values) (byAttr.get(v.attributeDefinitionId) ?? byAttr.set(v.attributeDefinitionId, []).get(v.attributeDefinitionId)!).push(v);

  return attrs
    .filter((a) => isSpecSource(a) && !exclude.has(a.key) && (!applicable || applicable.has(a.categoryId!)))
    // Section, then attribute order; the label breaks ties so every screen and the push agree.
    .sort((a, b) => (a.section?.sortOrder ?? 0) - (b.section?.sortOrder ?? 0) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.label.localeCompare(b.label))
    .flatMap((a) => {
      const parts = (byAttr.get(a.id) ?? [])
        .sort((x, y) => x.valueIndex - y.valueIndex)
        .map((v) => show(v.textValue ?? v.numberValue ?? v.booleanValue, a.attributeType))
        .filter(Boolean);
      return parts.length ? [`${a.label}: ${parts.join(", ")}`] : [];
    });
}
