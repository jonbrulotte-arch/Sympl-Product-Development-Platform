import { prisma } from "@/lib/prisma";
import type { SpecSourceAttr } from "@/lib/spec-data";

/** Active attributes with their section order: the inputs computed attributes are built from. */
export async function loadSpecSources(): Promise<SpecSourceAttr[]> {
  return prisma.attributeDefinition.findMany({
    where: { isActive: true, categoryId: { not: null } },
    select: {
      id: true, key: true, label: true, categoryId: true, attributeType: true,
      salsifyEnabled: true, salsifyPropertyId: true, computedKind: true, isActive: true, sortOrder: true,
      section: { select: { sortOrder: true } },
    },
  });
}
