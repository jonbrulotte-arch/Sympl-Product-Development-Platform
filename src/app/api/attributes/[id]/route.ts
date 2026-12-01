import { Prisma } from "@prisma/client";
import { SPEC_DATA, specDataConfig } from "@/lib/spec-data";
import { can } from "@/lib/permissions";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CORE_FIELD_KEYS } from "@/lib/core-fields";
import { isQcDimsColumn } from "@/lib/qc-dims";

type Params = { params: Promise<{ id: string }> };

// Only known computed kinds are stored; anything else would sit in the column and never compute.
function computedFields(body: Record<string, unknown>) {
  if (!("computedKind" in body) && !("computedConfig" in body)) return {};
  const kind = body.computedKind === SPEC_DATA ? SPEC_DATA : null;
  return { computedKind: kind, computedConfig: kind ? specDataConfig(body.computedConfig) : Prisma.DbNull };
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id || !(await can(session.user.role, "admin:attributes"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const body = await req.json();

  // Whitelist known fields and use relation syntax for FK fields
  const {
    label, description, attributeType, requirement, maxValues, sortOrder,
    categoryId, sectionId, isActive,
    salsifyEnabled, salsifyPropertyId, salsifyLocale, qcDimsColumn,
    defaultValue, unit, validationRules,
  } = body;

  // There is no zod schema for attributes, so guard the mapping here: an
  // arbitrary string would sit in the column and silently never export.
  if (qcDimsColumn !== undefined && qcDimsColumn && !isQcDimsColumn(qcDimsColumn)) {
    return NextResponse.json({ error: "Unknown QC Dims column" }, { status: 400 });
  }

  // Renaming, recategorizing, or reactivating must not collide with another
  // active attribute's label in the same scope (global, or same category) —
  // that would make import/export columns ambiguous. Same label in two
  // different categories is fine. See POST for details.
  const newLabel = label !== undefined ? String(label).trim() : undefined;
  if (newLabel || isActive === true || categoryId !== undefined) {
    const self = await prisma.attributeDefinition.findUnique({
      where: { id },
      select: { label: true, categoryId: true },
    });
    const effectiveLabel = newLabel ?? self?.label?.trim();
    const effectiveCategoryId: string | null =
      categoryId !== undefined ? (categoryId || null) : (self?.categoryId ?? null);
    if (effectiveLabel) {
      const dupLabel = await prisma.attributeDefinition.findFirst({
        where: {
          id: { not: id },
          isActive: true,
          label: { equals: effectiveLabel, mode: "insensitive" },
          ...(effectiveCategoryId ? { OR: [{ categoryId: null }, { categoryId: effectiveCategoryId }] } : {}),
        },
        select: { key: true },
      });
      if (dupLabel) {
        return NextResponse.json(
          { error: `An active attribute labeled "${effectiveLabel}" already exists in the same scope (key: ${dupLabel.key}). Duplicate labels make import/export columns ambiguous — rename it, or scope both attributes to different categories.` },
          { status: 409 }
        );
      }
    }
  }

  // A QC column can only be fed by one attribute. The DB enforces this, but
  // checking first lets the message name the attribute already holding it.
  if (qcDimsColumn) {
    const holder = await prisma.attributeDefinition.findFirst({
      where: { qcDimsColumn, id: { not: id } },
      select: { label: true, key: true },
    });
    if (holder) {
      return NextResponse.json(
        { error: `"${qcDimsColumn}" is already mapped to "${holder.label}" (key: ${holder.key}). Clear that mapping first — a QC Dims column can only be fed by one attribute.` },
        { status: 409 }
      );
    }
  }

  const updated = await prisma.attributeDefinition.update({
    where: { id },
    data: {
      ...(label !== undefined && { label }),
      ...(description !== undefined && { description }),
      ...(attributeType !== undefined && { attributeType }),
      ...(requirement !== undefined && { requirement }),
      ...(maxValues !== undefined && { maxValues: Number(maxValues) }),
      ...(sortOrder !== undefined && { sortOrder: Number(sortOrder) }),
      ...(isActive !== undefined && { isActive }),
      ...(salsifyEnabled !== undefined && { salsifyEnabled }),
      ...(salsifyPropertyId !== undefined && { salsifyPropertyId: salsifyPropertyId || null }),
      ...(salsifyLocale !== undefined && { salsifyLocale: salsifyLocale || null }),
      ...(qcDimsColumn !== undefined && { qcDimsColumn: qcDimsColumn || null }),
      ...computedFields(body),
      ...(defaultValue !== undefined && { defaultValue: defaultValue || null }),
      ...(unit !== undefined && { unit: unit || null }),
      ...(validationRules !== undefined && { validationRules }),
      // Use relation connect/disconnect syntax for FK fields
      ...(categoryId !== undefined && {
        category: categoryId ? { connect: { id: categoryId } } : { disconnect: true },
      }),
      ...(sectionId !== undefined && {
        section: sectionId ? { connect: { id: sectionId } } : { disconnect: true },
      }),
    },
    include: { lovItems: { orderBy: { sortOrder: "asc" } }, section: true },
  });

  // Attribute definitions shape project grids and product edit forms —
  // invalidate cached pages so in-app navigation picks up the change.
  revalidatePath("/", "layout");

  return NextResponse.json(updated);
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id || !(await can(session.user.role, "admin:attributes"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  const attr = await prisma.attributeDefinition.findUnique({ where: { id } });
  if (!attr) return NextResponse.json({ error: "Attribute not found" }, { status: 404 });
  // Check the key against CORE_FIELD_KEYS, not just the isCore flag — the flag
  // has historically been unreliable, and deleting a core field's definition
  // leaves its grid/export column behind (the data lives in a real DB column).
  if (attr.isCore || CORE_FIELD_KEYS.includes(attr.key)) {
    return NextResponse.json(
      { error: `"${attr.label}" is a core product field stored in the product table and cannot be deleted. Hide it instead (eye icon) to remove it from grids, forms, and exports.` },
      { status: 409 }
    );
  }

  // Count only non-empty values — empty strings written by the grid are not real data
  const realValueCount = await prisma.productAttributeValue.count({
    where: { attributeDefinitionId: id, NOT: { textValue: "" } },
  });
  if (realValueCount > 0) {
    return NextResponse.json({
      error: `Cannot delete: ${realValueCount} product record(s) have data for this attribute. Remove the data first or deactivate instead.`,
    }, { status: 409 });
  }

  await prisma.attributeDefinition.delete({ where: { id } });
  revalidatePath("/", "layout");
  return NextResponse.json({ success: true });
}
